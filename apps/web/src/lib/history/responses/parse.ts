import { parseNumber } from "@/lib/google/weights";
import { tallinnTime } from "@/lib/notify/grade-by";

/**
 * A Google Forms responses sheet (S26): the "Form responses 1" tab, one row per submission with the chosen option
 * per grid row and both comments, and the "Numeric" tab with the points and the final `Grade` of the same
 * submissions. Both tabs arrive as plain cell rows — from the Sheets API (strings) or an .xlsx download (dates as
 * Date cells) — and become one list of submissions. Everything here is untrusted text: cells are clipped and never
 * interpreted beyond what is listed.
 */

export class ResponsesSheetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ResponsesSheetError";
  }
}

export interface SheetSubmission {
  /** 1-based row in the responses tab (in the Numeric tab for a submission only found there). */
  row: number;
  /** Epoch ms of the timestamp, read as Europe/Tallinn wall clock. */
  at: number;
  graderEmail: string | null;
  /** Digits of "Code of the student grading" ("900002IAPM" → "900002"); null when it has none. */
  graderCode: string | null;
  graderCodeRaw: string;
  /** Exactly 6 digits after trimming, else null. */
  studentCode: string | null;
  studentCodeRaw: string;
  /** Responses-tab header (criterion [row]) → chosen option. */
  answers: Record<string, string>;
  commentStudent: string | null;
  commentTeachers: string | null;
  /** Numeric `Grade` (out of 100); null when missing. */
  grade: number | null;
}

export interface ParsedResponses {
  submissions: SheetSubmission[];
  skipped: { row: number; reason: string }[];
}

export const MAX_SHEET_ROWS = 5000;
const MAX_COLUMNS = 200;
const MAX_HEADER = 500;
const MAX_ANSWER = 500;
const MAX_COMMENT = 5000;
const MAX_FIELD = 320;

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

function text(cell: unknown): string {
  if (cell === null || cell === undefined) return "";
  if (typeof cell === "string") return cell.trim();
  if (typeof cell === "number" || typeof cell === "boolean") return String(cell);
  return "";
}

const STAMP = /^(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d{2}):(\d{2})$/;

