import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "@/lib/db/db";
import { grades, tasks } from "@/lib/db/schema";
import { getSafetyMode } from "@/lib/safety/mode";

/**
 * S46: approved grades never sent to Moodle, per live task of the course — the Publish tab's badge and default task.
 * Database only (no Moodle read); the tab's preview is what decides what is actually sendable.
 */
export function publishPending(db: Pick<Db, "select">, courseId: number): Map<number, number> {
  const ids = db.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.courseId, courseId), isNull(tasks.removedAt))).all().map((t) => t.id);
  const out = new Map<number, number>();
  if (ids.length === 0) return out;
  const excludeTests = getSafetyMode(db).mode === "live";
  const rows = db
    .select({ taskId: grades.taskId, isTest: grades.isTest })
    .from(grades)
    .where(and(inArray(grades.taskId, ids), eq(grades.isCurrent, true), eq(grades.reviewStatus, "approved"), isNull(grades.publishedAt), isNull(grades.discardedAt)))
    .all();
  for (const r of rows) if (!(excludeTests && r.isTest)) out.set(r.taskId, (out.get(r.taskId) ?? 0) + 1);
  return out;
}
