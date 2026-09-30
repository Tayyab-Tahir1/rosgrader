import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { assertAdmin } from "@/lib/auth/authorize";
import type { Actor } from "@/lib/auth/types";
import { dataDir, type Db } from "@/lib/db/db";
import { media, type MediaRow } from "@/lib/db/schema";
import { inspectMedia, type RejectReason, UPLOAD_MAX_BYTES } from "./inspect";
import { ALLOWED_MIMES, extFor, type MediaMime } from "./sniff";

export const MEDIA_ID_RE = /^[a-f0-9]{64}$/;

export class MediaRejectedError extends Error {
  constructor(
    readonly reason: RejectReason | "bad_upload" | "too_many_uploads",
    message: string,
  ) {
    super(message);
    this.name = "MediaRejectedError";
  }
}

export function mediaDir(root: string = dataDir()): string {
  return path.join(/*turbopackIgnore: true*/ root, "media");
}

export function isMediaId(id: string): boolean {
  return MEDIA_ID_RE.test(id);
}

/** Absolute path of a stored file. Only ever built from a validated id and an allowlisted MIME. */
export function mediaFilePath(dir: string, row: Pick<MediaRow, "id" | "mime">): string {
  if (!isMediaId(row.id) || !ALLOWED_MIMES.has(row.mime)) throw new MediaRejectedError("bad_upload", "Invalid media record");
  return path.join(/*turbopackIgnore: true*/ dir, `${row.id}.${extFor(row.mime as MediaMime)}`);
}

export function getMediaRow(db: Pick<Db, "select">, id: string): MediaRow | null {
  if (!isMediaId(id)) return null;
  return db.select().from(media).where(eq(media.id, id)).get() ?? null;
}

function cleanName(name: string): string {
  // Display only; never used for paths.
  const base = name.replace(/[\\/]/g, "_").replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return (base || "upload").slice(0, 200);
}

export interface SaveMediaOptions {
  dir?: string;
  now?: Date;
}

/**
 * Validate (magic bytes, size, duration) and store media as `<dir>/<sha256>.<ext>`, deduplicated by
 * content hash. Admin only; audited. Returns the stored row and whether it already existed.
 */
export function saveMedia(
  db: Db,
  actor: Actor,
  input: { bytes: Uint8Array; originalName: string },
  opts: SaveMediaOptions = {},
): { row: MediaRow; deduped: boolean } {
  assertAdmin(db, actor);
  const result = inspectMedia(input.bytes);
  if (!result.ok) throw new MediaRejectedError(result.reason, result.message);
  const info = result.media;
  const id = createHash("sha256").update(input.bytes).digest("hex");
  const dir = opts.dir ?? mediaDir();
  mkdirSync(dir, { recursive: true, mode: 0o750 });
  const file = path.join(/*turbopackIgnore: true*/ dir, `${id}.${info.type.ext}`);
  if (!existsSync(file)) {
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, input.bytes, { mode: 0o640 });
    renameSync(tmp, file);
  }
  const existing = getMediaRow(db, id);
  if (existing) return { row: existing, deduped: true };
  const now = opts.now ?? new Date();
  const row = db
    .insert(media)
    .values({
      id,
      kind: info.type.kind,
      mime: info.type.mime,
      bytes: info.bytes,
      width: info.width,
      height: info.height,
      durationMs: info.durationSec === null ? null : Math.round(info.durationSec * 1000),
      durationUnknown: info.durationUnknown,
      originalName: cleanName(input.originalName),
      uploadedBy: actor.id,
      createdAt: now,
    })
    .returning()
    .get();
  audit(db, { actorId: actor.id, action: "media.upload", target: `media:${id}`, meta: { mime: row.mime, bytes: row.bytes, durationUnknown: row.durationUnknown } }, now);
  return { row, deduped: false };
}

/* ── Chunked uploads ──────────────────────────────────────────────────────────
 * Next's proxy buffers at most 10 MB of a request body (and silently truncates beyond it), so the
 * browser sends files in CHUNK_BYTES pieces. Parts live in <dir>/.uploads/<userId>-<uploadId>.part
 * and must arrive in order; the last one assembles the file and hands it to saveMedia.
 */
export const CHUNK_BYTES = 4 * 1024 * 1024;
const UPLOAD_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
const STALE_MS = 60 * 60 * 1000;
/** Unfinished uploads one user may have at a time (each can hold up to 50 MB of parts). */
export const MAX_ACTIVE_UPLOADS = 3;

export interface ChunkMeta {
  uploadId: string;
  index: number;
  count: number;
  total: number;
}

export function parseChunkMeta(headers: Headers): ChunkMeta | null {
  const uploadId = headers.get("x-upload-id") ?? "";
  const index = Number(headers.get("x-chunk-index"));
  const count = Number(headers.get("x-chunk-count"));
  const total = Number(headers.get("x-upload-length"));
  if (!UPLOAD_ID_RE.test(uploadId)) return null;
  if (![index, count, total].every(Number.isSafeInteger)) return null;
  if (count < 1 || index < 0 || index >= count || total < 1) return null;
  if (count !== Math.ceil(total / CHUNK_BYTES)) return null;
  return { uploadId, index, count, total };
}

function sweepStale(stage: string, now: number): void {
  for (const name of readdirSync(stage)) {
    const file = path.join(/*turbopackIgnore: true*/ stage, name);
    try {
      if (now - statSync(file).mtimeMs > STALE_MS) rmSync(file, { force: true });
    } catch {
      // raced with another request; ignore
    }
  }
}

/**
 * Append one chunk. Returns the complete file once the last chunk arrives, otherwise null.
 * Out-of-order, wrongly sized or oversized chunks abort the upload.
 */
export function stageChunk(dir: string, userId: number, meta: ChunkMeta, chunk: Uint8Array, now: number = Date.now()): Uint8Array | null {
  if (meta.total > UPLOAD_MAX_BYTES) throw new MediaRejectedError("too_large", "Files can be at most 50 MB.");
  const stage = path.join(/*turbopackIgnore: true*/ dir, ".uploads");
  mkdirSync(stage, { recursive: true, mode: 0o750 });
  const part = path.join(/*turbopackIgnore: true*/ stage, `${userId}-${meta.uploadId}.part`);
  // Every upload call purges parts abandoned for more than an hour, whoever left them.
  sweepStale(stage, now);
  if (meta.index === 0) {
    rmSync(part, { force: true });
    const mine = readdirSync(stage).filter((f) => f.startsWith(`${userId}-`) && f.endsWith(".part"));
    if (mine.length >= MAX_ACTIVE_UPLOADS) {
      throw new MediaRejectedError("too_many_uploads", `At most ${MAX_ACTIVE_UPLOADS} uploads at a time — wait for one to finish.`);
    }
  }
  const have = existsSync(part) ? statSync(part).size : 0;
  const expectedSize = meta.index === meta.count - 1 ? meta.total - meta.index * CHUNK_BYTES : CHUNK_BYTES;
  if (have !== meta.index * CHUNK_BYTES || chunk.length !== expectedSize) {
    rmSync(part, { force: true });
    throw new MediaRejectedError("bad_upload", "Upload chunks arrived out of order or truncated — try again.");
  }
  appendFileSync(part, chunk, { mode: 0o640 });
  if (meta.index < meta.count - 1) return null;
  const bytes = readFileSync(part);
  rmSync(part, { force: true });
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length);
}
