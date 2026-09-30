import { normKey } from "./form-parser";
import type { Rubric, RubricItem } from "./form-types";

/** Header texts of the responses-sheet columns that are not rubric answers. */
export interface ColumnMap {
  graderCode: string;
  studentCode: string;
  commentStudent: string | null;
  commentTeachers: string | null;
}

export interface ResponseInput {
  timestamp: Date;
  /** The grader's TalTech email; written when the sheet has an email column. */
  email: string;
  graderCode: string;
  studentCode: string;
  /** rowKey → the form's own option string. */
  answers: Record<string, string>;
  commentStudent?: string;
  commentTeachers?: string;
}

export class SheetMappingError extends Error {
  constructor(
    message: string,
    readonly missing: string[],
  ) {
    super(message);
    this.name = "SheetMappingError";
  }
}

const isIdentity = (i: RubricItem) => i.answerable && (i.kind === "short_text" || i.kind === "dropdown");

/**
 * Work out which form items feed the fixed sheet columns: the first two short-text / dropdown items are
 * grader and student codes (Task 3.2: "Grader" / "Student number" dropdowns); the paragraph items are the
 * student-facing and teacher-facing comments.
 */
export function columnMapFromRubric(rubric: Rubric): ColumnMap {
  const ids = rubric.items.filter(isIdentity);
  if (ids.length < 2) throw new SheetMappingError("Form has no grader/student identity fields", []);
  const paragraphs = rubric.items.filter((i) => i.answerable && i.kind === "paragraph");
  const student = paragraphs.find((p) => /student/i.test(p.title)) ?? paragraphs[0];
  const teachers = paragraphs.find((p) => p !== student && /teacher|staff|instructor/i.test(p.title)) ?? paragraphs.find((p) => p !== student);
  return {
    graderCode: ids[0].units[0].rowKey,
    studentCode: ids[1].units[0].rowKey,
    commentStudent: student?.units[0].rowKey ?? null,
    commentTeachers: teachers?.units[0].rowKey ?? null,
  };
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** Google-Sheets-locale timestamp `dd/MM/yyyy HH:mm:ss` in the sheet's time zone (default Tallinn). */
export function formatTimestamp(date: Date, timeZone = "Europe/Tallinn"): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.day}/${parts.month}/${parts.year} ${pad(Number(parts.hour))}:${parts.minute}:${parts.second}`;
}

const COERCED = [
  /^0\d+$/, // leading zeros would be dropped
  /^[+-]?\d+(?:[.,]\d+)?e[+-]?\d+$/i, // 1e3 → 1000
  /^\d{1,4}[/-]\d{1,4}$/, // 1/2, 3-4 → dates
  /^\d{1,4}[/.-]\d{1,4}[/.-]\d{1,4}$/, // 12/05/2026, 3.4.2026 → dates
  /^\d{1,2}:\d{2}(?::\d{2})?$/, // 12:30 → time
  /^[\d.,]+%$/, // 50% → 0.5
  /^(?:true|false)$/i, // → boolean
];

/**
 * Cell text for `valueInputOption=USER_ENTERED`, where Sheets parses what it is given. A leading `'` keeps the
 * value literal text: it neutralises formula injection (`= + - @`, also after leading whitespace / a newline)
 * and stops lossy coercion (dates, ranges, exponents, times, percentages, booleans, leading zeros). Plain
 * words and plain integers/decimals (option strings, 6-digit codes) pass through unchanged. The timestamp
 * column deliberately bypasses this so it stays a real date.
 */
export function safeCell(value: string): string {
  if (/^\s*[=+\-@]/.test(value)) return `'${value}`;
  if (COERCED.some((re) => re.test(value))) return `'${value}`;
  return value;
}

export interface BuiltRow {
  row: string[];
  /** Header columns nothing was written to and that are not a rubric key (e.g. added by hand to the sheet). */
  extraColumns: string[];
  /** Header texts that occur more than once. Only ones the grade or rubric never touches can appear here. */
  duplicateHeaders: string[];
  emailColumn: boolean;
}

const TIMESTAMP_HEADER = /^timestamp$/i;
const EMAIL_HEADER = /^e-?mail( address)?$/i;

/**
 * Place a grade into a row aligned with the sheet header. Fails loudly (`SheetMappingError`) when the header
 * lacks the timestamp column, the code columns, or a column for any answered key / non-empty comment.
 */
