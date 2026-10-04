import { and, eq, isNotNull, isNull } from "drizzle-orm";
import type { Db } from "@/lib/db/db";
import { type SheetSync, sheetSyncs, tasks } from "@/lib/db/schema";

type Reader = Pick<Db, "select">;

/** One task's last sync (null when it never ran). */
export function sheetSyncOf(db: Reader, taskId: number): SheetSync | null {
  return db.select().from(sheetSyncs).where(eq(sheetSyncs.taskId, taskId)).get() ?? null;
}

export interface UnmatchedByTask {
  taskId: number;
  taskTitle: string;
  unmatched: number;
  ok: boolean;
}

/** Tasks of a course whose linked sheet's last sync left rows unmatched or failed — for the Import/Export badge. */
export function syncAttention(db: Reader, courseId: number): UnmatchedByTask[] {
  return db
    .select({ taskId: tasks.id, taskTitle: tasks.title, ok: sheetSyncs.ok, unmatched: sheetSyncs.unmatched })
    .from(sheetSyncs)
    .innerJoin(tasks, eq(tasks.id, sheetSyncs.taskId))
    .where(and(eq(tasks.courseId, courseId), isNull(tasks.removedAt), isNotNull(tasks.responsesSheetId)))
    .orderBy(tasks.sortOrder, tasks.id)
    .all()
    // "code_no_email" rows were attributed (listed for a check): only rows that need action count
    .map((r) => ({ taskId: r.taskId, taskTitle: r.taskTitle, ok: r.ok, unmatched: (r.unmatched ?? []).filter((u) => u.reason !== "code_no_email").length }))
    .filter((r) => !r.ok || r.unmatched > 0);
}
