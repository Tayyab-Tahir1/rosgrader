import ExcelJS from "exceljs";

/**
 * TEST ONLY — SYNTHETIC .xlsx files in the exact layouts of the three real responses-sheet downloads (S26b): invented
 * codes, emails and comments, the same tabs, headers, formulas and empty cells.
 *
 * - "task1": French headers; Numeric ends in "Total" with 3 empty styled cells after it (cellCount 10); its timestamps
 *   are formulas whose result is a Date; 7 empty formula rows after the data; no Weights row.
 * - "task2": Estonian headers; the Numeric timestamp column is EMPTY on every data row; email and codes are formulas
 *   (string / number results); some criterion formulas have no result; "Grade" is a shared formula with results;
 *   "Bonus" (weight 5) is a shared formula without results, except one row with a value; 2 empty cells at the end.
 * - "task31": French headers, a Weights row, "Grade" last (the sheet that already imported perfectly).
 */

export type RealShape = "task1" | "task2" | "task31";

export interface ShapeRow {
  /** Tallinn wall clock. */
  at: [number, number, number, number, number, number];
  email: string;
  graderCode: number;
  studentCode: number;
  grade: number;
  bonus?: number;
}

/** One student (100001) graded twice by the same grader, one student who is not in the course (199999). */
export const SHAPE_ROWS: ShapeRow[] = [
  { at: [2026, 3, 5, 14, 30, 5], email: "a.lias@example.test", graderCode: 910001, studentCode: 100001, grade: 72 },
  { at: [2026, 3, 6, 9, 0, 0], email: "b.alias@example.test", graderCode: 910002, studentCode: 100002, grade: 81, bonus: 2 },
  { at: [2026, 3, 7, 10, 0, 0], email: "laura.x@example.test", graderCode: 910003, studentCode: 100003, grade: 64 },
  { at: [2026, 3, 8, 11, 0, 0], email: "a.lias@example.test", graderCode: 910001, studentCode: 100001, grade: 90 },
  { at: [2026, 3, 9, 12, 0, 0], email: "b.alias@example.test", graderCode: 910002, studentCode: 199999, grade: 50 },
];

/** The emails an admin links: alias → who. */
export const SHAPE_EMAILS = ["a.lias@example.test", "b.alias@example.test", "laura.x@example.test"] as const;

const DATE_FMT = "m/d/yyyy h:mm:ss";
const wall = (r: ShapeRow) => new Date(Date.UTC(r.at[0], r.at[1] - 1, r.at[2], r.at[3], r.at[4], r.at[5]));
const CODE_GRADING = "Code of the student grading (only the six numbers)";
const CODE_TO_GRADE = "Code of the student to grade (only six numbers)";

function responsesTab(wb: ExcelJS.Workbook, name: string, stamp: string, email: string, rows: ShapeRow[]): void {
  const ws = wb.addWorksheet(name);
  ws.addRow([stamp, email, CODE_GRADING, CODE_TO_GRADE, "Criterion 1. [Nodes are in src]", "Criterion 2. [Launch file]", "Comments to the student", "Comments to the teachers"]);
  rows.forEach((r, i) => {
    ws.addRow([wall(r), r.email, String(r.graderCode), String(r.studentCode), i % 2 ? "No" : "Yes", "Yes", `Synthetic comment ${i + 1}`, ""]);
    ws.getCell(`A${i + 2}`).numFmt = DATE_FMT;
  });
}

function styleEmpty(ws: ExcelJS.Worksheet, rows: number, from: number, to: number): void {
  for (let r = 1; r <= rows; r++) for (let c = from; c <= to; c++) ws.getRow(r).getCell(c).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF3F3F3" } };
}

