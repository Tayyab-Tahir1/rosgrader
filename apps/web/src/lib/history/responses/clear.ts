import { eq } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { assertAdmin } from "@/lib/auth/authorize";
import { type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { sheetGradings, sheetSyncs, tasks } from "@/lib/db/schema";
import { assertTaskWritable } from "@/lib/moodle/course-guard";

/**
 * Task → Settings → Past grading → "Clear imported gradings": removes every imported responses-sheet grading of the
 * task (sheet and upload alike), after the admin typed the task's title. One IMMEDIATE transaction, audited.
 */
export function clearSheetGradings(db: Db, actor: Actor, taskId: number, confirm: string, now: Date = new Date()): { removed: number } {
  return db.transaction(
    (tx) => {
      assertAdmin(tx, actor);
      assertTaskWritable(tx, taskId);
      const task = tx.select({ title: tasks.title }).from(tasks).where(eq(tasks.id, taskId)).get();
      if (!task) throw new DomainError("not_found", "Task not found");
      if (confirm.trim() !== task.title.trim()) throw new DomainError("confirmation_mismatch", "Type the task's title exactly to confirm. Nothing was removed.");
      const removed = tx.delete(sheetGradings).where(eq(sheetGradings.taskId, taskId)).run().changes;
      // the last sync's counts and unmatched list described rows that are gone
      tx.delete(sheetSyncs).where(eq(sheetSyncs.taskId, taskId)).run();
      audit(tx, { actorId: actor.id, action: "history.clear_responses", target: `task:${taskId}`, meta: { removed } }, now);
      return { removed };
    },
    { behavior: "immediate" },
  );
}
