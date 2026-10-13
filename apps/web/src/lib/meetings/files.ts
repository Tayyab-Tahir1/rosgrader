import { createHash, randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { DomainError } from "@/lib/auth/types";
import { safeSegment } from "@/lib/files/paths";
import { sniff } from "@/lib/media/sniff";

export const MEETING_FILE_MAX_BYTES = 10 * 1024 * 1024;
export const MEETING_FILES_MAX = 10;
export const MEETING_FILE_ACCEPT = "image/png,image/jpeg,image/webp,application/pdf";

export type MeetingMime = "image/png" | "image/jpeg" | "image/webp" | "application/pdf";

export interface IncomingFile {
  name: string;
  bytes: Uint8Array;
}

export interface PreparedFile {
  originalName: string;
  storedName: string;
  mime: MeetingMime;
  bytes: Uint8Array;
  sha256: string;
}

const IMAGE_EXT: Partial<Record<string, "png" | "jpg" | "webp">> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

/** The file's real type from its first bytes (never the name or the browser's type): PNG, JPEG, WebP or PDF only. */
export function sniffMeetingFile(bytes: Uint8Array): { mime: MeetingMime; ext: "png" | "jpg" | "webp" | "pdf" } | null {
  if (bytes.length >= 5 && String.fromCharCode(...bytes.subarray(0, 5)) === "%PDF-") return { mime: "application/pdf", ext: "pdf" };
  const image = sniff(bytes);
  const ext = image ? IMAGE_EXT[image.mime] : undefined;
  return image && ext ? { mime: image.mime as MeetingMime, ext } : null;
}

/** Check new attachments (type, size, how many with the ones kept) and name them for storage. */
export function prepareFiles(files: readonly IncomingFile[], kept = 0): PreparedFile[] {
  if (kept + files.length > MEETING_FILES_MAX) {
    throw new DomainError("too_many_files", `A meeting can have at most ${MEETING_FILES_MAX} attachments`);
  }
  return files.map((f) => {
    const name = safeSegment(f.name, "attachment").slice(-120);
    if (f.bytes.byteLength === 0) throw new DomainError("file_empty", `${name} is empty`);
    if (f.bytes.byteLength > MEETING_FILE_MAX_BYTES) throw new DomainError("file_too_large", `${name} is larger than 10 MB`);
    const type = sniffMeetingFile(f.bytes);
    if (!type) throw new DomainError("file_type", `${name} is not a PNG, JPEG, WebP image or a PDF`);
    return {
      originalName: name,
      storedName: `${randomUUID()}.${type.ext}`,
      mime: type.mime,
      bytes: f.bytes,
      sha256: createHash("sha256").update(f.bytes).digest("hex"),
    };
  });
}

/** `<dataDir>/meetings/<courseId>/<storedName>`; stored names are the app's own (uuid + extension). */
export function meetingFilePath(dataDir: string, courseId: number, storedName: string): string {
  if (!/^[0-9a-f-]{36}\.(png|jpg|webp|pdf)$/.test(storedName)) throw new DomainError("file_not_found", "File not found");
  return path.join(dataDir, "meetings", String(courseId), storedName);
}

export async function writeMeetingFiles(dataDir: string, courseId: number, files: readonly PreparedFile[]): Promise<void> {
  if (files.length === 0) return;
  await mkdir(path.join(dataDir, "meetings", String(courseId)), { recursive: true });
  for (const f of files) await writeFile(meetingFilePath(dataDir, courseId, f.storedName), f.bytes, { flag: "wx" });
}

/** Best effort: a file that is already gone is fine. */
export async function removeMeetingFiles(dataDir: string, courseId: number, storedNames: readonly string[]): Promise<void> {
  for (const name of storedNames) await rm(meetingFilePath(dataDir, courseId, name), { force: true });
}
