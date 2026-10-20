import { readFile, stat } from "node:fs/promises";
import JSZip from "jszip";
import { DomainError } from "@/lib/auth/types";

/**
 * Read-only view of a student's cached submission for the review workspace: the file tree and single entries,
 * read in memory (nothing is extracted to disk, nothing is executed). Mirrors the checker's unpack rules loosely:
 * junk folders are hidden, one nested archive level is opened, paths are normalised and bounded.
 */

export const MAX_ARCHIVE_BYTES = 200 * 1024 * 1024;
export const MAX_ENTRIES = 5000;
export const MAX_VIEW_BYTES = 2 * 1024 * 1024;

export type EntryKind = "text" | "image" | "video" | "binary";

export interface TreeEntry {
  path: string;
  size: number;
  kind: EntryKind;
}

const JUNK = /(^|\/)(__MACOSX|\.DS_Store|build|install|log|\.git)(\/|$)/;
const TEXT_EXT = /\.(py|xml|urdf|xacro|launch|yaml|yml|cfg|txt|md|json|toml|ini|sh|cmake|csv|rst|mjcf|sdf|srdf|msg|srv|action|js|ts|c|cc|cpp|h|hpp)$/i;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp)$/i;
/** S47: screen recordings. `.ts` / `.mts` stay text (TypeScript), so MPEG transport streams are not listed here. */
export const VIDEO_EXT = /\.(mp4|m4v|mov|webm|mkv|ogv|avi|wmv|flv|mpe?g|3gp)$/i;
const ARCHIVE_EXT = /\.zip$/i;

export function kindOf(name: string): EntryKind {
  if (IMAGE_EXT.test(name)) return "image";
  if (VIDEO_EXT.test(name)) return "video";
  if (TEXT_EXT.test(name) || !/\.[^/]+$/.test(name) || /(^|\/)(setup\.cfg|package\.xml|CMakeLists\.txt|resource\/[^/]+)$/.test(name)) return "text";
  return "binary";
}

/** Normalise an archive entry name; null for anything unsafe (absolute, `..`, control characters, too long). */
export function safeEntryPath(name: string): string | null {
  const p = name.replace(/\\/g, "/").replace(/^(\.\/)+/, "").replace(/\/+$/, "");
  if (!p || p.startsWith("/") || /^[A-Za-z]:/.test(p) || p.split("/").some((seg) => seg === ".." || seg === "." || seg === "")) return null;
  if (/[\u0000-\u001f]/.test(p) || p.length > 500) return null;
  return p;
}

/** Folders the viewer hides (macOS metadata, build output, VCS). */
export function isJunkPath(p: string): boolean {
  return JUNK.test(p);
}

/** Normalise an archive entry name; null for anything unsafe or junk. */
export function cleanEntryPath(name: string): string | null {
  const p = safeEntryPath(name);
  return p && !isJunkPath(p) ? p : null;
}

/**
 * Inflate one entry with a hard cap on the bytes produced: the sizes in the central directory are the student's
 * to choose, so they are never trusted for limits. null once the cap is passed (inflating stops there).
 */
