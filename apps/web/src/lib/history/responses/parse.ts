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
  /** Sheet-level problems, said once (e.g. no grade column), instead of one line per row. */
  warnings: string[];
  /** False when the Numeric tab is missing or has no column with grades: rows then carry no grade, by design. */
  gradeColumn: boolean;
}

export const NO_GRADE_COLUMN = "No grade column found in the Numeric tab";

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

const STAMP = /^(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/;
/** Sheets serial day 0 (1899-12-30) as epoch ms: serial 25569 is 1970-01-01. */
const SERIAL_EPOCH_DAYS = 25569;
const DAY_MS = 86_400_000;
const MIN_YEAR = 2000;
const MAX_YEAR = 2100;

/** The wall clock in a cell as UTC epoch ms, rounded to the nearest second, or null. */
function wallClockMs(cell: unknown): number | null {
  if (cell instanceof Date) return Number.isNaN(cell.getTime()) ? null : cell.getTime();
  // the Sheets API with UNFORMATTED_VALUE + SERIAL_NUMBER: days since 1899-12-30 (the same wall clock as the .xlsx cell)
  if (typeof cell === "number") return Number.isFinite(cell) ? (cell - SERIAL_EPOCH_DAYS) * DAY_MS : null;
  const m = STAMP.exec(text(cell));
  if (!m) return null;
  const [d, mo, y, h, mi, sec] = m.slice(1, 7).map(Number);
  const ms = m[7] ? Number(m[7].padEnd(3, "0")) : 0;
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || sec > 59) return null;
  const wall = Date.UTC(y, mo - 1, d, h, mi, sec, ms);
  // 31/02 rolls over into March: refuse dates that do not exist
  return new Date(wall).getUTCDate() === d ? wall : null;
}

/**
 * A sheet timestamp as epoch ms: "dd/MM/yyyy HH:mm:ss" text, an .xlsx date cell (wall clock stored as UTC) or a Sheets
 * serial number — all rounded to the nearest second the same way, read as Tallinn wall clock. Null for anything
 * unreadable or outside 2000–2100; never throws (one bad cell must not stop the import).
 */
export function sheetTimestamp(cell: unknown): number | null {
  const raw = wallClockMs(cell);
  if (raw === null) return null;
  const w = new Date(Math.round(raw / 1000) * 1000);
  const y = w.getUTCFullYear();
  if (!Number.isFinite(y) || y < MIN_YEAR || y > MAX_YEAR) return null;
  const day = `${y}-${String(w.getUTCMonth() + 1).padStart(2, "0")}-${String(w.getUTCDate()).padStart(2, "0")}`;
  try {
    const at = tallinnTime(day, w.getUTCHours(), w.getUTCMinutes(), w.getUTCSeconds()).getTime();
    return Number.isNaN(at) ? null : at;
  } catch {
    return null;
  }
}

const NUMERIC_TAB = /^numeric$/i;
const RESPONSES_TAB_NAME = /form responses|réponses|vastused|antworten|respuestas/i;

/** Which tabs to read, by title: the same rule for the Sheets API and the .xlsx upload. */
export function pickResponseTabs(titles: string[]): { responses: string | null; numeric: string | null } {
  const numeric = titles.find((t) => NUMERIC_TAB.test(t.trim())) ?? null;
  const others = titles.filter((t) => t !== numeric);
  return { responses: others.find((t) => RESPONSES_TAB_NAME.test(t)) ?? others[0] ?? null, numeric };
}

interface Columns {
  stamp: number;
  email: number;
  graderCode: number;
  studentCode: number;
  commentStudent: number;
  commentTeachers: number;
  grade: number;
  /** Numeric "Bonus": shown with the answers, never added to the grade. */
  bonus: number;
  answers: { index: number; header: string }[];
}

function findColumns(header: string[], numeric: boolean): Columns | null {
  const at = (re: RegExp) => header.findIndex((h) => re.test(norm(h)));
  const stamp = at(/^(timestamp|horodateur|ajatempel|zeitstempel|marca temporal)$/);
  const email = at(/e-?mail|e-?post/); // "Email Address", "Adresse e-mail", "E-posti aadress"
  const graderCode = at(/code of the student grading/);
  const studentCode = at(/code of the student to grade/);
  if (stamp < 0 || studentCode < 0) return null;
  const commentStudent = at(/^comments? to (the )?student/);
  const commentTeachers = at(/^comments? to (the )?teachers?/);
  // "Total " (Task 1), "Grade" (Task 3.1)…; otherwise the last header that is not empty (an .xlsx export has styled
  // empty columns after it)
  // …never "Bonus", which is kept apart
  const bonus = numeric ? at(/^bonus(es)?$/) : -1;
  let grade = numeric ? at(/^(total|grade|grades|points|score|note|hinne)$/) : -1;
  if (numeric && grade < 0) grade = header.findLastIndex((h, i) => h.trim() !== "" && i !== bonus);
  const meta = new Set([stamp, email, graderCode, studentCode, commentStudent, commentTeachers, grade, bonus]);
  const answers = numeric
    ? []
    : header.flatMap((h, index) => (meta.has(index) || !h.trim() ? [] : [{ index, header: clip(h.trim(), MAX_HEADER) }])).slice(0, MAX_COLUMNS);
  return { stamp, email, graderCode, studentCode, commentStudent, commentTeachers, grade, bonus, answers };
}

