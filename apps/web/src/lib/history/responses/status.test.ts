import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/db/db";
import { tasks } from "@/lib/db/schema";
import { tallinnTime } from "@/lib/notify/grade-by";
import { memoryDb, testEnv } from "@/test/helpers";
import { sheetSyncOf, syncAttention } from "./status";
import { syncTaskFromSheet } from "./sync";
import { syntheticResponsesSheet } from "./testing/fixture";
import { responsesWorld } from "./testing/world";

describe("sync status for the task page and the Import/Export badge", () => {
  let db: Db;
  let w: ReturnType<typeof responsesWorld>;
  const night = tallinnTime("2026-09-10", 3, 0);

  beforeEach(() => {
    testEnv();
    db = memoryDb();
    w = responsesWorld(db);
    db.update(tasks).set({ responsesSheetId: "1SyntheticResponsesSheetTask1abc" }).where(eq(tasks.id, w.t1.id)).run();
    db.update(tasks).set({ responsesSheetId: "1SyntheticResponsesSheetTask2abc" }).where(eq(tasks.id, w.t2.id)).run();
  });

  it("lists tasks with unmatched rows or a failed sync, with their counts", async () => {
    expect(sheetSyncOf(db, w.t1.id)).toBeNull();
    await syncTaskFromSheet(db, { readTabs: vi.fn(async () => syntheticResponsesSheet()) }, { actor: null, trigger: "nightly" }, w.t1.id, night);
    await syncTaskFromSheet(db, { readTabs: null }, { actor: null, trigger: "nightly" }, w.t2.id, night);
    expect(sheetSyncOf(db, w.t1.id)).toMatchObject({ ok: true });
    expect(syncAttention(db, w.courseId)).toEqual([
      { taskId: w.t1.id, taskTitle: "Task 1", ok: true, unmatched: 1 },
      { taskId: w.t2.id, taskTitle: "Task 2", ok: false, unmatched: 0 },
    ]);
    db.update(tasks).set({ removedAt: night }).where(eq(tasks.id, w.t2.id)).run();
    expect(syncAttention(db, w.courseId).map((r) => r.taskId)).toEqual([w.t1.id]);
  });
});
