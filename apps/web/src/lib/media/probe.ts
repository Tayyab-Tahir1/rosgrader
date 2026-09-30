import { readVint, type SniffedType } from "./sniff";

/** Image dimensions and video duration read straight from container headers — no ffmpeg. */

const u16be = (b: Uint8Array, p: number) => (b[p] << 8) | b[p + 1];
const u16le = (b: Uint8Array, p: number) => b[p] | (b[p + 1] << 8);
const u24le = (b: Uint8Array, p: number) => b[p] | (b[p + 1] << 8) | (b[p + 2] << 16);
const u32be = (b: Uint8Array, p: number) => ((b[p] << 24) >>> 0) + (b[p + 1] << 16) + (b[p + 2] << 8) + b[p + 3];
const fourcc = (b: Uint8Array, p: number) => String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);

export interface Dimensions {
  width: number;
  height: number;
}

function jpegSize(b: Uint8Array): Dimensions | null {
  let p = 2;
  while (p + 9 < b.length) {
    if (b[p] !== 0xff) return null;
    const marker = b[p + 1];
    if (marker === 0xff) {
      p += 1;
      continue;
    }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      p += 2;
      continue;
    }
    const len = u16be(b, p + 2);
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) return { height: u16be(b, p + 5), width: u16be(b, p + 7) };
    p += 2 + len;
  }
  return null;
}

function webpSize(b: Uint8Array): Dimensions | null {
  if (b.length < 30) return null;
  const chunk = fourcc(b, 12);
  if (chunk === "VP8 ") return { width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff };
  if (chunk === "VP8L") {
    return {
      width: 1 + (((b[22] & 0x3f) << 8) | b[21]),
      height: 1 + (((b[24] & 0x0f) << 10) | (b[23] << 2) | ((b[22] & 0xc0) >> 6)),
    };
  }
  if (chunk === "VP8X") return { width: 1 + u24le(b, 24), height: 1 + u24le(b, 27) };
  return null;
}

export function imageSize(b: Uint8Array, type: SniffedType): Dimensions | null {
  switch (type.mime) {
    case "image/png":
      return b.length >= 24 && fourcc(b, 12) === "IHDR" ? { width: u32be(b, 16), height: u32be(b, 20) } : null;
    case "image/gif":
      return b.length >= 10 ? { width: u16le(b, 6), height: u16le(b, 8) } : null;
    case "image/webp":
      return webpSize(b);
    case "image/jpeg":
      return jpegSize(b);
    default:
      return null;
  }
}

/** Walk ISO-BMFF boxes in [start, end) and return the payload range of the first box of `type`. */
function findBox(b: Uint8Array, start: number, end: number, type: string): { start: number; end: number } | null {
  let p = start;
  while (p + 8 <= end) {
    let size = u32be(b, p);
    let header = 8;
    if (size === 1) {
      if (p + 16 > end) return null;
      size = u32be(b, p + 8) * 2 ** 32 + u32be(b, p + 12);
      header = 16;
    } else if (size === 0) {
      size = end - p;
    }
    if (size < header) return null;
    if (fourcc(b, p + 4) === type) return { start: p + header, end: Math.min(end, p + size) };
    p += size;
  }
  return null;
}

function mp4Duration(b: Uint8Array): number | null {
  const moov = findBox(b, 0, b.length, "moov");
  if (!moov) return null;
  const mvhd = findBox(b, moov.start, moov.end, "mvhd");
  if (!mvhd) return null;
  const p = mvhd.start;
  const version = b[p];
  let timescale: number;
  let duration: number;
  if (version === 1) {
    if (p + 32 > mvhd.end) return null;
    timescale = u32be(b, p + 20);
    // All-ones means "unknown" in both versions.
    if (u32be(b, p + 24) === 0xffffffff && u32be(b, p + 28) === 0xffffffff) return null;
    duration = u32be(b, p + 24) * 2 ** 32 + u32be(b, p + 28);
  } else {
    if (p + 20 > mvhd.end) return null;
    timescale = u32be(b, p + 12);
    duration = u32be(b, p + 16);
  }
  if (!timescale || duration === 0xffffffff || duration === 0) return null;
  return duration / timescale;
}

const EBML_SEGMENT = 0x18538067;
const EBML_INFO = 0x1549a966;
const EBML_CLUSTER = 0x1f43b675;
const EBML_TIMECODE_SCALE = 0x2ad7b1;
const EBML_DURATION = 0x4489;

function readUint(b: Uint8Array, p: number, len: number): number {
  let v = 0;
  for (let i = 0; i < len; i++) v = v * 256 + b[p + i];
  return v;
}

function webmDuration(b: Uint8Array): number | null {
  let p = 0;
  // Skip the EBML header, find the Segment.
  while (p < b.length) {
    const id = readVint(b, p, true);
    const size = id && readVint(b, p + id.length);
    if (!id || !size) return null;
    const data = p + id.length + size.length;
    if (id.value !== EBML_SEGMENT) {
      if (size.unknown) return null;
      p = data + size.value;
      continue;
    }
    const segEnd = size.unknown ? b.length : Math.min(b.length, data + size.value);
    let q = data;
    while (q < segEnd) {
      const cid = readVint(b, q, true);
      const csize = cid && readVint(b, q + cid.length);
      if (!cid || !csize) return null;
      const cdata = q + cid.length + csize.length;
      if (cid.value === EBML_CLUSTER) return null; // media data before any Info: give up
      if (cid.value === EBML_INFO && !csize.unknown) {
        const infoEnd = Math.min(segEnd, cdata + csize.value);
        let scale = 1_000_000;
        let duration: number | null = null;
        let r = cdata;
        while (r < infoEnd) {
          const eid = readVint(b, r, true);
          const esize = eid && readVint(b, r + eid.length);
          if (!eid || !esize) break;
          const edata = r + eid.length + esize.length;
          if (edata + esize.value > b.length) break;
          if (eid.value === EBML_TIMECODE_SCALE) scale = readUint(b, edata, esize.value);
          if (eid.value === EBML_DURATION) {
            const view = new DataView(b.buffer, b.byteOffset + edata, esize.value);
            if (esize.value === 4) duration = view.getFloat32(0);
            else if (esize.value === 8) duration = view.getFloat64(0);
          }
          r = edata + esize.value;
        }
        if (duration === null || !Number.isFinite(duration) || duration <= 0 || scale <= 0) return null;
        return (duration * scale) / 1e9;
      }
      if (csize.unknown) return null;
      q = cdata + csize.value;
    }
    return null;
  }
  return null;
}

/** Duration in seconds, or null when the container doesn't say (e.g. a live-recorded WebM). */
export function videoDuration(b: Uint8Array, type: SniffedType): number | null {
  if (type.mime === "video/mp4") return mp4Duration(b);
  if (type.mime === "video/webm") return webmDuration(b);
  return null;
}
