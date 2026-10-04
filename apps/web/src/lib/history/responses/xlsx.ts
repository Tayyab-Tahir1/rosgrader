import ExcelJS from "exceljs";
import { cellText } from "@/lib/excel/import";
import { loadWorkbookSafely, UnsafeWorkbookError } from "@/lib/excel/safe-load";
import { MAX_SHEET_ROWS, pickResponseTabs, ResponsesSheetError } from "./parse";

/** The upload limit (the route refuses larger bodies first). */
export const MAX_XLSX_BYTES = 10 * 1024 * 1024;
/** What the package may unpack to in all: a 5000-row responses sheet is a few MB of XML. */
export const MAX_INFLATED_BYTES = 64 * 1024 * 1024;
const MAX_ENTRIES = 500;
const MAX_WORKSHEETS = 50;
/** No merged range in a responses sheet is near this: anything larger is refused before ExcelJS expands it. */
const MAX_MERGED_CELLS = 100_000;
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

/**
 * The responses sheet downloaded from Google Sheets (File → Download → Microsoft Excel): the "Numeric" tab by name,
 * the responses tab by name ("Form responses 1", localised names too) or else the first other tab.
 */
export async function readResponsesWorkbook(bytes: Uint8Array, maxInflated = MAX_INFLATED_BYTES): Promise<{ responses: unknown[][]; numeric: unknown[][] | null }> {
  let wb: ExcelJS.Workbook;
  try {
    wb = await loadWorkbookSafely(bytes, {
      maxBytes: MAX_XLSX_BYTES,
      maxInflated,
      maxEntries: MAX_ENTRIES,
      maxMergeRows: MAX_SHEET_ROWS + 3,
      maxMergeCols: MAX_COLUMNS,
      maxMergedCells: MAX_MERGED_CELLS,
    });
  } catch (error) {
    if (!(error instanceof UnsafeWorkbookError)) throw error;
    if (/empty or too large/.test(error.message)) throw new ResponsesSheetError("The file is empty or larger than 10 MB.");
    if (/not a readable/i.test(error.message)) throw new ResponsesSheetError("Not a readable .xlsx file — download the sheet with File → Download → Microsoft Excel (.xlsx).");
    if (/unpacked/.test(error.message)) throw new ResponsesSheetError("The file is too large once unpacked — download only the responses sheet as .xlsx.");
    throw new ResponsesSheetError(error.message);
  }
  if (wb.worksheets.length > MAX_WORKSHEETS) throw new ResponsesSheetError("The workbook has too many tabs.");
  const names = pickResponseTabs(wb.worksheets.map((w) => w.name));
  const responsesWs = names.responses ? wb.getWorksheet(names.responses) : undefined;
  const numericWs = names.numeric ? wb.getWorksheet(names.numeric) : undefined;
  if (!responsesWs) throw new ResponsesSheetError("The workbook has no responses tab.");
  return { responses: rowsOf(responsesWs, MAX_SHEET_ROWS + 1), numeric: numericWs ? rowsOf(numericWs, MAX_SHEET_ROWS + 3) : null };
}
