import { and, eq, inArray, lt, or } from "drizzle-orm";
import { audit } from "@/lib/audit";
import type { Db } from "@/lib/db/db";
import { grades, rubricVersions, students, tasks, users } from "@/lib/db/schema";
import { normKey } from "@/lib/google/form-parser";
import { buildResponseRow, type ColumnMap } from "@/lib/google/response-row";
import { appendRow, readHeader, RESPONSES_TAB, type SheetsClient, SheetsApiError, tabRange } from "@/lib/google/sheets";
import { own, type Rubric, rubricSchema, unitsOf } from "@/lib/rubrics/model";
import { isAllowlisted, SafeModeBlocked } from "@/lib/safety/guard";
import { getSafetyMode } from "@/lib/safety/mode";
import { reviewBucket } from "@/lib/review/state";
import { loadScores, scoreKey } from "./repo";

/** What the append needs from Google Sheets (the real client, or a fake in tests). */
export interface SheetsPort {
  header(sheetId: string): Promise<string[]>;
  /** Every row of the responses tab as displayed (header first) — read before re-sending an ambiguous grade. */
  rows(sheetId: string): Promise<string[][]>;
  append(sheetId: string, row: string[]): Promise<{ sheetRow: number }>;
}

export function sheetsPort(client: SheetsClient): SheetsPort {
  return {
    header: (id) => readHeader(client, id),
    rows: async (id) => (await client.getValues(id, tabRange(RESPONSES_TAB, "A:ZZZ"))).map((r) => r.map((c) => String(c ?? ""))),
    append: (id, row) => appendRow(client, id, RESPONSES_TAB, row),
  };
}

/** Which sheet columns carry the identity codes and the two comments, from the rubric's field roles. */
export function columnMapOf(rubric: Rubric): ColumnMap {
  const units = unitsOf(rubric);
  const key = (role: string) => units.find((u) => u.role === role)?.key ?? null;
  return {
    graderCode: key("grader_code") ?? "Code of the student grading (your student code)",
    studentCode: key("student_code") ?? "Code of the student to grade",
    commentStudent: key("student_comment"),
    commentTeachers: key("teacher_comment"),
  };
}

/** S19: shown when a row goes out without the student's code (never blocks the append). */
export const MISSING_CODE_WARNING = "Student code missing — fill it in Admin → Students";

export type AppendOutcome =
  | { status: "appended"; sheetRow: number; warning?: string }
  | { status: "failed"; error: string }
  /** The request may have reached the sheet (timeout, 5xx, network error, stale send): reconcile before any re-send. */
  | { status: "unknown"; error: string }
  | { status: "skipped"; reason: string };

/** Why a grade's row may not go to this sheet right now, or null when it may. */
export function sheetGate(db: Pick<Db, "select">, isTest: boolean, sheetId: string): "test_grade" | "safe_mode" | null {
  const { mode } = getSafetyMode(db);
  if (mode === "live") return isTest ? "test_grade" : null;
  return isAllowlisted("sheet_write", sheetId) ? null : "safe_mode";
}

/** A claim older than this is taken to be from a request that died mid-append; it may be reconciled. */
export const SENDING_STALE_MS = 5 * 60 * 1000;

type SheetState = Pick<typeof grades.$inferSelect, "isCurrent" | "sheetStatus" | "updatedAt"> & { isTest?: boolean };

/** A send that may have reached the sheet: its retry must look for the row first. */
function ambiguous(g: SheetState, now: Date): boolean {
  return g.sheetStatus === "unknown" || (g.sheetStatus === "sending" && now.getTime() - g.updatedAt.getTime() > SENDING_STALE_MS);
}

/**
 * What the grader / admin may do about a current grade's missing row: "retry" a definite failure (nothing was
 * written), "reconcile" an ambiguous one (look for the row first, append only if it is not there), or nothing.
 */
export function sheetRetryable(g: SheetState, now = new Date(), live = false): false | "retry" | "reconcile" {
  if (!g.isCurrent) return false;
  // a real grade that was held back while the app happened to be in safe mode goes out once it is live
  if (g.sheetStatus === "skipped_safe_mode") return live && g.isTest === false ? "retry" : false;
  if (g.sheetStatus === "failed") return "retry";
  if (ambiguous(g, now)) return "reconcile";
  if (g.sheetStatus === "pending" && now.getTime() - g.updatedAt.getTime() > SENDING_STALE_MS) return "retry";
  return false;
}

/**
 * Was the append definitely refused (a 4xx: nothing written) or might it have landed (timeout, 5xx, network error,
 * an unreadable reply)? Only a definite refusal may be retried blind.
 */
export function failureKind(error: unknown): "failed" | "unknown" {
  if (error instanceof SheetsApiError) return error.status >= 400 && error.status < 500 && error.status !== 408 ? "failed" : "unknown";
  return "unknown";
}

const digits = (s: string) => (s.match(/\d+/g) ?? []).map(Number);
const sameCode = (a: string | undefined, b: string | undefined) => (a ?? "").trim().replace(/^0+(?=\d)/, "") === (b ?? "").trim().replace(/^0+(?=\d)/, "");

