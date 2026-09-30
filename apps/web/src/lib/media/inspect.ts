import { imageSize, videoDuration } from "./probe";
import { type SniffedType, sniff } from "./sniff";

export const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const VIDEO_MAX_BYTES = 50 * 1024 * 1024;
export const VIDEO_MAX_SECONDS = 120;
/** Largest upload accepted at all (the video limit). */
export const UPLOAD_MAX_BYTES = VIDEO_MAX_BYTES;

export type RejectReason = "empty" | "unsupported_type" | "too_large" | "too_long";

export interface Inspected {
  type: SniffedType;
  bytes: number;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  /** A video whose container states no duration: accepted within the size limit, but flagged. */
  durationUnknown: boolean;
}

export type InspectResult = { ok: true; media: Inspected } | { ok: false; reason: RejectReason; message: string };

const MB = 1024 * 1024;

/** Decide from the bytes alone whether a file may become rubric media. */
export function inspectMedia(bytes: Uint8Array): InspectResult {
  if (bytes.length === 0) return { ok: false, reason: "empty", message: "The file is empty." };
  const type = sniff(bytes);
  if (!type) {
    return { ok: false, reason: "unsupported_type", message: "Only PNG, JPEG, WebP or GIF images and MP4 or WebM videos are allowed." };
  }
  const limit = type.kind === "image" ? IMAGE_MAX_BYTES : VIDEO_MAX_BYTES;
  if (bytes.length > limit) {
    return { ok: false, reason: "too_large", message: `${type.kind === "image" ? "Images" : "Videos"} can be at most ${limit / MB} MB.` };
  }
  if (type.kind === "image") {
    const dims = imageSize(bytes, type);
    return { ok: true, media: { type, bytes: bytes.length, width: dims?.width ?? null, height: dims?.height ?? null, durationSec: null, durationUnknown: false } };
  }
  const durationSec = videoDuration(bytes, type);
  if (durationSec !== null && durationSec > VIDEO_MAX_SECONDS) {
    return { ok: false, reason: "too_long", message: `Videos can be at most ${VIDEO_MAX_SECONDS / 60} minutes long.` };
  }
  return { ok: true, media: { type, bytes: bytes.length, width: null, height: null, durationSec, durationUnknown: durationSec === null } };
}
