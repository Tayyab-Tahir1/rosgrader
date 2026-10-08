import "server-only";
import type sharpFn from "sharp";

/** Preview widths the file route accepts (any other value is refused, so the cache can't be filled with variants). */
export const PREVIEW_WIDTHS = [1200, 1600] as const;
export type PreviewWidth = (typeof PREVIEW_WIDTHS)[number];

/** Screenshots above this many pixels are not decoded for a preview (a decompression bomb stays the original). */
const MAX_INPUT_PIXELS = 40_000_000;
/** Previews kept in memory, newest last; the oldest go first past this many bytes. */
const CACHE_BYTES = 48 * 1024 * 1024;
/** Decodes at a time: the lab host is shared, and a page of screenshots asks for many at once. */
const MAX_CONCURRENT = 2;

type Sharp = typeof sharpFn;
let sharpModule: Promise<Sharp | null> | null = null;

/** sharp ships with Next's install on the host; without it every preview is just the original. */
function loadSharp(): Promise<Sharp | null> {
  sharpModule ??= import("sharp")
    .then((m) => {
      const sharp = (m as unknown as { default?: Sharp }).default ?? (m as unknown as Sharp);
      sharp.concurrency(1);
      return sharp;
    })
    .catch(() => null);
  return sharpModule;
}

export function isPreviewWidth(n: number): n is PreviewWidth {
  return (PREVIEW_WIDTHS as readonly number[]).includes(n);
}

type Image = { bytes: Uint8Array; mime: string };
const cache = new Map<string, Image>();
const inFlight = new Map<string, Promise<Image>>();
let cachedBytes = 0;

function remember(key: string, value: Image): void {
  const old = cache.get(key);
  if (old) {
    cache.delete(key);
    cachedBytes -= old.bytes.byteLength;
  }
  cache.set(key, value);
  cachedBytes += value.bytes.byteLength;
  for (const [k, v] of cache) {
    if (cachedBytes <= CACHE_BYTES) break;
    cache.delete(k);
    cachedBytes -= v.bytes.byteLength;
  }
}

let running = 0;
const waiting: (() => void)[] = [];
/** At most MAX_CONCURRENT at once: a finishing decode hands its place straight to the next waiter. */
async function slot<T>(work: () => Promise<T>): Promise<T> {
  if (running >= MAX_CONCURRENT) await new Promise<void>((resolve) => waiting.push(resolve));
  else running += 1;
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running -= 1;
  }
}

/**
 * A smaller WebP of a submission screenshot for the gallery and the first paint of the viewer (S36): a full-size PNG
 * over the lab's link painted in strips. Animated GIFs, images already narrower than `width`, and anything sharp
 * can't read come back unchanged. `key` names the image (submission version + path), so a resubmission never
 * reuses an old preview.
 */
export async function previewImage(key: string, bytes: Uint8Array, mime: string, width: PreviewWidth): Promise<Image> {
  if (mime === "image/gif") return { bytes, mime };
  const cacheKey = `${key}\0${width}`;
  const hit = cache.get(cacheKey);
  if (hit) {
    cache.delete(cacheKey);
    cache.set(cacheKey, hit);
    return hit;
  }
  // the gallery asks for several at once, and a reload asks again: one decode per image
  const pending = inFlight.get(cacheKey);
  if (pending) return pending;
  const made = makePreview(cacheKey, bytes, mime, width).finally(() => inFlight.delete(cacheKey));
  inFlight.set(cacheKey, made);
  return made;
}

async function makePreview(cacheKey: string, bytes: Uint8Array, mime: string, width: PreviewWidth): Promise<Image> {
  const sharp = await loadSharp();
  if (!sharp) return { bytes, mime };
  try {
    const out = await slot(async () => {
      const image = sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS, failOn: "error" });
      const meta = await image.metadata();
      if (!meta.width || meta.width <= width) return null;
      return image.rotate().resize({ width, withoutEnlargement: true }).webp({ quality: 82 }).toBuffer();
    });
    if (!out || out.byteLength >= bytes.byteLength) return { bytes, mime };
    const preview = { bytes: new Uint8Array(out), mime: "image/webp" };
    remember(cacheKey, preview);
    return preview;
  } catch {
    return { bytes, mime };
  }
}