function task1(wb: ExcelJS.Workbook, rows: ShapeRow[]): void {
  const tab = "Réponses au formulaire 1";
  responsesTab(wb, tab, "Horodateur", "Adresse e-mail", rows);
  const ws = wb.addWorksheet("Numeric");
  ws.addRow(["Horodateur", "Adresse e-mail", CODE_GRADING, CODE_TO_GRADE, "Criterion 1.", "Comments to the student", "Total"]);
  rows.forEach((r, i) => {
    const n = i + 2;
    ws.addRow([{ formula: `'${tab}'!A${n}`, result: wall(r) }, r.email, r.graderCode, r.studentCode, 4, "", { formula: `E${n}*18`, result: r.grade }]);
    ws.getCell(`A${n}`).numFmt = DATE_FMT;
  });
  // the formula rows after the data: no timestamp, no codes
  for (let k = 0; k < 7; k++) {
    const n = rows.length + 2 + k;
    ws.addRow([{ formula: `IF('${tab}'!A${n}="","",'${tab}'!A${n})` }, { formula: `'${tab}'!B${n}` }, { formula: `'${tab}'!C${n}` }, { formula: `'${tab}'!D${n}` }, 0, "", { formula: `E${n}*18`, result: 0 }]);
  }
  styleEmpty(ws, rows.length + 8, 8, 10);
}

function task2(wb: ExcelJS.Workbook, rows: ShapeRow[]): void {
  const tab = "Vormi vastused 1";
  responsesTab(wb, tab, "Ajatempel", "E-posti aadress", rows);
  const ws = wb.addWorksheet("Numeric");
  const criteria = Array.from({ length: 30 }, (_, k) => `Criterion ${Math.floor(k / 3) + 1} [part ${(k % 3) + 1}]`);
  ws.addRow(["Ajatempel", "E-posti aadress", "Code of the student grading ", "Code of the student to grade", ...criteria, "Comments", "Grade", "Bonus"]);
  ws.addRow(["Weights", "", "", "", ...criteria.map(() => 1), "", "", 5]);
  const first = 3;
  const last = first + rows.length - 1;
  rows.forEach((r, i) => {
    const n = first + i;
    const src = i + 2;
    const points = criteria.map((_, k) => (k % 7 === 6 ? { formula: `'${tab}'!E${src}` } : { formula: `IF('${tab}'!E${src}="Yes",1,0)`, result: 1 }));
    const grade = i === 0 ? { formula: `SUM(E${n}:AH${n})`, result: r.grade, ref: `AJ${first}:AJ${last}`, shareType: "shared" } : { sharedFormula: `AJ${first}`, result: r.grade };
    // the shared formula's master sits on the first data row; rows without a bonus have no result at all
    const result = r.bonus !== undefined ? { result: r.bonus } : {};
    const bonus = i === 0 ? { formula: `0*E${n}`, ref: `AK${first}:AK${last}`, shareType: "shared", ...result } : { sharedFormula: `AK${first}`, ...result };
    ws.addRow([
      null,
      { formula: `'${tab}'!B${src}`, result: r.email },
      { formula: `VALUE('${tab}'!C${src})`, result: r.graderCode },
      { formula: `VALUE('${tab}'!D${src})`, result: r.studentCode },
      ...points,
      "",
      grade,
      bonus,
    ] as ExcelJS.CellValue[]);
  });
  styleEmpty(ws, last, 38, 39);
}

function task31(wb: ExcelJS.Workbook, rows: ShapeRow[]): void {
  responsesTab(wb, "Form responses 1", "Horodateur", "Adresse e-mail", rows);
  const ws = wb.addWorksheet("Numeric");
  ws.addRow(["Horodateur", "Adresse e-mail", CODE_GRADING, CODE_TO_GRADE, "Criterion 1.", "Criterion 2.", "Comments to the student", "Grade"]);
  ws.addRow(["Weights", "", "", "", 4, 3, "", ""]);
  rows.forEach((r, i) => {
    ws.addRow([wall(r), r.email, r.graderCode, r.studentCode, 4, 3, "", r.grade]);
    ws.getCell(`A${i + 3}`).numFmt = DATE_FMT;
  });
}

export async function realShapeXlsx(shape: RealShape, rows: ShapeRow[] = SHAPE_ROWS): Promise<Uint8Array<ArrayBuffer>> {
  const wb = new ExcelJS.Workbook();
  ({ task1, task2, task31 })[shape](wb, rows);
  return new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer);
}
