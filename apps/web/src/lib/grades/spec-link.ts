import { and, eq, inArray, isNull } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { CheckerError } from "@/lib/checker-client/client";
import type { Db } from "@/lib/db/db";
import { tasks } from "@/lib/db/schema";

/**
 * The checker's spec list, reused for `cacheMs` when asked to (review pages: a task without any spec would otherwise
 * ask the checker on every open). Failures are not cached.
 */
let lastList: { at: number; ids: Set<string> } | null = null;
async function specList(checker: SpecLister, cacheMs: number | undefined, now: Date): Promise<Set<string>> {
  if (cacheMs && lastList && now.getTime() - lastList.at < cacheMs) return lastList.ids;
  const ids = new Set(await checker.tasks());
  if (cacheMs) lastList = { at: now.getTime(), ids };
  return ids;
}

/** The part of the checker client this needs (tests pass a stub). */
export interface SpecLister {
  tasks(): Promise<string[]>;
}

/**
 * S18: a task whose spec id is still empty gets the checker spec named like its slug (`task-2` ↔ tasks/task-2.yaml),
 * so nobody has to link them by hand. Only empty ids are filled (an admin's choice is never replaced); each change is
 * audited as `task.spec_autolink`. Without empty ids the checker is not asked at all; a checker that is down is
 * skipped quietly (the review still shows the files).
 */
export async function linkSpecsBySlug(
  db: Db,
  checker: SpecLister,
  opts: { taskIds?: number[]; cacheMs?: number } = {},
  now: Date = new Date(),
): Promise<{ taskId: number; specId: string }[]> {
  const open = db
    .select({ id: tasks.id, slug: tasks.slug })
    .from(tasks)
    .where(and(isNull(tasks.specId), isNull(tasks.removedAt), opts.taskIds ? inArray(tasks.id, opts.taskIds) : undefined))
    .all();
  if (open.length === 0) return [];
  let available: Set<string>;
  try {
    available = await specList(checker, opts.cacheMs, now);
  } catch (error) {
    if (error instanceof CheckerError) return [];
    throw error;
  }
  const candidates = open.filter((t) => available.has(t.slug)).map((t) => ({ taskId: t.id, specId: t.slug }));
  return db.transaction((tx) =>
    // re-checked per row: another request may have linked it (or an admin set it) meanwhile
    candidates.filter((l) => {
      const changed = tx.update(tasks).set({ specId: l.specId }).where(and(eq(tasks.id, l.taskId), isNull(tasks.specId))).run().changes > 0;
      if (changed) audit(tx, { actorId: null, action: "task.spec_autolink", target: `task:${l.taskId}`, meta: { specId: l.specId } }, now);
      return changed;
    }),
  );
}