export function buildResponseRow(
  header: string[],
  input: ResponseInput,
  map: ColumnMap,
  opts: {
    timeZone?: string;
    /** Every rubric key (`rubric.units`); unfilled header columns outside this set are reported as extra. */
    knownKeys?: string[];
  } = {},
): BuiltRow {
  const index = new Map<string, number>();
  const duplicates = new Set<string>();
  header.forEach((h, i) => {
    const k = normKey(h);
    if (k === "") return;
    if (index.has(k)) duplicates.add(k);
    else index.set(k, i);
  });

  const row = header.map(() => "");
  const filled = new Set<number>();
  const missing: string[] = [];
  const put = (key: string, value: string, label = key): void => {
    const i = index.get(normKey(key));
    if (i === undefined) {
      missing.push(label);
      return;
    }
    row[i] = safeCell(value);
    filled.add(i);
  };

  const tsIndex = header.findIndex((h) => TIMESTAMP_HEADER.test(normKey(h)));
  if (tsIndex < 0) missing.push("Timestamp");
  else {
    row[tsIndex] = formatTimestamp(input.timestamp, opts.timeZone);
    filled.add(tsIndex);
  }
  const emailIndex = header.findIndex((h) => EMAIL_HEADER.test(normKey(h)));
  if (emailIndex >= 0) {
    row[emailIndex] = input.email;
    filled.add(emailIndex);
  }

  if (input.commentStudent && input.commentTeachers && map.commentStudent && map.commentTeachers &&
    normKey(map.commentStudent) === normKey(map.commentTeachers)) {
    throw new SheetMappingError(
      `Student and teacher comments resolve to the same column "${normKey(map.commentStudent)}"; the form has two items with that title`,
      [map.commentStudent],
    );
  }

  put(map.graderCode, input.graderCode);
  put(map.studentCode, input.studentCode);
  if (input.commentStudent) {
    if (map.commentStudent) put(map.commentStudent, input.commentStudent);
    else missing.push("student comment column");
  }
  if (input.commentTeachers) {
    if (map.commentTeachers) put(map.commentTeachers, input.commentTeachers);
    else missing.push("teacher comment column");
  }
  for (const [key, answer] of Object.entries(input.answers)) put(key, answer);

  const written = [map.graderCode, map.studentCode, ...(input.commentStudent && map.commentStudent ? [map.commentStudent] : []),
    ...(input.commentTeachers && map.commentTeachers ? [map.commentTeachers] : []), ...Object.keys(input.answers)];
  // A duplicated header makes the target column ambiguous: refuse rather than silently fill the first one.
  const ambiguous = [...new Set([...written, ...(opts.knownKeys ?? [])].map(normKey))].filter((k) => duplicates.has(k));
  if (ambiguous.length > 0) {
    throw new SheetMappingError(
      `Responses sheet has duplicate columns for: ${ambiguous.map((m) => `"${m}"`).join(", ")}`,
      ambiguous,
    );
  }
  if (missing.length > 0) {
    throw new SheetMappingError(
      `Responses sheet has no column for: ${missing.map((m) => `"${normKey(m)}"`).join(", ")}`,
      missing,
    );
  }

  const known = new Set((opts.knownKeys ?? []).map(normKey));
  const extraColumns = header.filter((h, i) => !filled.has(i) && normKey(h) !== "" && !known.has(normKey(h)));
  return { row, extraColumns, duplicateHeaders: [...duplicates], emailColumn: emailIndex >= 0 };
}

export interface ResponseIssue {
  key: string;
  problem: "unknown_key" | "invalid_option" | "missing_required";
  detail?: string;
}

/** Check a grade against the rubric: only known keys, only the form's own option strings, required rows answered. */
export function validateResponse(rubric: Rubric, input: ResponseInput): ResponseIssue[] {
  const issues: ResponseIssue[] = [];
  const units = new Map(rubric.units.map((u) => [normKey(u.rowKey), u]));
  const optionItems = new Map<string, RubricItem>();
  for (const item of rubric.items) for (const u of item.units) optionItems.set(normKey(u.rowKey), item);

  for (const [key, value] of Object.entries(input.answers)) {
    const unit = units.get(normKey(key));
    if (!unit) {
      issues.push({ key, problem: "unknown_key" });
      continue;
    }
    const item = optionItems.get(normKey(key));
    const choice = item && ["multiple_choice", "dropdown", "grid", "scale"].includes(item.kind);
    if (choice && !unit.options.includes(value) && !(item?.allowOther && value !== "")) {
      issues.push({ key, problem: "invalid_option", detail: value });
    }
  }
  const map = columnMapFromRubric(rubric);
  const fixed = new Set([map.graderCode, map.studentCode, map.commentStudent, map.commentTeachers].filter(Boolean).map((k) => normKey(k as string)));
  const answered = new Set(Object.keys(input.answers).map(normKey));
  for (const u of rubric.units) {
    const k = normKey(u.rowKey);
    if (u.required && !fixed.has(k) && !answered.has(k)) issues.push({ key: u.rowKey, problem: "missing_required" });
  }
  const dropdown = (key: string, value: string) => {
    const unit = units.get(normKey(key));
    if (unit && unit.options.length > 0 && !unit.options.includes(value)) {
      issues.push({ key, problem: "invalid_option", detail: value });
    }
  };
  dropdown(map.graderCode, input.graderCode);
  dropdown(map.studentCode, input.studentCode);
  return issues;
}
