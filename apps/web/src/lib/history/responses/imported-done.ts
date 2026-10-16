import { and, desc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/db/db";
import { allocations, externalGrades, gradingMarks, pendingGraders, sheetGradings, submissions, users } from "@/lib/db/schema";
import { UNKNOWN_GRADER } from "./visible";
import { WORKBOOK_GRADER } from "./workbook-grader";

export { WORKBOOK_GRADER };

/**
 * S27: an imported responses-sheet grading completes the student for that task — "graded (imported)" — unless the
 * current submission is newer than the grading (a resubmission: to do again). An app grade always wins; callers check
 * their own `grades` first. Imported gradings are never published, appended or exported as app grades.
 *
 * S39: a student marked Done in the imported grading workbook (Excel) counts the same way when no responses-sheet
 * grading exists — graded outside the app, e.g. Task 3.2 before the app was used. Its points come from Moodle's grade
 * history (`external_grades`, refreshed hourly) once Moodle has them; until then the grade is null. A Done mark is
 * graded whatever comes later, as distribution, the overview and the reminders have always read it (the mark has no
 * grading time to compare a resubmission with); a resubmission still notifies the holder.
 */

type Reader = Pick<Db, "select">;

export interface ImportedGrading {
  taskId: number;
  studentId: number;
  /** S39: the responses sheet, or a Done mark in the grading workbook (points from Moodle). */
  source: "sheet" | "excel";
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
  const out = sheetImports(db, taskIds);
  for (const [key, g] of workbookImports(db, taskIds, out)) out.set(key, g);
  return out;
}

function submissionTimes(db: Reader, taskIds: readonly number[]): Map<string, Date | null> {
  return new Map(
    db
      .select({ taskId: submissions.taskId, studentId: submissions.studentId, at: submissions.timemodified })
      .from(submissions)
      .where(inArray(submissions.taskId, [...taskIds]))
      .all()
      .map((s) => [importedKey(s.taskId, s.studentId), s.at]),
  );
}

/** S46: a Done mark of the grading workbook, attributed to whoever holds the student on the task (by id and name). */
export interface WorkbookDoneMark {
  taskId: number;
  studentId: number;
  /** Moodle's points for the task (external_grades), null until Moodle has them. */
  grade: number | null;
  gradedAt: Date;
  /** The holder's user id; null when nobody holds the student on the task. */
  graderId: number | null;
  /** The holder's name, or `WORKBOOK_GRADER`. */
  graderName: string;
}

/** S39: Done marks from the grading workbook that no responses-sheet grading (`sheet`) covers. Named by the holder. */
function workbookImports(db: Reader, taskIds: readonly number[], sheet: ReadonlyMap<string, ImportedGrading>): Map<string, ImportedGrading> {
  return new Map(
    workbookDoneMarks(db, taskIds, sheet).map((m): [string, ImportedGrading] => [
      importedKey(m.taskId, m.studentId),
      { taskId: m.taskId, studentId: m.studentId, source: "excel", grade: m.grade, gradedAt: m.gradedAt, graderName: m.graderName, resubmitted: false },
    ]),
  );
}

/** S39/S46: Done marks from the grading workbook for the (task, student) pairs `covered` does not have. */
export function workbookDoneMarks(db: Reader, taskIds: readonly number[], covered: { has(key: string): boolean }): WorkbookDoneMark[] {
  if (taskIds.length === 0) return [];
  const marks = db
    .select()
    .from(gradingMarks)
    .where(and(inArray(gradingMarks.taskId, [...taskIds]), eq(gradingMarks.done, true)))
    .all()
    .filter((m) => !covered.has(importedKey(m.taskId, m.studentId)));
  if (marks.length === 0) return [];
  const holders = new Map(
    db
      .select({ taskId: allocations.taskId, studentId: allocations.studentId, id: users.id, name: users.fullName })
      .from(allocations)
      .innerJoin(users, eq(users.id, allocations.graderId))
      .where(inArray(allocations.taskId, [...taskIds]))
      .all()
      .map((a) => [importedKey(a.taskId, a.studentId), a]),
  );
  const points = new Map(
    db
      .select({ taskId: externalGrades.taskId, studentId: externalGrades.studentId, grade: externalGrades.grade })
      .from(externalGrades)
      .where(and(inArray(externalGrades.taskId, [...taskIds]), eq(externalGrades.source, "moodle")))
      .all()
      .map((g) => [importedKey(g.taskId, g.studentId), g.grade]),
  );
  return marks.map((m) => {
    const key = importedKey(m.taskId, m.studentId);
    const holder = holders.get(key);
    return {
      taskId: m.taskId,
      studentId: m.studentId,
      grade: points.get(key) ?? null,
      gradedAt: m.updatedAt,
      graderId: holder?.id ?? null,
      graderName: holder?.name ?? WORKBOOK_GRADER,
    };
  });
}

function sheetImports(db: Reader, taskIds: readonly number[]): Map<string, ImportedGrading> {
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
  const modified = submissionTimes(db, taskIds);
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
      source: "sheet",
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
