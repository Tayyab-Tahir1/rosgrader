import ExcelJS from "exceljs";
import JSZip from "jszip";
import { cellText } from "@/lib/excel/import";
import { MAX_SHEET_ROWS, ResponsesSheetError } from "./parse";

/** The upload limit (the route refuses larger bodies first). */
export const MAX_XLSX_BYTES = 10 * 1024 * 1024;
/** What the package may unpack to in all: a 5000-row responses sheet is a few MB of XML. */
export const MAX_INFLATED_BYTES = 64 * 1024 * 1024;
const MAX_ENTRIES = 500;
const MAX_WORKSHEETS = 50;
const MAX_COLUMNS = 200;

/** A cell as the parser expects it: dates stay dates (wall clock), numbers stay numbers, everything else is text. */
function plain(value: ExcelJS.CellValue): unknown {
  if (value instanceof Date || typeof value === "number") return value;
  if (value && typeof value === "object" && "result" in value && (value.result instanceof Date || typeof value.result === "number")) return value.result;
  return cellText(value);
}

function rowsOf(ws: ExcelJS.Worksheet, maxRows: number): unknown[][] {
  if (ws.actualRowCount > maxRows) throw new ResponsesSheetError(`The “${ws.name.slice(0, 40)}” tab has more than ${MAX_SHEET_ROWS} rows.`);
  const out: unknown[][] = [];
  const last = Math.min(ws.rowCount, maxRows);
  for (let r = 1; r <= last; r++) {
    const row = ws.getRow(r);
    const cells: unknown[] = [];
    for (let c = 1; c <= Math.min(row.cellCount, MAX_COLUMNS); c++) cells.push(plain(row.getCell(c).value));
    out.push(cells);
  }
  return out;
}

const TOO_LARGE = "The file is too large once unpacked — download only the responses sheet as .xlsx.";

/**
 * A zip bomb guard, before ExcelJS inflates everything in memory: every entry is streamed and counted (declared sizes
 * can lie), and reading stops as soon as the total passes MAX_INFLATED_BYTES. Nothing inflated is kept.
 */
async function assertInflatedSize(bytes: Uint8Array, maxInflated: number): Promise<void> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    throw new ResponsesSheetError("Not a readable .xlsx file — download the sheet with File → Download → Microsoft Excel (.xlsx).");
  }
  const entries = Object.values(zip.files).filter((f) => !f.dir);
  if (entries.length > MAX_ENTRIES) throw new ResponsesSheetError(TOO_LARGE);
  let total = 0;
  for (const entry of entries) {
    await new Promise<void>((resolve, reject) => {
      const stream = entry.nodeStream("nodebuffer") as NodeJS.ReadableStream & { destroy?: () => void };
      stream
        .on("data", (chunk: Buffer) => {
          total += chunk.byteLength;
          if (total > maxInflated) {
            stream.pause();
            stream.destroy?.();
            reject(new ResponsesSheetError(TOO_LARGE));
          }
        })
        .on("error", () => reject(new ResponsesSheetError("Not a readable .xlsx file — the package is damaged.")))
        .on("end", () => resolve());
    });
  }
}

/**
 * The responses sheet downloaded from Google Sheets (File → Download → Microsoft Excel): the "Numeric" tab by name,
 * the responses tab by name ("Form responses 1", localised names too) or else the first other tab.
 */
export async function readResponsesWorkbook(bytes: Uint8Array, maxInflated = MAX_INFLATED_BYTES): Promise<{ responses: unknown[][]; numeric: unknown[][] | null }> {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_XLSX_BYTES) throw new ResponsesSheetError("The file is empty or larger than 10 MB.");
  await assertInflatedSize(bytes, maxInflated);
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(Buffer.from(bytes) as unknown as ExcelJS.Buffer);
  } catch {
    throw new ResponsesSheetError("Not a readable .xlsx file — download the sheet with File → Download → Microsoft Excel (.xlsx).");
  }
  if (wb.worksheets.length > MAX_WORKSHEETS) throw new ResponsesSheetError("The workbook has too many tabs.");
  const numericWs = wb.worksheets.find((w) => /^numeric$/i.test(w.name.trim()));
  const others = wb.worksheets.filter((w) => w !== numericWs);
  const responsesWs = others.find((w) => /form responses|réponses|vastused|antworten|respuestas/i.test(w.name)) ?? others[0];
  if (!responsesWs) throw new ResponsesSheetError("The workbook has no responses tab.");
  return { responses: rowsOf(responsesWs, MAX_SHEET_ROWS + 1), numeric: numericWs ? rowsOf(numericWs, MAX_SHEET_ROWS + 3) : null };
}
