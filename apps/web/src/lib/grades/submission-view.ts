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

export type EntryKind = "text" | "image" | "binary";

export interface TreeEntry {
  path: string;
  size: number;
  kind: EntryKind;
}

const JUNK = /(^|\/)(__MACOSX|\.DS_Store|build|install|log|\.git)(\/|$)/;
const TEXT_EXT = /\.(py|xml|urdf|xacro|launch|yaml|yml|cfg|txt|md|json|toml|ini|sh|cmake|csv|rst|mjcf|sdf|srdf|msg|srv|action|js|ts|c|cc|cpp|h|hpp)$/i;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp)$/i;
const ARCHIVE_EXT = /\.zip$/i;

export function kindOf(name: string): EntryKind {
  if (IMAGE_EXT.test(name)) return "image";
  if (TEXT_EXT.test(name) || !/\.[^/]+$/.test(name) || /(^|\/)(setup\.cfg|package\.xml|CMakeLists\.txt|resource\/[^/]+)$/.test(name)) return "text";
  return "binary";
}

/** Normalise an archive entry name; null for anything unsafe or junk. */
export function cleanEntryPath(name: string): string | null {
  const p = name.replace(/\\/g, "/").replace(/^(\.\/)+/, "").replace(/\/+$/, "");
  if (!p || p.startsWith("/") || /^[A-Za-z]:/.test(p) || p.split("/").some((seg) => seg === ".." || seg === "." || seg === "")) return null;
  if (/[\u0000-\u001f]/.test(p) || p.length > 500) return null;
  if (JUNK.test(p)) return null;
  return p;
}

async function openZip(buffer: Buffer | Uint8Array, depth = 0): Promise<JSZip> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw new DomainError("unreadable_archive", "The archive could not be read (corrupt or not a zip)");
  }
  const files = Object.values(zip.files).filter((f) => !f.dir && cleanEntryPath(f.name));
  if (files.length > MAX_ENTRIES) throw new DomainError("archive_too_large", "The archive has too many entries to show");
  if (depth === 0 && files.length === 1 && ARCHIVE_EXT.test(files[0].name)) {
    const inner = await files[0].async("uint8array");
    if (inner.byteLength <= MAX_ARCHIVE_BYTES) return openZip(inner, 1);
  }
  return zip;
}

function entrySize(f: JSZip.JSZipObject): number {
  // uncompressed size from the central directory (not trusted for limits; reads are bounded separately)
  return (f as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0;
}

export interface SubmissionSource {
  /** Cached files of the current version (usually one .zip). */
  files: { name: string; path: string }[];
}

/** File tree of the submission: entries of each archive (prefixed when there are several files), plus loose files. */
export async function listSubmission(source: SubmissionSource): Promise<TreeEntry[]> {
  const out: TreeEntry[] = [];
  const many = source.files.length > 1;
  for (const f of source.files) {
    const size = (await stat(f.path)).size;
    if (ARCHIVE_EXT.test(f.name)) {
      if (size > MAX_ARCHIVE_BYTES) throw new DomainError("archive_too_large", "The archive is too large to show");
      const zip = await openZip(await readFile(f.path));
      for (const e of Object.values(zip.files)) {
        const p = e.dir ? null : cleanEntryPath(e.name);
        if (p) out.push({ path: many ? `${f.name}/${p}` : p, size: entrySize(e), kind: kindOf(p) });
      }
    } else {
      out.push({ path: f.name, size, kind: kindOf(f.name) });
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

/** One entry's bytes (≤ `maxBytes`), addressed by the path `listSubmission` returned. */
export async function readSubmissionEntry(source: SubmissionSource, entryPath: string, maxBytes = MAX_VIEW_BYTES): Promise<{ bytes: Uint8Array; kind: EntryKind; mime: string }> {
  const wanted = cleanEntryPath(entryPath);
  if (!wanted) throw new DomainError("entry_not_found", "File not found in the submission");
  const many = source.files.length > 1;
  for (const f of source.files) {
    let inner = wanted;
    if (many) {
      if (!wanted.startsWith(`${f.name}/`) && wanted !== f.name) continue;
      inner = wanted === f.name ? "" : wanted.slice(f.name.length + 1);
    }
    if (!ARCHIVE_EXT.test(f.name)) {
      if (wanted === f.name && (await stat(f.path)).size <= maxBytes) return finish(await readFile(f.path), f.name);
      continue;
    }
    const zip = await openZip(await readFile(f.path));
    const entry = Object.values(zip.files).find((e) => !e.dir && cleanEntryPath(e.name) === inner);
    if (!entry) continue;
    if (entrySize(entry) > maxBytes) throw new DomainError("entry_too_large", "The file is too large to show — download the original instead");
    const bytes = await entry.async("uint8array");
    if (bytes.byteLength > maxBytes) throw new DomainError("entry_too_large", "The file is too large to show — download the original instead");
    return finish(bytes, inner);
  }
  throw new DomainError("entry_not_found", "File not found in the submission");
}

function finish(bytes: Uint8Array, name: string): { bytes: Uint8Array; kind: EntryKind; mime: string } {
  const kind = kindOf(name);
  if (kind === "image") {
    const mime = sniffImage(bytes);
    return mime ? { bytes, kind, mime } : { bytes, kind: "binary", mime: "application/octet-stream" };
  }
  if (kind === "text") return { bytes, kind, mime: "text/plain; charset=utf-8" };
  return { bytes, kind, mime: "application/octet-stream" };
}
