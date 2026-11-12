import { eq } from "drizzle-orm";
import type { Db } from "@/lib/db/db";
import { courseStudents, grades, gradingMarks, type Submission, submissions, tasks } from "@/lib/db/schema";
import { importedDoneKeys, importedKey } from "@/lib/history/responses/imported-done";

export type Eligibility =
  | { state: "eligible" }
  | { state: "waiting_extension"; until: Date }
  | { state: "not_submitted" }
  | { state: "draft" }
  | { state: "already_graded" }
  /** The assignment no longer exists in Moodle; the row is kept for history only. */
  | { state: "task_removed" };

export type EligibilityInput = Pick<Submission, "status" | "extensionUntil"> & Partial<Pick<Submission, "files" | "hasText">> & {
  /** A current grade exists (or the Excel import marked the student done, or a responses sheet graded this version). */
  graded: boolean;
  /** The parent task was removed from Moodle. */
  stale?: boolean;
};

/**
 * S52: is there handed-in work? Moodle's `submitted` with something in it. A `reopened` attempt waits for the student
 * to submit again (Moodle turns it into `submitted` when they do) — reopening is a common way to give extra time — and
 * a `submitted` record with no files and no online text holds nothing to grade. Rows synced before S52 don't know
 * about online text (`hasText` null) and count as long as they are `submitted`.
 */
export function hasSubmittedWork(s: Pick<Submission, "status"> & Partial<Pick<Submission, "files" | "hasText">>): boolean {
  if (s.status !== "submitted") return false;
  const empty = Array.isArray(s.files) && s.files.length === 0 && s.hasText === false;
  return !empty;
}

/**
 * Should this student be handed out by "Distribute"? Only Moodle-submitted work (`hasSubmittedWork`) that is not
 * graded yet and is not covered by an extension that has not expired. Late submissions are eligible (and flagged
 * elsewhere). `null` = the student has no submission at all.
 */
export function eligibleForDistribution(submission: EligibilityInput | null, now: Date): Eligibility {
  if (!submission || submission.status === "new") return { state: "not_submitted" };
  if (submission.stale) return { state: "task_removed" };
  if (submission.status === "draft") return { state: "draft" };
  if (submission.graded) return { state: "already_graded" };
  if (!hasSubmittedWork(submission)) return { state: "not_submitted" };
  if (submission.extensionUntil && submission.extensionUntil.getTime() > now.getTime()) {
    return { state: "waiting_extension", until: submission.extensionUntil };
  }
  return { state: "eligible" };
}

/** Eligibility of every student enrolled in the task's course (no submission → `not_submitted`). */
export function loadEligibility(db: Db, taskId: number, now: Date): { studentId: number; result: Eligibility }[] {
  const task = db.select({ courseId: tasks.courseId }).from(tasks).where(eq(tasks.id, taskId)).get();
  if (!task || task.courseId === null) return [];
  const roster = db.select({ id: courseStudents.studentId }).from(courseStudents).where(eq(courseStudents.courseId, task.courseId)).all();
  const subs = new Map(db.select().from(submissions).where(eq(submissions.taskId, taskId)).all().map((s) => [s.studentId, s]));
  const graded = new Set<number>();
  for (const g of db.select().from(grades).where(eq(grades.taskId, taskId)).all()) if (g.isCurrent) graded.add(g.studentId);
  for (const m of db.select().from(gradingMarks).where(eq(gradingMarks.taskId, taskId)).all()) if (m.done) graded.add(m.studentId);
  // S27: graded on the responses sheet (and not resubmitted since): never handed out as new
  const imported = importedDoneKeys(db, [taskId]);
  for (const { id } of roster) if (imported.has(importedKey(taskId, id))) graded.add(id);
  return roster.map(({ id }) => {
    const s = subs.get(id);
    const input = s ? { status: s.status, extensionUntil: s.extensionUntil, files: s.files, hasText: s.hasText, graded: graded.has(id), stale: s.stale } : null;
    return { studentId: id, result: eligibleForDistribution(input, now) };
  });
}
