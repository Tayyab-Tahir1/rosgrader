import { desc, eq } from "drizzle-orm";
import type { Db } from "@/lib/db/db";
import { sheetGradings, submissions } from "@/lib/db/schema";

type Reader = Pick<Db, "select">;

/**
 * Students of `taskId` whose latest imported responses-sheet grading completes the task ("graded (imported)"): the
 * S27 rule — unless the current submission was modified after that grading (a resubmission: to do again). A grading
 * dated after its import counts from the import, so a typed future date never hides a later resubmission. App grades
 * win; the caller checks those first.
 *
 * Same contract as S27's `importedDoneKeys` (lib/history/responses/imported-done.ts, PR #35) for one task; at merge this
 * can delegate to it: `new Set([...importedDoneKeys(db, [taskId])].map((k) => Number(k.split(":")[1])))`.
 */
export function importedDoneStudents(db: Reader, taskId: number): Set<number> {
  const latest = new Map<number, Date>();
  for (const g of db
    .select({ studentId: sheetGradings.studentId, gradedAt: sheetGradings.gradedAt, importedAt: sheetGradings.importedAt })
    .from(sheetGradings)
    .where(eq(sheetGradings.taskId, taskId))
    .orderBy(desc(sheetGradings.gradedAt), desc(sheetGradings.id))
    .all()) {
    if (!latest.has(g.studentId)) latest.set(g.studentId, g.gradedAt.getTime() > g.importedAt.getTime() ? g.importedAt : g.gradedAt);
  }
  if (latest.size === 0) return new Set();
  const modified = new Map(
    db
      .select({ studentId: submissions.studentId, at: submissions.timemodified })
      .from(submissions)
      .where(eq(submissions.taskId, taskId))
      .all()
      .map((s) => [s.studentId, s.at]),
  );
  return new Set([...latest].filter(([studentId, gradedAt]) => !((modified.get(studentId)?.getTime() ?? 0) > gradedAt.getTime())).map(([studentId]) => studentId));
}
