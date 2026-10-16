import { and, eq, inArray, isNull } from "drizzle-orm";
import { assertStudentAccess } from "@/lib/allocation/access";
import { type Actor, AccessDeniedError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { grades, sheetGradings, users } from "@/lib/db/schema";
import { loadScores, type ScoreRecord, scoreKey } from "@/lib/grades/repo";
import { getSafetyMode } from "@/lib/safety/mode";

/**
 * /queue/history's expandable rows (S27b, S46): what the student was told. For a sheet row the comment to the student
 * and the answers; for an app grade the comment to the student, the adjustments and an override with their reasons
 * (all of it reaches the student). A grader can read their own rows even for a student no longer allocated to them
 * (the review page would refuse them); admins any row. The comment to the teachers is never selected here.
 */

type Reader = Pick<Db, "select">;

export type PastGradingDetail =
  | { kind: "sheet"; commentStudent: string | null; answers: Record<string, string> }
  | {
      kind: "app";
      commentStudent: string | null;
      adjustments: { points: number; reason: string; kind: "manual" | "late_penalty" }[];
      override: { value: number; reason: string } | null;
    };

const KEY = /^(app|sheet):(\d{1,12})$/;

/** The row ids of one kind in `keys`; anything else (workbook rows, malformed keys) is ignored. */
function ids(keys: readonly string[], kind: "app" | "sheet"): number[] {
  const out = new Set<number>();
  for (const k of keys) {
    const m = KEY.exec(k);
    if (m && m[1] === kind) out.add(Number(m[2]));
  }
  return [...out];
}

/** The details of the requested rows (by `PastGradingRow.key`) that `actor` may read; rows they may not are absent. */
export function pastGradingDetails(db: Reader, actor: Actor, keys: readonly string[]): Map<string, PastGradingDetail> {
  const out = new Map<string, PastGradingDetail>();
  if (keys.length === 0) return out;
  const user = db.select({ role: users.role, active: users.active }).from(users).where(eq(users.id, actor.id)).get();
  if (!user?.active) return out;
  const admin = user.role === "admin";

  const sheetIds = ids(keys, "sheet");
  if (sheetIds.length) {
    for (const r of db
      .select({ id: sheetGradings.id, commentStudent: sheetGradings.commentStudent, answers: sheetGradings.answers })
      .from(sheetGradings)
      .where(and(inArray(sheetGradings.id, sheetIds), admin ? undefined : eq(sheetGradings.graderUserId, actor.id)))
      .all()) {
      out.set(`sheet:${r.id}`, { kind: "sheet", commentStudent: r.commentStudent, answers: r.answers });
    }
  }

  const gradeIds = ids(keys, "app");
  if (gradeIds.length) {
    const live = getSafetyMode(db).mode === "live";
    const rows = db
      .select({ id: grades.id, taskId: grades.taskId, studentId: grades.studentId, commentStudent: grades.commentStudent, isTest: grades.isTest })
      .from(grades)
      .where(and(inArray(grades.id, gradeIds), eq(grades.isCurrent, true), isNull(grades.discardedAt), admin ? undefined : eq(grades.graderId, actor.id)))
      .all()
      .filter((g) => !(live && g.isTest));
    const scores = rows.length ? loadScores(db, [...new Set(rows.map((g) => g.taskId))]) : new Map<string, ScoreRecord>();
    for (const g of rows) {
      const score = scores.get(scoreKey(g.taskId, g.studentId));
      out.set(`app:${g.id}`, {
        kind: "app",
        commentStudent: g.commentStudent,
        adjustments: (score?.adjustments ?? []).map((a) => ({ points: a.points, reason: a.reason, kind: a.kind })),
        override: score?.override ? { value: score.override.value, reason: score.override.reason } : null,
      });
    }
  }
  return out;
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