/** A sheet timestamp as epoch ms: "dd/MM/yyyy HH:mm:ss" text, or an .xlsx date cell (wall clock stored as UTC). */
export function sheetTimestamp(cell: unknown): number | null {
  let parts: number[];
  if (cell instanceof Date) {
    if (Number.isNaN(cell.getTime())) return null;
    parts = [cell.getUTCDate(), cell.getUTCMonth() + 1, cell.getUTCFullYear(), cell.getUTCHours(), cell.getUTCMinutes(), cell.getUTCSeconds()];
  } else {
    const m = STAMP.exec(text(cell));
    if (!m) return null;
    parts = m.slice(1).map(Number);
  }
  const [d, mo, y, h, mi, s] = parts;
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null;
  const day = `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const at = tallinnTime(day, h, mi, s);
  // 31/02 rolls over into March: refuse dates that do not exist.
  return Number.isNaN(at.getTime()) || new Date(Date.UTC(y, mo - 1, d)).getUTCDate() !== d ? null : at.getTime();
}

interface Columns {
  stamp: number;
  email: number;
  graderCode: number;
  studentCode: number;
  commentStudent: number;
  commentTeachers: number;
  grade: number;
  answers: { index: number; header: string }[];
}

function findColumns(header: string[], numeric: boolean): Columns | null {
  const at = (re: RegExp) => header.findIndex((h) => re.test(norm(h)));
  const stamp = at(/^(timestamp|horodateur|ajatempel|zeitstempel|marca temporal)$/);
  const email = at(/e-?mail/);
  const graderCode = at(/code of the student grading/);
  const studentCode = at(/code of the student to grade/);
  if (stamp < 0 || studentCode < 0) return null;
  const commentStudent = at(/^comments? to (the )?student/);
  const commentTeachers = at(/^comments? to (the )?teachers?/);
  let grade = numeric ? at(/^(grade|note|hinne)$/) : -1;
  if (numeric && grade < 0) grade = header.length - 1;
  const meta = new Set([stamp, email, graderCode, studentCode, commentStudent, commentTeachers, grade]);
  const answers = numeric
    ? []
    : header.flatMap((h, index) => (meta.has(index) || !h.trim() ? [] : [{ index, header: clip(h.trim(), MAX_HEADER) }])).slice(0, MAX_COLUMNS);
  return { stamp, email, graderCode, studentCode, commentStudent, commentTeachers, grade, answers };
}

function cell(row: unknown[], index: number, max: number): string {
  return index < 0 ? "" : clip(text(row[index]), max);
}

function base(row: unknown[], cols: Columns, at: number, rowNumber: number): SheetSubmission {
  const graderCodeRaw = cell(row, cols.graderCode, MAX_FIELD);
  const studentCodeRaw = cell(row, cols.studentCode, MAX_FIELD);
  const digits = graderCodeRaw.replace(/\D/g, "");
  return {
    row: rowNumber,
    at,
    graderEmail: cell(row, cols.email, MAX_FIELD).toLowerCase() || null,
    graderCode: digits || null,
    graderCodeRaw,
    studentCode: /^\d{6}$/.test(studentCodeRaw) ? studentCodeRaw : null,
    studentCodeRaw,
    answers: {},
    commentStudent: null,
    commentTeachers: null,
    grade: null,
  };
}

const key = (at: number, studentCodeRaw: string) => `${at}|${studentCodeRaw}`;

/** Both tabs → submissions. The Numeric tab is optional (no grades without it). */
export function parseResponsesSheet(tabs: { responses: unknown[][]; numeric: unknown[][] | null }): ParsedResponses {
  const header = (tabs.responses[0] ?? []).map(text);
  const cols = findColumns(header, false);
  if (!cols) throw new ResponsesSheetError("This is not a Google Forms responses sheet: no Timestamp and “Code of the student to grade” columns.");
  if (tabs.responses.length - 1 > MAX_SHEET_ROWS) throw new ResponsesSheetError(`The sheet has more than ${MAX_SHEET_ROWS} rows.`);
  const skipped: ParsedResponses["skipped"] = [];
  const submissions: SheetSubmission[] = [];
  const byKey = new Map<string, SheetSubmission>();

  tabs.responses.slice(1).forEach((row, i) => {
    if (!Array.isArray(row) || row.every((c) => text(c) === "")) return;
    const at = sheetTimestamp(row[cols.stamp]);
    if (at === null) return void skipped.push({ row: i + 2, reason: "no readable timestamp" });
    const s = base(row, cols, at, i + 2);
    s.answers = Object.fromEntries(cols.answers.flatMap((a) => {
      const v = cell(row, a.index, MAX_ANSWER);
      return v ? [[a.header, v]] : [];
    }));
    s.commentStudent = cell(row, cols.commentStudent, MAX_COMMENT) || null;
    s.commentTeachers = cell(row, cols.commentTeachers, MAX_COMMENT) || null;
    submissions.push(s);
    byKey.set(key(at, s.studentCodeRaw), s);
  });

  const numeric = tabs.numeric;
  if (numeric && numeric.length > 0) {
    if (numeric.length - 1 > MAX_SHEET_ROWS + 1) throw new ResponsesSheetError(`The Numeric tab has more than ${MAX_SHEET_ROWS} rows.`);
    const ncols = findColumns((numeric[0] ?? []).map(text), true);
    if (!ncols) throw new ResponsesSheetError("The Numeric tab has no Timestamp and “Code of the student to grade” columns.");
    numeric.slice(1).forEach((row, i) => {
      if (!Array.isArray(row) || /^weights?$/i.test(text(row[0])) || row.every((c) => text(c) === "")) return;
      const at = sheetTimestamp(row[ncols.stamp]);
      if (at === null) return void skipped.push({ row: i + 2, reason: "Numeric tab: no readable timestamp" });
      const grade = parseNumber(row[ncols.grade]);
      const studentCodeRaw = cell(row, ncols.studentCode, MAX_FIELD);
      const match = byKey.get(key(at, studentCodeRaw));
      if (match) {
        match.grade = grade;
        return;
      }
      // Graded in Numeric only (the response row was deleted): still a grading, without answers.
      const s = base(row, ncols, at, i + 2);
      s.grade = grade;
      s.commentStudent = cell(row, ncols.commentStudent, MAX_COMMENT) || null;
      submissions.push(s);
      byKey.set(key(at, studentCodeRaw), s);
    });
  }
  return { submissions: submissions.sort((a, b) => a.at - b.at || a.row - b.row), skipped };
}
