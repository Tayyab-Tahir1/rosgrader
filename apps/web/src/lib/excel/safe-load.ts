import ExcelJS from "exceljs";
import JSZip from "jszip";

/**
 * The one hardened way to open an uploaded .xlsx (the grading workbook and the responses sheet). ExcelJS inflates the
 * whole package in memory and expands every merged range into cells, so before it sees the file: every entry is
 * stream-inflated and counted (declared sizes can lie), and the worksheets' `<mergeCell>` ranges are checked against
 * the sheet limits (in every part). `<dimension>` is not checked: ExcelJS does not expand it on load.
 */

export class UnsafeWorkbookError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeWorkbookError";
  }
}

export interface WorkbookLimits {
  /** The upload itself. */
  maxBytes: number;
  /** All entries, unpacked. */
  maxInflated: number;
  maxEntries: number;
  /** One merged range may span at most this many rows / columns… */
  maxMergeRows: number;
  maxMergeCols: number;
  /** …and all merged ranges together at most this many cells. */
  maxMergedCells: number;
}

const NOT_READABLE = "This is not a readable .xlsx file.";
const TOO_LARGE = "The file is too large once unpacked.";
const BIG_MERGE = "The file has a merged range larger than a sheet may be — it was not opened.";
/** A tag's start, enough to tell whether it is a <mergeCell> (any namespace prefix, any case). */
const HEAD = 64;
const MERGE_HEAD = /^<\s*(?:[\w.-]+:)?mergecell(?![\w.-])/i;
/** A <mergeCell> tag longer than this is not one a spreadsheet writes: refuse rather than buffer it. */
const MAX_MERGE_TAG = 4096;
const REF_ATTR = /(?:^|\s)ref\s*=\s*(["'])([^"']*)\1/i;
const CELL_RANGE = /^\$?([A-Za-z]{1,3})\$?(\d{1,9})(?::\$?([A-Za-z]{1,3})\$?(\d{1,9}))?$/;

/** The quote a tag is still inside ('"', "'") or null: a ">" inside an attribute value does not end the tag. */
function openQuote(tag: string): string | null {
  let q: string | null = null;
  for (const ch of tag) {
    if (q) {
      if (ch === q) q = null;
    } else if (ch === '"' || ch === "'") q = ch;
  }
  return q;
}

function column(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

/**
 * Finds every <mergeCell> tag in one part as its XML streams past, tag by tag (not by a pattern over raw bytes): any
 * quote style, spacing, case, `$`, prefix or padding, across chunk boundaries. A merge whose ref cannot be read
 * plainly (entities, odd forms, digits past a sheet's size) is refused; other tags are skipped without buffering.
 */
function mergeScanner(limits: WorkbookLimits, merged: { cells: number }) {
  let inTag = false;
  let skipping = false;
  let tag = "";
  const check = (t: string) => {
    const ref = REF_ATTR.exec(t.slice(1));
    if (!ref) return;
    const value = ref[2].trim();
    const m = CELL_RANGE.exec(value);
    if (value.includes("&") || !m) throw new UnsafeWorkbookError(BIG_MERGE);
    const [c1, r1] = [column(m[1]), Number(m[2])];
    const [c2, r2] = m[3] ? [column(m[3]), Number(m[4])] : [c1, r1];
    const rows = Math.abs(r2 - r1) + 1;
    const cols = Math.abs(c2 - c1) + 1;
    merged.cells += rows * cols;
    if (rows > limits.maxMergeRows || cols > limits.maxMergeCols || merged.cells > limits.maxMergedCells) throw new UnsafeWorkbookError(BIG_MERGE);
  };
  const feed = (text: string) => {
    let i = 0;
    while (i < text.length) {
      if (!inTag) {
        const lt = text.indexOf("<", i);
        if (lt < 0) return;
        inTag = true;
        skipping = false;
        tag = "";
        i = lt;
      }
      const gt = text.indexOf(">", i);
      const piece = text.slice(i, gt < 0 ? text.length : gt);
      if (!skipping) {
        tag += piece;
        if (tag.length >= HEAD && !MERGE_HEAD.test(tag)) skipping = true;
        else if (tag.length > MAX_MERGE_TAG && MERGE_HEAD.test(tag)) throw new UnsafeWorkbookError(BIG_MERGE);
      }
      if (gt < 0) return;
      if (!skipping && MERGE_HEAD.test(tag)) {
        if (openQuote(tag) !== null) {
          // the ">" is inside an attribute value: keep reading the same tag
          tag += ">";
          i = gt + 1;
          continue;
        }
        check(tag);
      }
      inTag = false;
      i = gt + 1;
    }
  };
  return {
    chunk: (chunk: Buffer) => feed(chunk.toString("latin1")),
    /** A part that ends inside a <mergeCell …> tag is refused (ExcelJS's parser may still read it). */
    end: () => {
      if (inTag && !skipping && MERGE_HEAD.test(tag)) check(tag);
    },
  };
}

async function inspect(bytes: Uint8Array, limits: WorkbookLimits): Promise<void> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    throw new UnsafeWorkbookError(NOT_READABLE);
  }
  const entries = Object.values(zip.files).filter((f) => !f.dir);
  if (entries.length > limits.maxEntries) throw new UnsafeWorkbookError(TOO_LARGE);
  let total = 0;
  const merged = { cells: 0 };
  for (const entry of entries) {
    // every part, not only xl/worksheets/*.xml: ExcelJS's own match for worksheets is looser than that
    const scan = mergeScanner(limits, merged);
    await new Promise<void>((resolve, reject) => {
      const stream = entry.nodeStream("nodebuffer") as NodeJS.ReadableStream & { destroy?: () => void };
      const stop = (error: Error) => {
        stream.pause();
        stream.destroy?.();
        reject(error);
      };
      stream
        .on("data", (chunk: Buffer) => {
          total += chunk.byteLength;
          if (total > limits.maxInflated) return stop(new UnsafeWorkbookError(TOO_LARGE));
          try {
            scan.chunk(chunk);
          } catch (error) {
            stop(error as Error);
          }
        })
        .on("error", () => reject(new UnsafeWorkbookError(NOT_READABLE)))
        .on("end", () => {
          try {
            scan.end();
            resolve();
          } catch (error) {
            reject(error);
          }
        });
    });
  }
}

/** Open an uploaded .xlsx within `limits`, or throw UnsafeWorkbookError (its message is safe to show). */
export async function loadWorkbookSafely(bytes: Uint8Array, limits: WorkbookLimits): Promise<ExcelJS.Workbook> {
  if (bytes.byteLength === 0 || bytes.byteLength > limits.maxBytes) throw new UnsafeWorkbookError("The file is empty or too large.");
  await inspect(bytes, limits);
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(Buffer.from(bytes) as unknown as ExcelJS.Buffer);
  } catch {
    throw new UnsafeWorkbookError(NOT_READABLE);
  }
  return wb;
}
