/** Minimal synthetic file headers for media tests (not decodable media — just what the sniffers read). */

const be32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
const le16 = (n: number) => [n & 0xff, (n >> 8) & 0xff];
const str = (s: string) => [...s].map((c) => c.charCodeAt(0));

export function png(width = 640, height = 360, pad = 64): Uint8Array {
  return Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...be32(13), ...str("IHDR"), ...be32(width), ...be32(height), 8, 6, 0, 0, 0, ...new Array(pad).fill(0)]);
}

export function jpeg(width = 800, height = 600): Uint8Array {
  const app0 = [0xff, 0xe0, 0x00, 0x10, ...str("JFIF"), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0];
  const sof = [0xff, 0xc0, 0x00, 0x11, 8, (height >> 8) & 0xff, height & 0xff, (width >> 8) & 0xff, width & 0xff, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];
  return Uint8Array.from([0xff, 0xd8, ...app0, ...sof, 0xff, 0xd9]);
}

export function gif(width = 10, height = 20): Uint8Array {
  return Uint8Array.from([...str("GIF89a"), ...le16(width), ...le16(height), 0, 0, 0, 0x3b]);
}

export function webpVp8x(width = 300, height = 200): Uint8Array {
  const w = width - 1;
  const h = height - 1;
  return Uint8Array.from([
    ...str("RIFF"), 30, 0, 0, 0, ...str("WEBP"), ...str("VP8X"), 10, 0, 0, 0, 0, 0, 0, 0,
    w & 0xff, (w >> 8) & 0xff, (w >> 16) & 0xff, h & 0xff, (h >> 8) & 0xff, (h >> 16) & 0xff,
  ]);
}

function box(type: string, payload: number[]): number[] {
  return [...be32(8 + payload.length), ...str(type), ...payload];
}

export function mp4(seconds = 5, majorBrand = "isom", pad = 0): Uint8Array {
  const ftyp = box("ftyp", [...str(majorBrand), 0, 0, 2, 0, ...str("isom"), ...str("mp41")]);
  const mvhd = box("mvhd", [0, 0, 0, 0, ...be32(0), ...be32(0), ...be32(1000), ...be32(Math.round(seconds * 1000)), ...new Array(80).fill(0)]);
  const moov = box("moov", mvhd);
  const mdat = box("mdat", new Array(pad).fill(0));
  return Uint8Array.from([...ftyp, ...mdat, ...moov]);
}

function ebml(id: number[], payload: number[]): number[] {
  // 8-byte size vint (0x01 marker) keeps the encoder trivial.
  const n = payload.length;
  return [...id, 0x01, 0, 0, 0, ...be32(n), ...payload];
}

function float64(v: number): number[] {
  const b = new DataView(new ArrayBuffer(8));
  b.setFloat64(0, v);
  return [...new Uint8Array(b.buffer)];
}

/** WebM with an EBML header, an unknown-size Segment and an Info element (Duration in ms at 1 ms scale). */
export function webm(opts: { seconds?: number | null; docType?: string; pad?: number } = {}): Uint8Array {
  const { seconds = 2, docType = "webm", pad = 0 } = opts;
  const header = ebml([0x1a, 0x45, 0xdf, 0xa3], [...ebml([0x42, 0x82], str(docType))]);
  const info = ebml(
    [0x15, 0x49, 0xa9, 0x66],
    [...ebml([0x2a, 0xd7, 0xb1], [0x0f, 0x42, 0x40]), ...(seconds === null ? [] : ebml([0x44, 0x89], float64(seconds * 1000)))],
  );
  const cluster = ebml([0x1f, 0x43, 0xb6, 0x75], new Array(pad).fill(0));
  const segment = [0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, ...info, ...cluster];
  return Uint8Array.from([...header, ...segment]);
}

export const svg = () => new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
export const html = () => new TextEncoder().encode("<!doctype html><html><body><script>alert(1)</script></body></html>");

/** Pad a buffer with zeros to `size` bytes (keeps the header). */
export function padTo(b: Uint8Array, size: number): Uint8Array {
  const out = new Uint8Array(size);
  out.set(b.subarray(0, Math.min(b.length, size)));
  return out;
}
