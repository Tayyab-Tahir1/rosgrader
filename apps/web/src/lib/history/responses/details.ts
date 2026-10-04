import { and, eq, inArray } from "drizzle-orm";
import { assertStudentAccess } from "@/lib/allocation/access";
import { type Actor, AccessDeniedError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { sheetGradings, users } from "@/lib/db/schema";

/**
 * /queue/history's expandable rows (S27b): the comment to the student and the answers of past gradings, so a grader
 * can read their own feedback even for a student no longer allocated to them (the review page would refuse them).
 * Graders get their own rows only, admins any row; the comment to the teachers is never selected here.
 */

type Reader = Pick<Db, "select">;

export interface PastGradingDetail {
  commentStudent: string | null;
  answers: Record<string, string>;
}

/** The details of the requested rows that `actor` may read; rows they may not are simply absent. */
export function pastGradingDetails(db: Reader, actor: Actor, ids: readonly number[]): Map<number, PastGradingDetail> {
  if (ids.length === 0) return new Map();
  const user = db.select({ role: users.role, active: users.active }).from(users).where(eq(users.id, actor.id)).get();
  if (!user?.active) return new Map();
  const own = user.role === "admin" ? undefined : eq(sheetGradings.graderUserId, actor.id);
  const rows = db
    .select({ id: sheetGradings.id, commentStudent: sheetGradings.commentStudent, answers: sheetGradings.answers })
    .from(sheetGradings)
    .where(and(inArray(sheetGradings.id, [...ids]), own))
    .all();
  return new Map(rows.map((r) => [r.id, { commentStudent: r.commentStudent, answers: r.answers }]));
}

/** "task:student" keys of the pairs the review page would open for `actor` — the same check it makes. */
export function reviewableKeys(db: Reader, actor: Actor, pairs: readonly { taskId: number; studentId: number }[]): Set<string> {
  const keys = new Set<string>();
  for (const { taskId, studentId } of pairs) {
    const key = `${taskId}:${studentId}`;
    if (keys.has(key)) continue;
    try {
      assertStudentAccess(db, actor, taskId, studentId);
      keys.add(key);
    } catch (error) {
      if (!(error instanceof AccessDeniedError)) throw error;
    }
  }
  return keys;
}
