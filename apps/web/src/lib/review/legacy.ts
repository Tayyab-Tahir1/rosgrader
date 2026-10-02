import { and, eq, isNull } from "drizzle-orm";
import type { Db } from "@/lib/db/db";
import { grades } from "@/lib/db/schema";
import { loadScores, scoreKey } from "@/lib/grades/repo";
import { commentHash, feedbackHashOf } from "./state";

/**
 * Migration 0016 marks grades that were published before the review gate existed as `approved` (they were, in effect),
 * but SQL cannot compute their final score or the hash of what the student sees. This fills both in from the current
 * score — what was published is what is current — when the database is opened, so those grades stay publishable instead
 * of showing "changed after approval". Idempotent; only current grades are settled. Returns how many were filled in.
 */
export function settleLegacyApprovals(db: Db): number {
  const pending = db
    .select()
    .from(grades)
    .where(and(eq(grades.reviewStatus, "approved"), isNull(grades.approvedFinal), eq(grades.isCurrent, true)))
    .all();
  if (pending.length === 0) return 0;
  const scores = loadScores(db, [...new Set(pending.map((g) => g.taskId))]);
  let settled = 0;
  for (const g of pending) {
    const score = scores.get(scoreKey(g.taskId, g.studentId));
    if (!score || score.final === null) continue;
    db.update(grades)
      .set({ approvedFinal: score.final, approvedCommentHash: commentHash(g.commentStudent), approvedFeedbackHash: feedbackHashOf(g.commentStudent, score) })
      .where(eq(grades.id, g.id))
      .run();
    settled += 1;
  }
  return settled;
}
