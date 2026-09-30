import ExcelJS from "exceljs";
import { TASK_COLUMNS } from "../types";

type Cell = ExcelJS.CellValue;

/** Rows of a Task sheet in the layout of the course's real workbook (synthetic people only). */
export const TASK2_ROWS: Cell[][] = [
  ["Alpha", "Student", 900001, "Yes", "Dimitris", "Yes", "good work"],
  ["Beta", "Student", "ias0220_900002", "Yes", "Laura", "No", ""],
  ["Gamma", "Student", "  900003 ", "Yes", "Dimitris", { formula: 'IF(TRUE,"Yes","No")', result: "Yes" }, { richText: [{ text: "rich " }, { text: "comment", font: { bold: true } }] }],
  ["Delta", "Student", 900044, "Yes", "Juhan", "No", "code differs from Moodle"],
  ["Epsilon", "Student", 900005, "Yes", "Sam", "", ""],
  ["Zeta", "Student", "", "No", "", "", ""],
  ["Nobody", "Known", 123456, "Yes", "Laura", "Yes", "not in this course"],
  [null, null, null, null, null, null, null],
];

/** A synthetic stand-in for `Grading_2026.xlsx`: Task1, Task2, Task3.1, Overview (+ a stray sheet). */
export async function buildOriginalWorkbook(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const sheet = (name: string, rows: Cell[][], headerRow = 1) => {
    const ws = wb.addWorksheet(name);
    for (let i = 1; i < headerRow; i++) ws.addRow(["Grading 2026"]);
    ws.addRow([...TASK_COLUMNS]);
    for (const r of rows) ws.addRow(r);
    return ws;
  };
  sheet("Task1", [
    ["Alpha", "Student", 900001, "Yes", "Dimitris", "Yes", ""],
    ["Beta", "Student", 900002, "Yes", "Laura", "Yes", ""],
  ]);
  sheet("Task2", TASK2_ROWS, 2);
  sheet("Task 3.1", [["Alpha", "Student", 900001, "Yes", "Dimitris", "", ""]]);
  const overview = wb.addWorksheet("Overview");
  overview.addRow(["Eesnimi", "Perekonnanimi", "Package number", "Task1", "Task2", "Task3.1"]);
  overview.addRow(["Alpha", "Student", 900001, "Yes", "Yes", "No"]);
  overview.addRow(["Beta", "Student", 900002, "Yes", "Yes", "No"]); // contradicts Task2!Done = No
  wb.addWorksheet("Notes").addRow(["ignore me"]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}
