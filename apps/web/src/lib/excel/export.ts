import ExcelJS from "exceljs";
import {
  type GradingWorkbook,
  OVERVIEW_SHEET,
  sheetNameOfSlug,
  TASK_COLUMNS,
} from "./types";

const GREEN = { fill: "FFC6EFCE", font: "FF006100" };
const RED = { fill: "FFFFC7CE", font: "FF9C0006" };

const yesNo = (v: boolean | null) => (v === null ? "" : v ? "Yes" : "No");
/** The real workbook marks Done with `x` and leaves it blank otherwise. */
const doneMark = (v: boolean | null) => (v ? "x" : "");

function paintYesNo(cell: ExcelJS.Cell, value: boolean | null): void {
  if (value === null) return;
  const c = value ? GREEN : RED;
  cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: c.fill } };
  cell.font = { color: { argb: c.font } };
  cell.alignment = { horizontal: "center" };
}

function styleHeader(row: ExcelJS.Row): void {
  row.font = { bold: true };
  row.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFD9D9D9" } };
}

/**
 * Write the grading workbook in the course's layout: one `Task<n>` sheet per task
 * (`Eesnimi | Perekonnanimi | Package number | HW submitted | Grader | Done | Comments`) plus an `Overview`
 * sheet with Yes/No per task. Yes cells are filled green, No cells red, like the original.
 */
export async function exportGradingWorkbook(model: GradingWorkbook): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "ROSGrader";
  const used = new Set<string>();

  for (const task of model.tasks) {
    const name = sheetNameOfSlug(task.slug) ?? task.sheetName;
    if (used.has(name)) continue;
    used.add(name);
    const ws = wb.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1 }] });
    ws.columns = TASK_COLUMNS.map((header, i) => ({ header, key: header, width: [14, 18, 16, 13, 14, 8, 50][i] }));
    styleHeader(ws.getRow(1));
    for (const r of task.rows) {
      const row = ws.addRow([
        r.firstName,
        r.lastName,
        r.packageNumber,
        yesNo(r.submitted),
        r.grader,
        doneMark(r.done),
        r.comments,
      ]);
      paintYesNo(row.getCell(4), r.submitted);
      paintYesNo(row.getCell(6), r.done);
    }
  }

  const overview = wb.addWorksheet(OVERVIEW_SHEET, { views: [{ state: "frozen", ySplit: 1 }] });
  const slugs = model.tasks.map((t) => t.slug);
  const headers = ["Eesnimi", "Perekonnanimi", "Package number", ...slugs.map((s) => sheetNameOfSlug(s) ?? s)];
  overview.columns = headers.map((header, i) => ({ header, key: `c${i}`, width: i < 3 ? 16 : 10 }));
  styleHeader(overview.getRow(1));
  for (const r of model.overview) {
    const row = overview.addRow([r.firstName, r.lastName, r.packageNumber, ...slugs.map((s) => yesNo(r.tasks[s] ?? null))]);
    slugs.forEach((s, i) => paintYesNo(row.getCell(4 + i), r.tasks[s] ?? null));
  }

  return Buffer.from(await wb.xlsx.writeBuffer());
}
