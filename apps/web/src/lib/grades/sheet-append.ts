import { and, eq, inArray, lt, or } from "drizzle-orm";
import { audit } from "@/lib/audit";
import type { Db } from "@/lib/db/db";
import { grades, rubricVersions, students, tasks, users } from "@/lib/db/schema";
import { buildResponseRow, type ColumnMap } from "@/lib/google/response-row";
import { appendRow, readHeader, RESPONSES_TAB, type SheetsClient } from "@/lib/google/sheets";
import { own, type Rubric, rubricSchema, unitsOf } from "@/lib/rubrics/model";

/** What the append needs from Google Sheets (the real client, or a fake in tests). */
export interface SheetsPort {
  header(sheetId: string): Promise<string[]>;
  append(sheetId: string, row: string[]): Promise<{ sheetRow: number }>;
}

export function sheetsPort(client: SheetsClient): SheetsPort {
  return {
    header: (id) => readHeader(client, id),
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

export type AppendOutcome = { status: "appended"; sheetRow: number } | { status: "failed"; error: string } | { status: "skipped"; reason: string };

/** A claim older than this is taken to be from a request that died mid-append; it may be retried. */
export const SENDING_STALE_MS = 5 * 60 * 1000;

/** A current grade whose row is not in the sheet and nobody is sending it now (the Retry button's condition). */
export function sheetRetryable(g: Pick<typeof grades.$inferSelect, "isCurrent" | "sheetStatus" | "updatedAt">, now = new Date()): boolean {
  if (!g.isCurrent) return false;
  if (g.sheetStatus === "failed") return true;
  return (g.sheetStatus === "pending" || g.sheetStatus === "sending") && now.getTime() - g.updatedAt.getTime() > SENDING_STALE_MS;
}

/**
 * Append one saved grade to the task's Google responses sheet (legacy output, per-task toggle): the row matches
 * the header exactly (S2 `buildResponseRow`). Idempotent per grade row — the grade is claimed ("sending") before
 * the network call, so two requests never both append it; an appended grade is never appended again, a failed
 * one can be retried. Only the current grade goes out: a resubmitted grade is a new grade row, i.e. a
 * correction row. `sheets` may be a connector, so a failure to connect is recorded like any other.
 */
export async function appendGradeToSheet(db: Db, gradeId: number, sheets: SheetsPort | (() => Promise<SheetsPort>), now = new Date()): Promise<AppendOutcome> {
  const g = db.select().from(grades).where(eq(grades.id, gradeId)).get();
  if (!g) return { status: "skipped", reason: "grade not found" };
  if (g.sheetStatus === "appended" && g.sheetRow) return { status: "appended", sheetRow: g.sheetRow };
  if (g.sheetStatus === "none") return { status: "skipped", reason: "sheet output is off for this task" };
  if (!g.isCurrent) return { status: "skipped", reason: "a newer grade replaced this one" };
  const task = db.select().from(tasks).where(eq(tasks.id, g.taskId)).get();
  if (!task?.responsesSheetId || !g.rubricVersionId) return { status: "skipped", reason: "no responses sheet linked" };
  const claimed = db
    .update(grades)
    .set({ sheetStatus: "sending", updatedAt: now })
    .where(
      and(
        eq(grades.id, g.id),
        eq(grades.isCurrent, true),
        or(inArray(grades.sheetStatus, ["pending", "failed"]), and(eq(grades.sheetStatus, "sending"), lt(grades.updatedAt, new Date(now.getTime() - SENDING_STALE_MS)))),
      ),
    )
    .returning({ id: grades.id })
    .get();
  if (!claimed) return { status: "skipped", reason: "the row is already being sent" };
  const fail = (error: string): AppendOutcome => {
    db.update(grades)
      .set({ sheetStatus: "failed", sheetError: error.slice(0, 500), sheetAttempts: g.sheetAttempts + 1, updatedAt: now })
      .where(eq(grades.id, g.id))
      .run();
    audit(db, { actorId: null, action: "grade.sheet_failed", target: `task:${g.taskId}/student:${g.studentId}`, meta: { gradeId: g.id, error: error.slice(0, 200) } }, now);
    return { status: "failed", error };
  };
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
    const { sheetRow } = await port.append(task.responsesSheetId, built.row);
    db.update(grades).set({ sheetStatus: "appended", sheetRow, sheetError: null, sheetAttempts: g.sheetAttempts + 1, updatedAt: now }).where(eq(grades.id, g.id)).run();
    audit(db, { actorId: null, action: "grade.sheet_appended", target: `task:${g.taskId}/student:${g.studentId}`, meta: { gradeId: g.id, sheetRow } }, now);
    return { status: "appended", sheetRow };
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Could not write to the responses sheet");
  }
}