export function inflateCapped(entry: JSZip.JSZipObject, cap: number): Promise<Uint8Array | null> {
  return new Promise((resolve, reject) => {
    let stream: JSZip.JSZipStreamHelper<Uint8Array>;
    try {
      // internalStream is public JSZip API (async() is built on it) but missing from the typings
      stream = (entry as unknown as { internalStream(t: "uint8array"): JSZip.JSZipStreamHelper<Uint8Array> }).internalStream("uint8array");
    } catch {
      reject(unreadable());
      return;
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    let settled = false;
    stream
      .on("data", (chunk: Uint8Array) => {
        if (settled) return;
        total += chunk.byteLength;
        if (total > cap) {
          settled = true;
          stream.pause();
          chunks.length = 0;
          resolve(null);
          return;
        }
        chunks.push(chunk);
      })
      .on("error", () => {
        if (settled) return;
        settled = true;
        reject(unreadable());
      })
      .on("end", () => {
        if (settled) return;
        settled = true;
        const out = new Uint8Array(total);
        let at = 0;
        for (const c of chunks) {
          out.set(c, at);
          at += c.byteLength;
        }
        resolve(out);
      })
      .resume();
  });
}

function unreadable(): DomainError {
  return new DomainError("unreadable_archive", "The archive could not be read (corrupt or not a zip)");
}

async function openZip(buffer: Buffer | Uint8Array, depth = 0): Promise<{ zip: JSZip; bytes: number }> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw unreadable();
  }
  const files = Object.values(zip.files).filter((f) => !f.dir && cleanEntryPath(f.name));
  if (files.length > MAX_ENTRIES) throw new DomainError("archive_too_large", "The archive has too many entries to show");
  if (depth === 0 && files.length === 1 && ARCHIVE_EXT.test(files[0].name) && entrySize(files[0]) <= MAX_ARCHIVE_BYTES) {
    // the declared size is a first filter only; the inflate itself stops at the cap
    const inner = await inflateCapped(files[0], MAX_ARCHIVE_BYTES);
    if (inner) {
      const opened = await openZip(inner, 1);
      return { zip: opened.zip, bytes: buffer.byteLength + inner.byteLength };
    }
  }
  return { zip, bytes: buffer.byteLength };
}

/**
 * Parsed archives, keyed by file and mtime: the screenshots tab and the code pane ask for many entries of the
 * same archive in a row, so it is read and parsed once. Bounded by count and by the bytes it keeps alive.
 */
const CACHE_ENTRIES = 6;
const CACHE_BYTES = 400 * 1024 * 1024;
const zipCache = new Map<string, { zip: Promise<JSZip>; bytes: number }>();

async function loadZip(file: { path: string }): Promise<JSZip> {
  const st = await stat(file.path);
  if (st.size > MAX_ARCHIVE_BYTES) throw new DomainError("archive_too_large", "The archive is too large to show");
  const key = `${file.path}\0${st.mtimeMs}\0${st.size}`;
  const hit = zipCache.get(key);
  if (hit) {
    zipCache.delete(key);
    zipCache.set(key, hit);
    return hit.zip;
  }
  const slot = { zip: Promise.resolve(null as unknown as JSZip), bytes: st.size };
  slot.zip = (async () => {
    const opened = await openZip(await readFile(file.path));
    slot.bytes = opened.bytes;
    trimCache();
    return opened.zip;
  })();
  zipCache.set(key, slot);
  slot.zip.catch(() => zipCache.delete(key));
  trimCache();
  return slot.zip;
}

function trimCache() {
  let bytes = [...zipCache.values()].reduce((s, e) => s + e.bytes, 0);
  for (const [key, e] of zipCache) {
    if (zipCache.size <= 1 || (zipCache.size <= CACHE_ENTRIES && bytes <= CACHE_BYTES)) break;
    zipCache.delete(key);
    bytes -= e.bytes;
  }
}

/** Test seam: forget parsed archives. */
export function clearSubmissionCache() {
  zipCache.clear();
}

