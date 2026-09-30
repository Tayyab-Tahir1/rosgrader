/**
 * Server-side type detection from magic bytes. The file name and the client's Content-Type are never
 * trusted: only PNG, JPEG, WebP, GIF, MP4 and WebM are recognised; everything else (SVG, HTML, PDF,
 * QuickTime, Matroska, HEIC/AVIF, …) is rejected by returning null.
 */

export type MediaMime = "image/png" | "image/jpeg" | "image/webp" | "image/gif" | "video/mp4" | "video/webm";

export interface SniffedType {
  mime: MediaMime;
  ext: "png" | "jpg" | "webp" | "gif" | "mp4" | "webm";
  kind: "image" | "video";
}

export const ALLOWED_MIMES: ReadonlySet<string> = new Set<MediaMime>([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "video/mp4",
  "video/webm",
]);

const EXT_BY_MIME: Record<MediaMime, SniffedType["ext"]> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "video/mp4": "mp4",
  "video/webm": "webm",
};

export function extFor(mime: MediaMime): SniffedType["ext"] {
  return EXT_BY_MIME[mime];
}

/** ISO-BMFF major/compatible brands accepted as MP4 (QuickTime `qt  `, HEIF/AVIF brands are not). */
const MP4_BRANDS = new Set(["isom", "iso2", "iso3", "iso4", "iso5", "iso6", "iso8", "iso9", "mp41", "mp42", "avc1", "M4V ", "dash", "mmp4", "MSNV", "cmfc", "cmf2"]);

const ascii = (b: Uint8Array, start: number, len: number) => String.fromCharCode(...b.subarray(start, start + len));

function startsWith(b: Uint8Array, sig: number[], at = 0): boolean {
  if (b.length < at + sig.length) return false;
  return sig.every((v, i) => b[at + i] === v);
}

/** EBML variable-length integer. `keepMarker` for element ids. Returns null past the buffer end. */
export function readVint(b: Uint8Array, pos: number, keepMarker = false): { value: number; length: number; unknown: boolean } | null {
  if (pos >= b.length) return null;
  const first = b[pos];
  let length = 1;
  let mask = 0x80;
  while (length <= 8 && !(first & mask)) {
    mask >>= 1;
    length += 1;
  }
  if (length > 8 || pos + length > b.length) return null;
  let value = keepMarker ? first : first & (mask - 1);
  let allOnes = (first & (mask - 1)) === mask - 1;
  for (let i = 1; i < length; i++) {
    value = value * 256 + b[pos + i];
    if (b[pos + i] !== 0xff) allOnes = false;
  }
  return { value, length, unknown: !keepMarker && allOnes };
}

function webmDocType(b: Uint8Array): string | null {
  const id = readVint(b, 0, true);
  if (!id || id.value !== 0x1a45dfa3) return null;
  const size = readVint(b, id.length);
  if (!size) return null;
  let pos = id.length + size.length;
  const end = Math.min(b.length, pos + size.value);
  while (pos < end) {
    const cid = readVint(b, pos, true);
    if (!cid) return null;
    const csize = readVint(b, pos + cid.length);
    if (!csize) return null;
    const dataAt = pos + cid.length + csize.length;
    // DocType is a short ASCII string ("webm", "matroska"); anything long is not a WebM header.
    if (cid.value === 0x4282) return csize.value <= 16 ? ascii(b, dataAt, csize.value) : null;
    pos = dataAt + csize.value;
  }
  return null;
}

function mp4Brands(b: Uint8Array): string[] | null {
  if (b.length < 16 || ascii(b, 4, 4) !== "ftyp") return null;
  const size = ((b[0] << 24) >>> 0) + (b[1] << 16) + (b[2] << 8) + b[3];
  const end = Math.min(b.length, Math.max(16, size));
  const brands = [ascii(b, 8, 4)];
  for (let p = 16; p + 4 <= end; p += 4) brands.push(ascii(b, p, 4));
  return brands;
}

export function sniff(b: Uint8Array): SniffedType | null {
  let mime: MediaMime | null = null;
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) mime = "image/png";
  else if (startsWith(b, [0xff, 0xd8, 0xff])) mime = "image/jpeg";
  else if (b.length >= 6 && (ascii(b, 0, 6) === "GIF87a" || ascii(b, 0, 6) === "GIF89a")) mime = "image/gif";
  else if (b.length >= 16 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") mime = "image/webp";
  else if (startsWith(b, [0x1a, 0x45, 0xdf, 0xa3])) mime = webmDocType(b) === "webm" ? "video/webm" : null;
  else {
    const brands = mp4Brands(b);
    // The major brand decides: a QuickTime or HEIF file listing `isom` as compatible is still not MP4.
    if (brands && MP4_BRANDS.has(brands[0])) mime = "video/mp4";
  }
  if (!mime) return null;
  return { mime, ext: EXT_BY_MIME[mime], kind: mime.startsWith("video/") ? "video" : "image" };
}