/**
 * The 1-based sheet row that already carries this grade: same timestamp (compared by its numbers, so the sheet's
 * own date rendering — padding, day/month order — does not matter) and the same grader and student codes.
 */
export function findGradeRow(header: string[], rows: string[][], ours: string[], map: ColumnMap): number | null {
  const ts = header.findIndex((h) => /^timestamp$/i.test(normKey(h)));
  const gc = header.findIndex((h) => normKey(h) === normKey(map.graderCode));
  const sc = header.findIndex((h) => normKey(h) === normKey(map.studentCode));
  if (ts < 0 || gc < 0 || sc < 0) return null;
  const want = digits(ours[ts] ?? "");
  const swapped = [want[1], want[0], ...want.slice(2)];
  const sameTime = (cell: string) => {
    const got = digits(cell);
    return got.length === want.length && (got.every((n, i) => n === want[i]) || got.every((n, i) => n === swapped[i]));
  };
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (sameTime(r[ts] ?? "") && sameCode(r[gc], ours[gc]) && sameCode(r[sc], ours[sc])) return i + 1;
  }
  return null;
}

/**
 * Append one saved grade to the task's Google responses sheet (legacy output, per-task toggle): the row matches
 * the header exactly (S2 `buildResponseRow`). Never a duplicate row:
 * - the grade is claimed ("sending") before the network call, so two requests never both send it;
 * - a definite refusal (4xx, or a failure before anything was sent) is `failed` and may be retried as is;
 * - anything that may have reached the sheet (timeout, 5xx, network error, a send that died) is `unknown`, and
 *   its retry first reads the tab back: a row with this grade's timestamp and codes is recorded as appended
 *   instead of sending it again. If the tab cannot be read, the grade stays `unknown`.
 * Only the current, **approved** grade goes out (the reviewing admin's approval triggers it): a resubmitted grade is
 * a new grade row, i.e. a correction row once its predecessor was approved and appended. `sheets` may be a
 * connector, so a failure to connect is recorded like any other.
 */
