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

/**
 * TEST ONLY — the shape of a real Google "Download → Microsoft Excel" of a responses sheet: the responses tab is an
 * Excel table (xl/tables/table1.xml) with cell comments (comments1.xml + a VML drawing); the Numeric tab is the larger
 * second sheet, its points and Grade are formulas with cached values, and its timestamps are date cells too.
 */
export async function googleShapedResponsesXlsx(rows: SyntheticSubmission[] = SYNTHETIC_SUBMISSIONS): Promise<Uint8Array<ArrayBuffer>> {
  const tabs = syntheticResponsesSheet(rows);
  const wb = new ExcelJS.Workbook();
  const responses = wb.addWorksheet("Form responses 1");
  const [header, ...body] = tabs.responses as string[][];
  responses.addTable({
    name: "FormResponses1",
    ref: "A1",
    headerRow: true,
    columns: header.map((name) => ({ name, filterButton: true })),
    rows: body.map((r) => [asDateCell(String(r[0])), ...r.slice(1)]),
  });
  responses.getCell("B2").note = "Synthetic reviewer note on a cell";
  responses.getCell("D3").note = "Another synthetic note";

  const numeric = wb.addWorksheet("Numeric");
  const [nHeader, weights, ...nBody] = tabs.numeric as unknown[][];
  numeric.addRow(nHeader as ExcelJS.CellValue[]);
  numeric.addRow(weights as ExcelJS.CellValue[]);
  nBody.forEach((r, i) => {
    const n = i + 3;
    const grade = r[8] === "" ? "" : { formula: `ROUND((E${n}+F${n}+G${n})/12*100,1)`, result: r[8] as number };
    numeric.addRow([asDateCell(String(r[0])), r[1], r[2], r[3], { formula: `IF(1,${r[4]},0)`, result: r[4] as number }, r[5], r[6], r[7], grade] as ExcelJS.CellValue[]);
  });
  // the real Numeric tab is the larger sheet (helper columns to the right)
  for (let c = 12; c <= 40; c++) numeric.getRow(1).getCell(c).value = `helper ${c}`;
  return new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer);
}