/**
 * A row with no timestamp, codes or email: a formula row after the data (or a blank one), not a submission. A code
 * formula over an empty cell gives 0, which is blank too.
 */
function isIdentityBlank(row: unknown[], cols: Columns): boolean {
  const blank = (i: number, zeroIsBlank: boolean) => i < 0 || text(row[i]) === "" || (zeroIsBlank && text(row[i]) === "0");
  return blank(cols.stamp, false) && blank(cols.email, false) && blank(cols.graderCode, true) && blank(cols.studentCode, true);
}

function cell(row: unknown[], index: number, max: number): string {
  return index < 0 ? "" : clip(text(row[index]), max);
}

/** A code cell: unformatted reads turn "012345" into the number 12345 — give a whole number its 6 digits back. */
function codeCell(row: unknown[], index: number): string {
  const v = index < 0 ? undefined : row[index];
  if (typeof v === "number" && Number.isInteger(v) && v >= 0 && v < 1_000_000) return String(v).padStart(6, "0");
  return cell(row, index, MAX_FIELD);
}

function base(row: unknown[], cols: Columns, at: number, rowNumber: number): SheetSubmission {
  const graderCodeRaw = codeCell(row, cols.graderCode);
  const studentCodeRaw = codeCell(row, cols.studentCode);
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

/** Pairs a Numeric row with its response: the instant, the student and the grader (two graders can share a second). */
const key = (at: number, studentCodeRaw: string, grader: string) => `${at}|${studentCodeRaw}|${grader}`;
const graderOf = (s: Pick<SheetSubmission, "graderEmail" | "graderCodeRaw">) => s.graderEmail ?? s.graderCodeRaw;
const MAX_GRADE = 1000;
/** The two tabs may round the same instant a second apart (text vs serial): pair within ±1 s. */
const PAIR_TOLERANCE_MS = [0, -1000, 1000];

interface Untimed {
  probe: SheetSubmission;
  /** Position among the Numeric tab's data rows (after the header and the Weights row). */
  index: number;
  grade: number | null;
  bonus: number | null;
}

/** A Numeric row's grade (and bonus, shown with the answers, never added to the grade) onto its response. */
function applyNumeric(s: SheetSubmission, grade: number | null, bonus: number | null): void {
  s.grade = grade;
  if (bonus !== null && bonus !== 0) s.answers = { ...s.answers, Bonus: String(bonus) };
}

const pairKey = (s: SheetSubmission) => `${s.graderEmail ?? ""}|${s.studentCodeRaw}`;

/**
 * Numeric rows without a timestamp: by grader email + student code when that pair is unique on both sides, else by
 * position (Numeric data row i ↔ responses data row i) when both codes agree. Returns how many stayed unpaired.
 */
function pairUntimed(untimed: Untimed[], submissions: SheetSubmission[], byIndex: Map<number, SheetSubmission>): number {
  const count = <T>(items: T[], k: (t: T) => string) => items.reduce((m, t) => m.set(k(t), (m.get(k(t)) ?? 0) + 1), new Map<string, number>());
  const responseKeys = count(submissions, pairKey);
  const untimedKeys = count(untimed, (u) => pairKey(u.probe));
  let unpaired = 0;
  for (const u of untimed) {
    const k = pairKey(u.probe);
    const unique = u.probe.graderEmail !== null && responseKeys.get(k) === 1 && untimedKeys.get(k) === 1;
    const byPair = unique ? submissions.find((s) => pairKey(s) === k && s.grade === null) : undefined;
    const atRow = byIndex.get(u.index);
    const byRow =
      atRow && atRow.grade === null && atRow.studentCodeRaw === u.probe.studentCodeRaw && atRow.graderCodeRaw === u.probe.graderCodeRaw ? atRow : undefined;
    const match = byPair ?? byRow;
    if (match) applyNumeric(match, u.grade, u.bonus);
    else unpaired += 1;
  }
  return unpaired;
}

/** Both tabs → submissions. The Numeric tab is optional (no grades without it). */
export function parseResponsesSheet(tabs: { responses: unknown[][]; numeric: unknown[][] | null }): ParsedResponses {
  const header = (tabs.responses[0] ?? []).map(text);
  const cols = findColumns(header, false);
  if (!cols) throw new ResponsesSheetError("This is not a Google Forms responses sheet: no Timestamp and “Code of the student to grade” columns.");
  if (tabs.responses.length - 1 > MAX_SHEET_ROWS) throw new ResponsesSheetError(`The sheet has more than ${MAX_SHEET_ROWS} rows.`);
  const skipped: ParsedResponses["skipped"] = [];
  const submissions: SheetSubmission[] = [];
  const byKey = new Map<string, SheetSubmission>();
  /** Responses by instant and student only: for a Numeric tab without the grader columns, when there is exactly one. */
  const byTime = new Map<string, SheetSubmission[]>();

  /** Responses by their position among the data rows (the Numeric tab mirrors them row by row). */
  const byIndex = new Map<number, SheetSubmission>();

  tabs.responses.slice(1).forEach((row, i) => {
    if (!Array.isArray(row) || isIdentityBlank(row, cols)) return;
    const at = sheetTimestamp(row[cols.stamp]);
    if (at === null) return void skipped.push({ row: i + 2, reason: "no readable timestamp" });
    const s = base(row, cols, at, i + 2);
    byIndex.set(i, s);
    s.answers = Object.fromEntries(cols.answers.flatMap((a) => {
      const v = cell(row, a.index, MAX_ANSWER);
      return v ? [[a.header, v]] : [];
    }));
    s.commentStudent = cell(row, cols.commentStudent, MAX_COMMENT) || null;
    s.commentTeachers = cell(row, cols.commentTeachers, MAX_COMMENT) || null;
    submissions.push(s);
    byKey.set(key(at, s.studentCodeRaw, graderOf(s)), s);
    const loose = `${at}|${s.studentCodeRaw}`;
    byTime.set(loose, [...(byTime.get(loose) ?? []), s]);
  });

  const numeric = tabs.numeric;
  const warnings: string[] = [];
  let sawGrade = false;
  if (numeric && numeric.length > 0) {
    if (numeric.length - 1 > MAX_SHEET_ROWS + 1) throw new ResponsesSheetError(`The Numeric tab has more than ${MAX_SHEET_ROWS} rows.`);
    const ncols = findColumns((numeric[0] ?? []).map(text), true);
    if (!ncols) throw new ResponsesSheetError("The Numeric tab has no Timestamp and “Code of the student to grade” columns.");
    const untimed: Untimed[] = [];
    let dataIndex = -1;
    numeric.slice(1).forEach((row, i) => {
      if (!Array.isArray(row) || /^weights?$/i.test(text(row[0]))) return;
      dataIndex += 1;
      if (isIdentityBlank(row, ncols)) return;
      let grade = parseNumber(row[ncols.grade]);
      if (grade !== null) sawGrade = true;
      if (grade !== null && (grade < 0 || grade > MAX_GRADE)) {
        skipped.push({ row: i + 2, reason: "Numeric tab: grade out of range" });
        grade = null;
      }
      const bonus = ncols.bonus < 0 ? null : parseNumber(row[ncols.bonus]);
      const at = sheetTimestamp(row[ncols.stamp]);
      if (at === null) {
        // Google's export can leave the Numeric timestamp empty: paired after the loop by email + code, or by position
        if (text(row[ncols.stamp]) === "") untimed.push({ probe: base(row, ncols, 0, i + 2), index: dataIndex, grade, bonus });
        else skipped.push({ row: i + 2, reason: "Numeric tab: no readable timestamp" });
        return;
      }
      const probe = base(row, ncols, at, i + 2);
      const exact = PAIR_TOLERANCE_MS.map((d) => byKey.get(key(at + d, probe.studentCodeRaw, graderOf(probe)))).find((m) => m !== undefined);
      const loose = PAIR_TOLERANCE_MS.map((d) => byTime.get(`${at + d}|${probe.studentCodeRaw}`)).find((l) => l?.length === 1)?.[0];
      const match = exact ?? (loose && loose.grade === null ? loose : undefined);
      if (match) return void applyNumeric(match, grade, bonus);
      // Graded in Numeric only (the response row was deleted): still a grading, without answers.
      const s = probe;
      applyNumeric(s, grade, bonus);
      s.commentStudent = cell(row, ncols.commentStudent, MAX_COMMENT) || null;
      submissions.push(s);
      byKey.set(key(at, s.studentCodeRaw, graderOf(s)), s);
    });
    const unpaired = pairUntimed(untimed, submissions, byIndex);
    if (unpaired > 0) warnings.push(`${unpaired} Numeric ${unpaired === 1 ? "row has" : "rows have"} no timestamp and could not be paired with a response — ${unpaired === 1 ? "its grade was" : "their grades were"} not read.`);
  }
  // a Numeric tab whose grade column holds no number at all: one warning, not one "without a grade" per row
  if (numeric && numeric.length > 1 && !sawGrade && submissions.length > 0) warnings.push(NO_GRADE_COLUMN);
  return { submissions: submissions.sort((a, b) => a.at - b.at || a.row - b.row), skipped, warnings, gradeColumn: sawGrade };
}