export async function appendGradeToSheet(db: Db, gradeId: number, sheets: SheetsPort | (() => Promise<SheetsPort>), now = new Date()): Promise<AppendOutcome> {
  const g = db.select().from(grades).where(eq(grades.id, gradeId)).get();
  if (!g) return { status: "skipped", reason: "grade not found" };
  if (g.sheetStatus === "appended" && g.sheetRow) return { status: "appended", sheetRow: g.sheetRow };
  if (g.sheetStatus === "none") return { status: "skipped", reason: "sheet output is off for this task" };
  if (!g.isCurrent) return { status: "skipped", reason: "a newer grade replaced this one" };
  // Only an approved version goes to the sheet (S9): the grader's Submit alone never does, and a grade that changed
  // after its approval waits for the reviewer again.
  if (reviewBucket(g, loadScores(db, [g.taskId]).get(scoreKey(g.taskId, g.studentId)) ?? null) !== "approved") return { status: "skipped", reason: "waiting for approval" };
  const task = db.select().from(tasks).where(eq(tasks.id, g.taskId)).get();
  if (!task?.responsesSheetId || !g.rubricVersionId) return { status: "skipped", reason: "no responses sheet linked" };
  // Safe mode (PLAN §3): nothing reaches a real sheet. A test grade never goes to a real sheet in live mode either;
  // in safe mode only an allowlisted copy of the sheet receives rows. Not a failure: no retry loop.
  const gate = sheetGate(db, g.isTest, task.responsesSheetId);
  if (gate) {
    db.update(grades).set({ sheetStatus: "skipped_safe_mode", sheetError: gate, updatedAt: now }).where(eq(grades.id, g.id)).run();
    audit(db, { actorId: null, action: "grade.sheet_skipped", target: `task:${g.taskId}/student:${g.studentId}`, meta: { gradeId: g.id, reason: gate } }, now);
    return { status: "skipped", reason: gate === "test_grade" ? "test grade" : "safe mode" };
  }
  const reconcile = ambiguous(g, now);
  const claimed = db
    .update(grades)
    .set({ sheetStatus: "sending", updatedAt: now })
    .where(
      and(
        eq(grades.id, g.id),
        eq(grades.isCurrent, true),
        or(
          inArray(grades.sheetStatus, ["pending", "failed", "unknown", "skipped_safe_mode"]),
          and(eq(grades.sheetStatus, "sending"), lt(grades.updatedAt, new Date(now.getTime() - SENDING_STALE_MS))),
        ),
      ),
    )
    .returning({ id: grades.id })
    .get();
  if (!claimed) return { status: "skipped", reason: "the row is already being sent" };
  const record = (kind: "failed" | "unknown", error: string): AppendOutcome => {
    db.update(grades)
      .set({ sheetStatus: kind, sheetError: error.slice(0, 500), sheetAttempts: g.sheetAttempts + 1, updatedAt: now })
      .where(eq(grades.id, g.id))
      .run();
    audit(db, { actorId: null, action: "grade.sheet_failed", target: `task:${g.taskId}/student:${g.studentId}`, meta: { gradeId: g.id, kind, error: error.slice(0, 200) } }, now);
    return { status: kind, error };
  };
  const message = (error: unknown) => (error instanceof Error ? error.message : "Could not write to the responses sheet");
  let sending = false;
  try {
    const version = db.select().from(rubricVersions).where(eq(rubricVersions.id, g.rubricVersionId)).get();
    const rubric = rubricSchema.parse(version?.content);
    const map = columnMapOf(rubric);
    const grader = db.select().from(users).where(eq(users.id, g.graderId)).get();
    const student = db.select().from(students).where(eq(students.id, g.studentId)).get();
    const skip = new Set([map.graderCode, map.studentCode, map.commentStudent, map.commentTeachers].filter(Boolean) as string[]);
    const answers: Record<string, string> = {};
    for (const u of unitsOf(rubric)) {
      if (skip.has(u.key)) continue;
      const a = own(g.answers as Record<string, string | string[]>, u.key);
      if (a === undefined || a === "" || (Array.isArray(a) && a.length === 0)) continue;
      // Google Forms writes checkbox answers as "A, B"
      answers[u.key] = Array.isArray(a) ? a.join(", ") : a;
    }
    const port = typeof sheets === "function" ? await sheets() : sheets;
    const header = await port.header(task.responsesSheetId);
    const built = buildResponseRow(
      header,
      {
        timestamp: g.createdAt,
        email: grader?.email ?? "",
        graderCode: String(own(g.answers as Record<string, unknown>, map.graderCode) ?? grader?.graderCode ?? ""),
        studentCode: String(own(g.answers as Record<string, unknown>, map.studentCode) ?? student?.code ?? ""),
        answers,
        commentStudent: g.commentStudent ?? undefined,
        commentTeachers: g.commentTeachers ?? undefined,
      },
      map,
      { knownKeys: unitsOf(rubric).map((u) => u.key) },
    );
    if (reconcile) {
      const found = findGradeRow(header, await port.rows(task.responsesSheetId), built.row, map);
      if (found) {
        db.update(grades).set({ sheetStatus: "appended", sheetRow: found, sheetError: null, updatedAt: now }).where(eq(grades.id, g.id)).run();
        audit(db, { actorId: null, action: "grade.sheet_reconciled", target: `task:${g.taskId}/student:${g.studentId}`, meta: { gradeId: g.id, sheetRow: found } }, now);
        return { status: "appended", sheetRow: found };
      }
    }
    sending = true;
    const { sheetRow } = await port.append(task.responsesSheetId, built.row);
    const warning = String(own(g.answers as Record<string, unknown>, map.studentCode) ?? student?.code ?? "").trim() === "" ? MISSING_CODE_WARNING : undefined;
    db.update(grades).set({ sheetStatus: "appended", sheetRow, sheetError: null, sheetAttempts: g.sheetAttempts + 1, updatedAt: now }).where(eq(grades.id, g.id)).run();
    audit(db, { actorId: null, action: "grade.sheet_appended", target: `task:${g.taskId}/student:${g.studentId}`, meta: { gradeId: g.id, sheetRow, ...(warning ? { warning } : {}) } }, now);
    return warning ? { status: "appended", sheetRow, warning } : { status: "appended", sheetRow };
  } catch (error) {
    // the safe-mode guard fires before any request is made, so this is a definite "not sent" — never "unknown"
    if (error instanceof SafeModeBlocked) {
      db.update(grades).set({ sheetStatus: "skipped_safe_mode", sheetError: "safe_mode", updatedAt: now }).where(eq(grades.id, g.id)).run();
      audit(db, { actorId: null, action: "grade.sheet_skipped", target: `task:${g.taskId}/student:${g.studentId}`, meta: { gradeId: g.id, reason: "safe_mode" } }, now);
      return { status: "skipped", reason: "safe mode" };
    }
    // nothing sent yet: definite, unless an earlier attempt may already have written the row
    if (!sending) return record(reconcile ? "unknown" : "failed", message(error));
    return record(failureKind(error), message(error));
  }
}

/**
 * Once the app is live, send the rows of real (non-test) grades that were held back as `skipped_safe_mode`
 * (e.g. saved just before the switch). Test grades are never touched. Safe to call often; does nothing in safe mode.
 */
export async function sweepSkippedSheetRows(db: Db, sheets: SheetsPort | (() => Promise<SheetsPort>), now = new Date()): Promise<{ retried: number; appended: number }> {
  const result = { retried: 0, appended: 0 };
  if (getSafetyMode(db).mode !== "live") return result;
  const rows = db
    .select({ id: grades.id })
    .from(grades)
    .where(and(eq(grades.isCurrent, true), eq(grades.isTest, false), eq(grades.sheetStatus, "skipped_safe_mode")))
    .all();
  for (const r of rows) {
    result.retried += 1;
    const outcome = await appendGradeToSheet(db, r.id, sheets, now);
    if (outcome.status === "appended") result.appended += 1;
  }
  return result;
}
