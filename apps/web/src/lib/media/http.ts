import { createReadStream, statSync } from "node:fs";
import { Readable } from "node:stream";
import { isSameOrigin } from "@/lib/auth/origin";
import { AccessDeniedError, type Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import type { MediaRow, User } from "@/lib/db/schema";
import { UPLOAD_MAX_BYTES } from "./inspect";
import { CHUNK_BYTES, getMediaRow, MediaRejectedError, mediaFilePath, parseChunkMeta, saveMedia, stageChunk } from "./store";
import { extFor, type MediaMime } from "./sniff";

/** The JSON a finished upload returns (and the builder stores in the rubric). */
export interface UploadedMedia {
  id: string;
  kind: "image" | "video";
  mime: string;
  bytes: number;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  durationUnknown: boolean;
  deduped: boolean;
}

export function toUploaded(row: MediaRow, deduped: boolean): UploadedMedia {
  return {
    id: row.id,
    kind: row.kind,
    mime: row.mime,
    bytes: row.bytes,
    width: row.width,
    height: row.height,
    durationMs: row.durationMs,
    durationUnknown: row.durationUnknown,
    deduped,
  };
}

const json = (status: number, body: unknown) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

export type ByteRange = { start: number; end: number };

/**
 * Parse a single `Range: bytes=…` header against a file size. null = no (usable) range → serve it all;
 * "unsatisfiable" → 416. Multi-range requests are answered with the whole file.
 */
export function parseRange(header: string | null, size: number): ByteRange | "unsatisfiable" | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === "" && m[2] === "")) return null;
  if (m[1] === "") {
    const suffix = Number(m[2]);
    if (suffix === 0) return "unsatisfiable";
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(m[1]);
  const end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (start >= size || end < start) return "unsatisfiable";
  return { start, end };
}

export interface MediaContext {
  user: Pick<User, "id" | "role" | "active"> | null;
  db: Db;
  dir: string;
}

/** GET /api/media/<id>: logged-in users only; correct type, nosniff, inline, ETag, byte ranges. */
export function serveMedia(request: Request, id: string, ctx: MediaContext): Response {
  if (!ctx.user || !ctx.user.active) return json(401, { error: "Sign in to view media" });
  const row = getMediaRow(ctx.db, id);
  if (!row) return json(404, { error: "Not found" });
  let file: string;
  let size: number;
  try {
    file = mediaFilePath(ctx.dir, row);
    size = statSync(file).size;
  } catch {
    return json(404, { error: "Not found" });
  }
  const etag = `"${row.id}"`;
  const headers = new Headers({
    "content-type": row.mime,
    "x-content-type-options": "nosniff",
    "content-disposition": `inline; filename="${row.id}.${extFor(row.mime as MediaMime)}"`,
    "content-security-policy": "default-src 'none'; sandbox",
    "cross-origin-resource-policy": "same-origin",
    "cache-control": "private, max-age=31536000, immutable",
  });
  return fileResponse(request, file, size, headers, etag);
}

/**
 * A file on disk as the answer to `request` (rubric media; S47: submission videos): 304 on a matching ETag, 206 for
 * one byte range (If-Range honoured), 416 past the end, streamed from disk. `headers` carries the type and caching.
 */
export function fileResponse(request: Request, file: string, size: number, headers: Headers, etag: string): Response {
  headers.set("accept-ranges", "bytes");
  headers.set("etag", etag);
  const inm = request.headers.get("if-none-match");
  if (inm && inm.split(",").some((t) => t.trim() === etag || t.trim() === `W/${etag}`)) {
    return new Response(null, { status: 304, headers });
  }
  const ifRange = request.headers.get("if-range");
  const range = !ifRange || ifRange === etag ? parseRange(request.headers.get("range"), size) : null;
  if (range === "unsatisfiable") {
    headers.set("content-range", `bytes */${size}`);
    return new Response(null, { status: 416, headers });
  }
  const { start, end } = range ?? { start: 0, end: size - 1 };
  headers.set("content-length", String(size === 0 ? 0 : end - start + 1));
  if (range) headers.set("content-range", `bytes ${start}-${end}/${size}`);
  if (request.method === "HEAD" || size === 0) return new Response(null, { status: range ? 206 : 200, headers });
  const stream = Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream<Uint8Array>;
  return new Response(stream, { status: range ? 206 : 200, headers });
}

/** Read a request body, giving up (null) as soon as it exceeds `max` bytes — never buffers more. */
async function readBody(request: Request, max: number): Promise<Uint8Array | null> {
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) {
      await reader.cancel();
      return null;
    }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const STATUS_BY_REASON: Record<string, number> = {
  unsupported_type: 415,
  too_large: 413,
  too_long: 413,
  empty: 400,
  bad_upload: 400,
  too_many_uploads: 429,
};

/**
 * POST /api/media: one chunk of an admin upload (see store.ts "Chunked uploads"). Intermediate chunks
 * answer 202; the last one validates and stores the file and answers 201 (200 when deduplicated).
 */
export async function uploadMedia(request: Request, ctx: MediaContext & { baseUrl?: string }): Promise<Response> {
  if (!ctx.user || !ctx.user.active) return json(401, { error: "Sign in first" });
  if (ctx.user.role !== "admin") return json(403, { error: "Only admins can upload media" });
  if (!isSameOrigin(request, ctx.baseUrl)) return json(403, { error: "Cross-origin upload refused" });
  const meta = parseChunkMeta(request.headers);
  if (!meta) return json(400, { error: "Missing or invalid upload headers" });
  if (meta.total > UPLOAD_MAX_BYTES) return json(413, { error: "Files can be at most 50 MB." });
  const declared = Number(request.headers.get("content-length") ?? "NaN");
  if (Number.isFinite(declared) && declared > CHUNK_BYTES) return json(413, { error: "Chunk too large" });
  const chunk = await readBody(request, CHUNK_BYTES);
  if (!chunk) return json(413, { error: "Chunk too large" });
  const actor: Actor = { id: ctx.user.id, role: ctx.user.role };
  try {
    const bytes = stageChunk(ctx.dir, actor.id, meta, chunk);
    if (!bytes) return json(202, { received: meta.index + 1, of: meta.count });
    let name = "upload";
    try {
      name = decodeURIComponent(request.headers.get("x-file-name") ?? "upload");
    } catch {
      // keep the default
    }
    const { row, deduped } = saveMedia(ctx.db, actor, { bytes, originalName: name }, { dir: ctx.dir });
    return json(deduped ? 200 : 201, toUploaded(row, deduped));
  } catch (err) {
    if (err instanceof AccessDeniedError) return json(403, { error: "Only admins can upload media" });
    if (err instanceof MediaRejectedError) return json(STATUS_BY_REASON[err.reason] ?? 400, { error: err.message, reason: err.reason });
    throw err;
  }
}
