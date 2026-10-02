import { and, eq } from "drizzle-orm";
import type { Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { grades } from "@/lib/db/schema";
import { loadScores, scoreKey } from "@/lib/grades/repo";
import type { SaveGradeInput } from "@/lib/grades/save";
import { approveAll, approveGrade, editAndApprove, type Expected, previewApproveAll } from "./review";
import { commentHash, feedbackHashOf } from "./state";

/**
 * Test helper: mark a saved grade approved the way the reviewer's Approve would leave it (final score and comment hash
 * at this moment), without going through the reviewer checks — for tests of what happens *after* an approval.
 */
export function markApproved(db: Db, gradeId: number, reviewerId: number | null = null, now: Date = new Date()): void {
  const g = db.select().from(grades).where(eq(grades.id, gradeId)).get();
  if (!g) throw new Error(`no grade ${gradeId}`);
  const score = loadScores(db, [g.taskId]).get(scoreKey(g.taskId, g.studentId)) ?? null;
  db.update(grades)
    .set({ reviewStatus: "approved", reviewedBy: reviewerId, reviewedAt: now, approvedFinal: score?.final ?? null, approvedCommentHash: commentHash(g.commentStudent), approvedFeedbackHash: feedbackHashOf(g.commentStudent, score) })
    .where(eq(grades.id, gradeId))
    .run();
}

/** What a reviewer who opened the grade right now would have seen. */
export function expectedNow(db: Db, gradeId: number): Expected {
  const g = db.select().from(grades).where(eq(grades.id, gradeId)).get();
  if (!g) throw new Error(`no grade ${gradeId}`);
  const score = loadScores(db, [g.taskId]).get(scoreKey(g.taskId, g.studentId));
  if (!score || score.final === null) throw new Error("grade has no score");
  return { final: score.final, feedbackHash: feedbackHashOf(g.commentStudent, score) };
}

/** `approveGrade` for a reviewer who looked at the grade a moment ago. */
export const approveNow = (db: Db, actor: Actor, gradeId: number, now?: Date) => approveGrade(db, actor, gradeId, expectedNow(db, gradeId), now);

/** `approveAll` for a reviewer whose dialog listed exactly what is approvable right now. */
export const approveAllNow = (db: Db, actor: Actor, taskId: number, now?: Date) =>
  approveAll(
    db,
    actor,
    taskId,
    previewApproveAll(db, actor, taskId).approvable.map((r) => ({ gradeId: r.gradeId, final: r.final!, feedbackHash: r.feedbackHash })),
    now,
  );

/** `editAndApprove` for a reviewer who opened the current version. */
export function editNow(db: Db, actor: Actor, input: SaveGradeInput, now?: Date) {
  const current = db.select({ id: grades.id }).from(grades).where(and(eq(grades.taskId, input.taskId), eq(grades.studentId, input.studentId), eq(grades.isCurrent, true))).get();
  return editAndApprove(db, actor, { ...input, openedGradeId: current?.id ?? 0, expected: current ? expectedNow(db, current.id) : { final: 0, feedbackHash: "" } }, now);
}
