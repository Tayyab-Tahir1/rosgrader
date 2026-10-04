import type { Db } from "@/lib/db/db";
import { importedDoneKeys } from "@/lib/history/responses/imported-done";

type Reader = Pick<Db, "select">;

/** Students of `taskId` whose latest imported responses-sheet grading completes the task (S27's `importedDoneKeys`). */
export function importedDoneStudents(db: Reader, taskId: number): Set<number> {
  return new Set([...importedDoneKeys(db, [taskId])].map((k) => Number(k.split(":")[1])));
}