function entrySize(f: JSZip.JSZipObject): number {
  // uncompressed size from the central directory: display and a first filter only, never a limit
  // (JSZip reads it as a signed 32-bit int: ≥ 2 GiB comes back negative)
  const size = (f as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0;
  return size < 0 ? size + 2 ** 32 : size;
}

export interface SubmissionSource {
  /**
   * Cached files of the current version (usually one .zip). `zip` marks a file read as a zip whatever its name:
   * a .rar / .7z whose `path` is its repacked `.view.zip` (lib/files/archive-extract).
   */
  files: { name: string; path: string; zip?: boolean }[];
}

const isZip = (f: { name: string; zip?: boolean }) => f.zip ?? ARCHIVE_EXT.test(f.name);

/** File tree of the submission: entries of each archive (prefixed when there are several files), plus loose files. */
export async function listSubmission(source: SubmissionSource): Promise<TreeEntry[]> {
  const out: TreeEntry[] = [];
  const many = source.files.length > 1;
  for (const f of source.files) {
    if (isZip(f)) {
      const zip = await loadZip(f);
      for (const e of Object.values(zip.files)) {
        const p = e.dir ? null : cleanEntryPath(e.name);
        if (p) out.push({ path: many ? `${f.name}/${p}` : p, size: entrySize(e), kind: kindOf(p) });
      }
    } else {
      out.push({ path: f.name, size: (await stat(f.path)).size, kind: kindOf(f.name) });
    }
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

const MAGIC: [RegExp | number[], string][] = [
  [[0x89, 0x50, 0x4e, 0x47], "image/png"],
  [[0xff, 0xd8, 0xff], "image/jpeg"],
  [[0x47, 0x49, 0x46, 0x38], "image/gif"],
];

/** MIME from magic bytes for images (webp checked separately); never trusts the extension alone. */
export function sniffImage(bytes: Uint8Array): string | null {
  for (const [sig, mime] of MAGIC) if (Array.isArray(sig) && sig.every((b, i) => bytes[i] === b)) return mime;
  if (bytes.length > 12 && String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP") return "image/webp";
  return null;
}

/** Where one entry lives: a loose cached file (`entry` null) or an entry of a cached zip. */
export interface LocatedEntry {
  container: { name: string; path: string };
  /** The entry's path inside the container (the file's own name for a loose file). */
  inner: string;
  entry: JSZip.JSZipObject | null;
}

/** Find the entry `listSubmission` listed under `entryPath`; entry_not_found otherwise. */
export async function locateSubmissionEntry(source: SubmissionSource, entryPath: string): Promise<LocatedEntry> {
  const wanted = cleanEntryPath(entryPath);
  if (!wanted) throw notFound();
  const many = source.files.length > 1;
  for (const f of source.files) {
    let inner = wanted;
    if (many) {
      if (!wanted.startsWith(`${f.name}/`) && wanted !== f.name) continue;
      inner = wanted === f.name ? "" : wanted.slice(f.name.length + 1);
    }
    if (!isZip(f)) {
      if (wanted === f.name) return { container: f, inner: f.name, entry: null };
      continue;
    }
    const zip = await loadZip(f);
    const entry = Object.values(zip.files).find((e) => !e.dir && cleanEntryPath(e.name) === inner);
    if (entry) return { container: f, inner, entry };
  }
  throw notFound();
}

/** An entry's uncompressed size: the zip's own claim (a first filter, never a limit) or the loose file's size. */
export async function locatedSize(at: LocatedEntry): Promise<number> {
  return at.entry ? entrySize(at.entry) : (await stat(at.container.path)).size;
}

const notFound = () => new DomainError("entry_not_found", "File not found in the submission");
const tooLarge = () => new DomainError("entry_too_large", "The file is too large to show — download the original instead");

/** One entry's bytes (≤ `maxBytes`), addressed by the path `listSubmission` returned. */
export async function readSubmissionEntry(source: SubmissionSource, entryPath: string, maxBytes = MAX_VIEW_BYTES): Promise<{ bytes: Uint8Array; kind: EntryKind; mime: string }> {
  const at = await locateSubmissionEntry(source, entryPath);
  if (!at.entry) {
    if ((await stat(at.container.path)).size > maxBytes) throw notFound();
    return finish(await readFile(at.container.path), at.inner);
  }
  if (entrySize(at.entry) > maxBytes) throw tooLarge();
  const bytes = await inflateCapped(at.entry, maxBytes);
  if (!bytes) throw tooLarge();
  return finish(bytes, at.inner);
}

function finish(bytes: Uint8Array, name: string): { bytes: Uint8Array; kind: EntryKind; mime: string } {
  const kind = kindOf(name);
  if (kind === "image") {
    const mime = sniffImage(bytes);
    return mime ? { bytes, kind, mime } : { bytes, kind: "binary", mime: "application/octet-stream" };
  }
  if (kind === "text") return { bytes, kind, mime: "text/plain; charset=utf-8" };
  // a video's bytes download here; it plays from the video route (S47)
  return { bytes, kind: "binary", mime: "application/octet-stream" };
}
