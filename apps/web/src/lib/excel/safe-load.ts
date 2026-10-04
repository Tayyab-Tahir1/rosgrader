import ExcelJS from "exceljs";
import JSZip from "jszip";

/**
 * The one hardened way to open an uploaded .xlsx (the grading workbook and the responses sheet). ExcelJS inflates the
 * whole package in memory and expands every merged range into cells, so before it sees the file: every entry is
 * stream-inflated and counted (declared sizes can lie), and the worksheets' `<mergeCell>` ranges are checked against
 * the sheet limits. `<dimension>` is not checked: ExcelJS does not expand it on load.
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
const WORKSHEET = /^xl\/worksheets\/[^/]+\.xml$/i;
const MERGE = /<(?:\w+:)?mergeCell\b[^>]*?\bref="([A-Z]{1,3})(\d{1,7})(?::([A-Z]{1,3})(\d{1,7}))?"/g;
/** Enough to hold a whole <mergeCell …/> tag that a chunk boundary cut. */
const CARRY = 256;

function column(letters: string): number {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

/** Counts the merged area of one worksheet as its XML streams past; throws as soon as a limit is passed. */
function mergeScanner(limits: WorkbookLimits, merged: { cells: number }) {
  let carry = "";
  return (chunk: Buffer) => {
    const text = carry + chunk.toString("latin1");
    for (const m of text.matchAll(MERGE)) {
      // a tag that lies wholly in the carried tail was counted with the previous chunk
      if ((m.index ?? 0) + m[0].length <= carry.length) continue;
      const [c1, r1] = [column(m[1]), Number(m[2])];
      const [c2, r2] = m[3] ? [column(m[3]), Number(m[4])] : [c1, r1];
      const rows = Math.abs(r2 - r1) + 1;
      const cols = Math.abs(c2 - c1) + 1;
      merged.cells += rows * cols;
      if (rows > limits.maxMergeRows || cols > limits.maxMergeCols || merged.cells > limits.maxMergedCells) throw new UnsafeWorkbookError(BIG_MERGE);
    }
    carry = text.slice(-CARRY);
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
    const scan = WORKSHEET.test(entry.name) ? mergeScanner(limits, merged) : null;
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
            scan?.(chunk);
          } catch (error) {
            stop(error as Error);
          }
        })
        .on("error", () => reject(new UnsafeWorkbookError(NOT_READABLE)))
        .on("end", () => resolve());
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
