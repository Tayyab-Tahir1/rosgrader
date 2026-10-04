import ExcelJS from "exceljs";
import { z } from "zod";
import { loadWorkbookSafely, UnsafeWorkbookError, type WorkbookLimits } from "./safe-load";
import {
  type GradingRow,
  type GradingWorkbook,
  type OverviewRow,
  OVERVIEW_SHEET,
  slugOfSheetName,
  type TaskSheet,
} from "./types";

export class WorkbookError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkbookError";
  }
}

const MAX_BYTES = 20 * 1024 * 1024;
/** Rows read per sheet; a stray cell far down a sheet must not make the parser walk a million empty rows. */
export const MAX_ROWS = 5000;
/** The shared hardened reader's limits for the grading workbook (a few task sheets plus the Overview). */
const WORKBOOK_LIMITS: WorkbookLimits = {
  maxBytes: MAX_BYTES,
  maxInflated: 128 * 1024 * 1024,
  maxEntries: 1000,
  maxMergeRows: MAX_ROWS + 100,
  maxMergeCols: 500,
  maxMergedCells: 200_000,
};
const bufferSchema = z.instanceof(Uint8Array).refine((b) => b.byteLength > 0 && b.byteLength <= MAX_BYTES, "invalid size");

/** Flatten every cell flavour exceljs can hand back (rich text, formulas, hyperlinks, dates) to plain text. */
export function cellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object") {
    if ("richText" in value) return value.richText.map((r) => r.text).join("").trim();
    if ("result" in value && value.result !== undefined) return cellText(value.result as ExcelJS.CellValue);
    if ("text" in value && typeof value.text === "string") return value.text.trim();
    if ("error" in value) return "";
  }
  return "";
}

const YES = new Set(["yes", "y", "true", "1", "x", "✓", "✔", "jah"]);
const NO = new Set(["no", "n", "false", "0", "ei"]);

/** Yes/No-ish cell → boolean; blank or unrecognised → null. */
export function parseYesNo(text: string): boolean | null {
  const t = text.trim().toLowerCase();
  if (YES.has(t)) return true;
  if (NO.has(t)) return false;
  return null;
}

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

function findHeader(sheet: ExcelJS.Worksheet): { row: number; cols: Map<string, number> } | null {
  const limit = Math.min(sheet.rowCount, 10);
  for (let r = 1; r <= limit; r++) {
    const cols = new Map<string, number>();
    sheet.getRow(r).eachCell({ includeEmpty: false }, (cell, col) => {
      const key = norm(cellText(cell.value));
      if (key !== "" && !cols.has(key)) cols.set(key, col);
    });
    if (cols.has("eesnimi") && cols.has("perekonnanimi")) return { row: r, cols };
  }
  return null;
}

function parseTaskSheet(sheet: ExcelJS.Worksheet, slug: string, warnings: string[]): TaskSheet | null {
  const header = findHeader(sheet);
  if (!header) {
    warnings.push(`Sheet "${sheet.name}" has no Eesnimi / Perekonnanimi header; skipped`);
    return null;
  }
  const at = (row: ExcelJS.Row, name: string) => {
    const col = header.cols.get(name);
    return col ? cellText(row.getCell(col).value) : "";
  };
  const rows: GradingRow[] = [];
  const last = Math.min(sheet.rowCount, header.row + MAX_ROWS);
  if (sheet.rowCount > last) warnings.push(`Sheet "${sheet.name}": only the first ${MAX_ROWS} rows were read`);
  for (let r = header.row + 1; r <= last; r++) {
    const row = sheet.getRow(r);
    const firstName = at(row, "eesnimi");
    const lastName = at(row, "perekonnanimi");
    if (firstName === "" && lastName === "") continue;
    rows.push({
      firstName,
      lastName,
      packageNumber: at(row, "package number"),
      submitted: parseYesNo(at(row, "hw submitted")),
      grader: at(row, "grader"),
      done: parseYesNo(at(row, "done")),
      comments: at(row, "comments"),
    });
  }
  return { slug, sheetName: sheet.name, rows };
}

function parseOverview(sheet: ExcelJS.Worksheet, warnings: string[]): OverviewRow[] {
  const header = findHeader(sheet);
  if (!header) {
    warnings.push(`Sheet "${sheet.name}" has no Eesnimi / Perekonnanimi header; skipped`);
    return [];
  }
  const taskCols: [string, number][] = [];
  for (const [name, col] of header.cols) {
    const slug = slugOfSheetName(name);
    if (slug) taskCols.push([slug, col]);
  }
  const out: OverviewRow[] = [];
  const last = Math.min(sheet.rowCount, header.row + MAX_ROWS);
  if (sheet.rowCount > last) warnings.push(`Sheet "${sheet.name}": only the first ${MAX_ROWS} rows were read`);
  for (let r = header.row + 1; r <= last; r++) {
    const row = sheet.getRow(r);
    const get = (name: string) => (header.cols.get(name) ? cellText(row.getCell(header.cols.get(name)!).value) : "");
    const firstName = get("eesnimi");
    const lastName = get("perekonnanimi");
    if (firstName === "" && lastName === "") continue;
    out.push({
      firstName,
      lastName,
      packageNumber: get("package number"),
      tasks: Object.fromEntries(taskCols.map(([slug, col]) => [slug, parseYesNo(cellText(row.getCell(col).value))])),
    });
  }
  return out;
}

/**
 * Read the course's grading workbook: sheets `Task1`, `Task2`, `Task3.1`, … plus `Overview`.
 * Pure parsing — nothing is matched against the database here (see `planImport`).
 */
export async function importGradingWorkbook(buffer: Uint8Array): Promise<GradingWorkbook> {
  const ok = bufferSchema.safeParse(buffer);
  if (!ok.success) throw new WorkbookError("Workbook is empty or larger than 20 MB");
  let wb: ExcelJS.Workbook;
  try {
    wb = await loadWorkbookSafely(buffer, WORKBOOK_LIMITS);
  } catch (error) {
    if (!(error instanceof UnsafeWorkbookError)) throw error;
    throw new WorkbookError(/not a readable/i.test(error.message) ? "Not a readable .xlsx workbook" : error.message);
  }
  const warnings: string[] = [];
  const tasks: TaskSheet[] = [];
  let overview: OverviewRow[] = [];
  const seen = new Set<string>();
  for (const sheet of wb.worksheets) {
    if (norm(sheet.name) === norm(OVERVIEW_SHEET)) {
      overview = parseOverview(sheet, warnings);
      continue;
    }
    const slug = slugOfSheetName(sheet.name);
    if (!slug) {
      warnings.push(`Ignored sheet "${sheet.name}"`);
      continue;
    }
    if (seen.has(slug)) {
      warnings.push(`Duplicate sheet for ${slug}: "${sheet.name}" ignored`);
      continue;
    }
    seen.add(slug);
    const parsed = parseTaskSheet(sheet, slug, warnings);
    if (parsed) tasks.push(parsed);
  }
  if (tasks.length === 0) throw new WorkbookError("No Task sheets found (expected names like Task1, Task2, Task3.1)");
  return { tasks, overview, warnings };
}
