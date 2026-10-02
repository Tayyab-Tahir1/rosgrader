/**
 * Screenshots are sent to a third-party AI provider, so image *metadata* (EXIF GPS/author, PNG text chunks,
 * JPEG comments, timestamps) is removed first. No image encoder is available without a new dependency, so this
 * strips at the container level — lossless, the pixels are untouched. Pixel content (a name in a window title) can't
 * be removed automatically; that's why the panel defaults "include screenshots" to off and warns about it.
 * Formats that can't be cleaned this way (GIF, WebP) return null and are not sent.
 */

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** PNG chunks the picture needs (everything else is ancillary metadata and dropped). */
const PNG_KEEP = new Set(["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "gAMA", "cHRM", "sRGB", "iCCP", "sBIT", "bKGD", "acTL", "fcTL", "fdAT"]);

function stripPng(b: Uint8Array): Uint8Array | null {
  if (b.length < 20 || PNG_SIG.some((v, i) => b[i] !== v)) return null;
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const parts: Uint8Array[] = [b.slice(0, 8)];
  let at = 8;
  let sawEnd = false;
  while (at + 12 <= b.length) {
    const len = view.getUint32(at);
    const end = at + 12 + len;
    if (end > b.length) return null;
    const type = String.fromCharCode(b[at + 4], b[at + 5], b[at + 6], b[at + 7]);
    if (PNG_KEEP.has(type)) parts.push(b.slice(at, end));
    at = end;
    if (type === "IEND") {
      sawEnd = true;
      break;
    }
  }
  if (!sawEnd) return null;
  return concat(parts);
}

function stripJpeg(b: Uint8Array): Uint8Array | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  const parts: Uint8Array[] = [b.slice(0, 2)];
  let at = 2;
  while (at + 4 <= b.length) {
    if (b[at] !== 0xff) return null;
    const marker = b[at + 1];
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === 0xda) {
      // start of scan: entropy-coded data follows, where FF is always followed by 00 (stuffing) or D0–D7 (restart),
      // so the first FFD9 is the end of the image; whatever comes after it (a payload, a thumbnail) is dropped
      for (let i = at + 2; i + 1 < b.length; i++) {
        if (b[i] === 0xff && b[i + 1] === 0xd9) {
          parts.push(b.slice(at, i + 2));
          return concat(parts);
        }
      }
      return null;
    }
    const len = (b[at + 2] << 8) | b[at + 3];
    const end = at + 2 + len;
    if (len < 2 || end > b.length) return null;
    // drop APP0..APP15 (JFIF, EXIF, XMP, IPTC, ICC) and COM; keep what decoding needs
    const metadata = (marker >= 0xe0 && marker <= 0xef) || marker === 0xfe;
    if (!metadata) parts.push(b.slice(at, end));
    at = end;
  }
  return null;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** The image without metadata, or null when it can't be cleaned (the caller must then not send it). */
export function stripImageMetadata(bytes: Uint8Array, mime: string): Uint8Array | null {
  try {
    if (mime === "image/png") return stripPng(bytes);
    if (mime === "image/jpeg") return stripJpeg(bytes);
  } catch {
    return null;
  }
  return null;
}
