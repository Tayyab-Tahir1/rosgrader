import "server-only";
import { DomainError } from "@/lib/auth/types";
import { MEETING_FILE_MAX_BYTES, MEETING_FILES_MAX } from "@/lib/meetings/files";
import { BodyTooLarge, readCappedForm } from "../_lib/capped-form";

/** Ten full-size attachments plus the form fields. */
const MAX_BODY = MEETING_FILES_MAX * MEETING_FILE_MAX_BYTES + 512 * 1024;

/** A positive integer from a route segment, or a 404-coded DomainError. */
export function idParam(value: string, what: string): number {
  const id = Number(value);
  if (!/^\d{1,9}$/.test(value) || !Number.isSafeInteger(id) || id <= 0) throw new DomainError(`${what}_not_found`, `${what[0].toUpperCase()}${what.slice(1)} not found`);
  return id;
}

/** Users with a meeting upload in progress: one at a time each, so parallel 100 MB posts can't pile up in memory. */
const uploading = new Set<number>();

/** Run `work` unless this user already has an upload running (then a 429-coded DomainError). */
export async function oneUploadAtATime<T>(userId: number, work: () => Promise<T>): Promise<T> {
  if (uploading.has(userId)) throw new DomainError("upload_busy", "Another meeting is still being saved. Wait for it to finish.");
  uploading.add(userId);
  try {
    return await work();
  } finally {
    uploading.delete(userId);
  }
}

/** The posted meeting form, read with a byte cap; a declared size over the cap is refused before reading. */
export async function readMeetingForm(request: Request): Promise<FormData> {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) {
    throw new DomainError("upload_too_large", "The attachments are too large (10 MB each, 10 at most)");
  }
  try {
    return await readCappedForm(request, MAX_BODY);
  } catch (error) {
    if (error instanceof BodyTooLarge) throw new DomainError("upload_too_large", "The attachments are too large (10 MB each, 10 at most)");
    if (error instanceof TypeError) throw new DomainError("invalid_form", "The form could not be read");
    throw error;
  }
}

export const noStore = { "cache-control": "no-store" };
