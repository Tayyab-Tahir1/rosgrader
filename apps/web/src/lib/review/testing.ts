import { eq } from "drizzle-orm";
import type { Db } from "@/lib/db/db";
import { grades } from "@/lib/db/schema";
import { loadScores, scoreKey } from "@/lib/grades/repo";
import { commentHash } from "./state";

/**
 * Test helper: mark a saved grade approved the way the reviewer's Approve would leave it (final score and comment hash
 * at this moment), without going through the reviewer checks — for tests of what happens *after* an approval.
 */
export function markApproved(db: Db, gradeId: number, reviewerId: number | null = null, now: Date = new Date()): void {
  const g = db.select().from(grades).where(eq(grades.id, gradeId)).get();
  if (!g) throw new Error(`no grade ${gradeId}`);
  const final = loadScores(db, [g.taskId]).get(scoreKey(g.taskId, g.studentId))?.final ?? null;
  db.update(grades)
    .set({ reviewStatus: "approved", reviewedBy: reviewerId, reviewedAt: now, approvedFinal: final, approvedCommentHash: commentHash(g.commentStudent) })
    .where(eq(grades.id, gradeId))
    .run();
}
