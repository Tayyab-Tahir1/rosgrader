import ExcelJS from "exceljs";
import { type SyntheticSubmission, SYNTHETIC_SUBMISSIONS, syntheticResponsesSheet } from "./fixture";

/** "dd/MM/yyyy HH:mm:ss" → the Date cell Google's xlsx download holds (wall clock stored as UTC). */
function asDateCell(text: string): Date {
  const [d, mo, y, h, mi, s] = text.split(/[/ :]/).map(Number);
  return new Date(Date.UTC(y, mo - 1, d, h, mi, s));
}

/**
 * TEST ONLY — the SYNTHETIC responses sheet as Google's .xlsx download: timestamps are date cells in "Form responses
 * 1", and plain text in "Numeric" (both happen in practice).
 */
export async function syntheticResponsesXlsx(rows: SyntheticSubmission[] = SYNTHETIC_SUBMISSIONS): Promise<Uint8Array<ArrayBuffer>> {
  const tabs = syntheticResponsesSheet(rows);
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet("Form responses 1").addRows(tabs.responses.map((r, i) => (i === 0 ? r : [asDateCell(String(r[0])), ...r.slice(1)])) as ExcelJS.CellValue[][]);
  wb.addWorksheet("Numeric").addRows(tabs.numeric as ExcelJS.CellValue[][]);
  return new Uint8Array(await wb.xlsx.writeBuffer() as ArrayBuffer);
}
