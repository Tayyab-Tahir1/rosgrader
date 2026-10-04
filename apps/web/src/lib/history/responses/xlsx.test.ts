import ExcelJS from "exceljs";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { parseResponsesSheet } from "./parse";
import { SYNTHETIC_SUBMISSIONS, syntheticResponsesSheet } from "./testing/fixture";
import { googleShapedResponsesXlsx, syntheticResponsesXlsx } from "./testing/xlsx";
import { readResponsesWorkbook } from "./xlsx";

describe("readResponsesWorkbook (File → Download → Microsoft Excel)", () => {
  it("reads both tabs; date cells and text timestamps parse to the same submissions as the Sheets API", async () => {
    const fromXlsx = parseResponsesSheet(await readResponsesWorkbook(await syntheticResponsesXlsx()));
    const fromApi = parseResponsesSheet(syntheticResponsesSheet());
    expect(fromXlsx.submissions).toEqual(fromApi.submissions);
    expect(fromXlsx.submissions).toHaveLength(SYNTHETIC_SUBMISSIONS.length);
  });

  it("finds the responses tab when it is not called “Form responses 1”, and works without Numeric", async () => {
    const wb = new ExcelJS.Workbook();
    const tabs = syntheticResponsesSheet();
    wb.addWorksheet("Réponses au formulaire 1").addRows(tabs.responses as ExcelJS.CellValue[][]);
    const read = await readResponsesWorkbook(new Uint8Array(await wb.xlsx.writeBuffer()));
    expect(read.numeric).toBeNull();
    expect(parseResponsesSheet(read).submissions).toHaveLength(SYNTHETIC_SUBMISSIONS.length);
  });

  it("refuses empty, oversized or unreadable files", async () => {
    await expect(readResponsesWorkbook(new Uint8Array())).rejects.toThrow(/empty or larger/);
    await expect(readResponsesWorkbook(new Uint8Array(11 * 1024 * 1024))).rejects.toThrow(/empty or larger/);
    await expect(readResponsesWorkbook(new TextEncoder().encode("PK not really a zip"))).rejects.toThrow(/Not a readable .xlsx/);
  });

  it("refuses a small file that inflates past the limit (zip bomb), before the workbook is parsed", async () => {
    const zip = await JSZip.loadAsync(await syntheticResponsesXlsx());
    const cap = 1024 * 1024; // the same guard as the 64 MB default, at a test-sized limit
    zip.file("xl/bomb.xml", new Uint8Array(cap + 1));
    const bomb = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE", compressionOptions: { level: 9 } });
    expect(bomb.byteLength).toBeLessThan(cap / 10);
    await expect(readResponsesWorkbook(bomb, cap)).rejects.toThrow(/too large once unpacked/);
  });

  it("loads the real export's shape — a table with cell comments, formulas with cached values — to the API's submissions", async () => {
    const bytes = await googleShapedResponsesXlsx();
    const parts = Object.keys((await JSZip.loadAsync(bytes)).files);
    expect(parts).toEqual(expect.arrayContaining(["xl/tables/table1.xml", "xl/comments1.xml"]));
    expect(parts.some((p) => /vmlDrawing/.test(p))).toBe(true);
    const fromXlsx = parseResponsesSheet(await readResponsesWorkbook(bytes));
    expect(fromXlsx.submissions).toEqual(parseResponsesSheet(syntheticResponsesSheet()).submissions);
  });

  it("Task 1's export: “Total ” then 10 styled empty columns — the grades are read, not the empty last column", async () => {
    const wb = new ExcelJS.Workbook();
    const responses = wb.addWorksheet("Form responses 1");
    responses.addRows([
      ["Horodateur", "Adresse e-mail", "Code of the student grading (only the six numbers)", "Code of the student to grade (only six numbers)", "Criterion 1. [Nodes]", "Comments to the student"],
      [new Date(Date.UTC(2026, 2, 5, 14, 30, 5)), "alias.a@example.test", "900001", "100001", "Yes", "Fine."],
    ]);
    const numeric = wb.addWorksheet("Numeric");
    numeric.addRows([
      ["Horodateur", "Adresse e-mail", "Code of the student grading (only the six numbers)", "Code of the student to grade (only six numbers)", "Criterion 1.", "Comments to the student", "Total "],
      [new Date(Date.UTC(2026, 2, 5, 14, 30, 5)), "alias.a@example.test", "900001", "100001", 4, "", { formula: "E2*20", result: 80 }],
      ["", "", "", "", 0, "", { formula: "E3*20", result: 0 }], // a formula row after the data
    ]);
    for (const r of [1, 2, 3]) for (let c = 8; c <= 17; c++) numeric.getRow(r).getCell(c).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEFEFEF" } };
    const read = await readResponsesWorkbook(new Uint8Array(await wb.xlsx.writeBuffer()));
    expect(read.numeric?.[0].length).toBeGreaterThan(7);
    const out = parseResponsesSheet(read);
    expect(out.submissions.map((s) => s.grade)).toEqual([80]);
    expect(out.skipped).toEqual([]);
    expect(out.warnings).toEqual([]);
  });
});
