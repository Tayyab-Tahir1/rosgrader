import { and, eq, inArray, isNull } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { CheckerError } from "@/lib/checker-client/client";
import type { Db } from "@/lib/db/db";
import { courses, tasks } from "@/lib/db/schema";

/**
 * The checker's spec list, reused for `cacheMs` when asked to (review pages: a task without any spec would otherwise
 * ask the checker on every open). With `cacheMs`, a failure is remembered too: the checker is left alone for
 * `DOWN_MS`. A clock that steps back never extends either window.
 */
let lastList: { at: number; ids: Set<string> } | null = null;
/** A checker that was down is not asked again for this long (when caching): pages don't wait on it every time. */
const DOWN_MS = 30_000;
let downSince: number | null = null;

async function specList(checker: SpecLister, cacheMs: number | undefined, now: Date): Promise<Set<string>> {
  const t = now.getTime();
  const within = (since: number, ms: number) => t - since >= 0 && t - since < ms;
  if (cacheMs && lastList && within(lastList.at, cacheMs)) return lastList.ids;
  if (cacheMs && downSince !== null && within(downSince, DOWN_MS)) throw new CheckerError("The checker was not reachable a moment ago");
  try {
    const ids = new Set(await checker.tasks());
    if (cacheMs) [lastList, downSince] = [{ at: t, ids }, null];
    return ids;
  } catch (error) {
    if (cacheMs && error instanceof CheckerError) downSince = t;
    throw error;
  }
}

/** Test seam: forget the cached spec list and a remembered outage. */
export function resetSpecListCache(): void {
  lastList = null;
  downSince = null;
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
    .innerJoin(courses, eq(courses.id, tasks.courseId))
    // archived courses are read-only: their tasks keep what they had
    .where(and(isNull(tasks.specId), isNull(tasks.removedAt), eq(courses.status, "active"), opts.taskIds ? inArray(tasks.id, opts.taskIds) : undefined))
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
