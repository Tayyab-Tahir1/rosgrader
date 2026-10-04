import { desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/db/db";
import { pendingGraders, sheetGradings, submissions, users } from "@/lib/db/schema";
import { UNKNOWN_GRADER } from "./visible";

/**
 * S27: an imported responses-sheet grading completes the student for that task — "graded (imported)" — unless the
 * current submission is newer than the grading (a resubmission: to do again). An app grade always wins; callers check
 * their own `grades` first. Imported gradings are never published, appended or exported as app grades.
 */

type Reader = Pick<Db, "select">;

export interface ImportedGrading {
  taskId: number;
  studentId: number;
  grade: number | null;
  gradedAt: Date;
  /** The user's or workbook name's; never the sheet's email (graders see this). */
  graderName: string;
  /** The current submission was modified after the grading: the student is to do again. */
  resubmitted: boolean;
}

export const importedKey = (taskId: number, studentId: number) => `${taskId}:${studentId}`;

/** The latest imported grading per (task, student) of `taskIds`, keyed by `importedKey`. */
export function importedGradings(db: Reader, taskIds: readonly number[]): Map<string, ImportedGrading> {
  const out = new Map<string, ImportedGrading>();
  if (taskIds.length === 0) return out;
  const rows = db
    .select({ s: sheetGradings, userName: users.fullName, pendingName: pendingGraders.excelName })
    .from(sheetGradings)
    .leftJoin(users, eq(users.id, sheetGradings.graderUserId))
    .leftJoin(pendingGraders, eq(pendingGraders.id, sheetGradings.pendingGraderId))
    .where(inArray(sheetGradings.taskId, [...taskIds]))
    .orderBy(desc(sheetGradings.gradedAt), desc(sheetGradings.id))
    .all();
  if (rows.length === 0) return out;
  const modified = new Map(
    db
      .select({ taskId: submissions.taskId, studentId: submissions.studentId, at: submissions.timemodified })
      .from(submissions)
      .where(inArray(submissions.taskId, [...taskIds]))
      .all()
      .map((s) => [importedKey(s.taskId, s.studentId), s.at]),
  );
  for (const { s, userName, pendingName } of rows) {
    const key = importedKey(s.taskId, s.studentId);
    if (out.has(key)) continue;
    const at = modified.get(key);
    // a sheet's timestamp is typed data: one dated after its import counts from the import, so a future date can
    // never hide a later resubmission
    const gradedAt = s.gradedAt.getTime() > s.importedAt.getTime() ? s.importedAt : s.gradedAt;
    out.set(key, {
      taskId: s.taskId,
      studentId: s.studentId,
      grade: s.grade,
      gradedAt,
      graderName: userName ?? pendingName ?? UNKNOWN_GRADER,
      resubmitted: !!at && at.getTime() > gradedAt.getTime(),
    });
  }
  return out;
}

/** Keys of the (task, student) pairs an imported grading completes (not resubmitted since). */
export function importedDoneKeys(db: Reader, taskIds: readonly number[]): Set<string> {
  return new Set([...importedGradings(db, taskIds)].flatMap(([k, g]) => (g.resubmitted ? [] : [k])));
}
