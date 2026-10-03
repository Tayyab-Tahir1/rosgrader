import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/db/db";
import { auditLog, sheetGradings, sheetSyncs, tasks } from "@/lib/db/schema";
import { SheetsApiError } from "@/lib/google/sheets";
import { tallinnTime } from "@/lib/notify/grade-by";
import { memoryDb, testEnv } from "@/test/helpers";
import { syncDueTasks, syncTaskFromSheet } from "./sync";
import { SYNTHETIC_SUBMISSIONS, syntheticResponsesSheet } from "./testing/fixture";
import { responsesWorld } from "./testing/world";

const SHEET = "1SyntheticResponsesSheetTask1abc";

describe("syncing a task's linked responses sheet", () => {
  let db: Db;
  let w: ReturnType<typeof responsesWorld>;
  const night = tallinnTime("2026-09-10", 3, 0);

  beforeEach(() => {
    testEnv();
    db = memoryDb();
    w = responsesWorld(db);
    db.update(tasks).set({ responsesSheetId: SHEET }).where(eq(tasks.id, w.t1.id)).run();
  });

  const reader = (rows = SYNTHETIC_SUBMISSIONS) => vi.fn(async (sheetId: string) => {
    expect(sheetId).toBe(SHEET);
    return syntheticResponsesSheet(rows);
  });

  it("applies the matching rows, lists the unmatched ones, and is audited with its counts", async () => {
    const out = await syncTaskFromSheet(db, { readTabs: reader() }, { actor: w.admin, trigger: "manual" }, w.t1.id, night);
    expect(out).toMatchObject({ ok: true, applied: { created: 4, updated: 0, unchanged: 0 } });
    expect(db.select().from(sheetGradings).all()).toHaveLength(4);
    const status = db.select().from(sheetSyncs).where(eq(sheetSyncs.taskId, w.t1.id)).get();
    expect(status).toMatchObject({ ok: true, error: null, counts: expect.objectContaining({ unmatchedStudent: 1, created: 4 }) });
    expect(status?.unmatched).toEqual([{ row: 6, reason: "student", text: "student code “199999”" }]);
    const a = db.select().from(auditLog).where(eq(auditLog.action, "history.sync_responses")).get();
    expect(a).toMatchObject({ actorId: w.admin.id, target: `task:${w.t1.id}`, meta: expect.objectContaining({ trigger: "manual", created: 4 }) });
  });

  it("an unchanged second sync writes nothing; a changed row updates its entry", async () => {
    await syncTaskFromSheet(db, { readTabs: reader() }, { actor: null, trigger: "nightly" }, w.t1.id, night);
    const before = db.select().from(sheetGradings).all();
    const again = await syncTaskFromSheet(db, { readTabs: reader() }, { actor: null, trigger: "nightly" }, w.t1.id, new Date(night.getTime() + 86_400_000));
    expect(again).toMatchObject({ ok: true, applied: { created: 0, updated: 0, unchanged: 4 } });
    expect(db.select().from(sheetGradings).all()).toEqual(before);
    const changed = SYNTHETIC_SUBMISSIONS.map((s, i) => (i === 1 ? { ...s, commentStudent: "Updated in the sheet." } : s));
    expect(await syncTaskFromSheet(db, { readTabs: reader(changed) }, { actor: null, trigger: "nightly" }, w.t1.id, night)).toMatchObject({ applied: { updated: 1 } });
    expect(db.select().from(sheetGradings).where(eq(sheetGradings.studentId, w.s2.id)).get()?.commentStudent).toBe("Updated in the sheet.");
  });

  it("a failure is recorded on the task (and audited), keeps what was imported, and the next run retries", async () => {
    await syncTaskFromSheet(db, { readTabs: reader() }, { actor: null, trigger: "nightly" }, w.t1.id, night);
    const failing = vi.fn(async () => {
      throw new SheetsApiError(403, "The caller does not have permission");
    });
    const out = await syncTaskFromSheet(db, { readTabs: failing }, { actor: null, trigger: "nightly" }, w.t1.id, new Date(night.getTime() + 86_400_000));
    expect(out).toEqual({ ok: false, error: "The sheet is not shared with the service account (HTTP 403)." });
    expect(db.select().from(sheetSyncs).where(eq(sheetSyncs.taskId, w.t1.id)).get()).toMatchObject({ ok: false, lastSuccessAt: night, error: out.ok ? "" : out.error });
    expect(db.select().from(sheetGradings).all()).toHaveLength(4);
    expect(db.select().from(auditLog).where(eq(auditLog.action, "history.sync_failed")).all()).toHaveLength(1);
    expect(await syncTaskFromSheet(db, { readTabs: reader() }, { actor: null, trigger: "nightly" }, w.t1.id, night)).toMatchObject({ ok: true });
  });

  it("no service account is a failure that says so", async () => {
    const out = await syncTaskFromSheet(db, { readTabs: null }, { actor: null, trigger: "nightly" }, w.t1.id, night);
    expect(out).toEqual({ ok: false, error: "Connect Google to read past grading: no service account is configured." });
  });

  it("nightly: runs once per Tallinn night for every task with a linked sheet, one at a time, continuing past failures", async () => {
    db.update(tasks).set({ responsesSheetId: "1SyntheticResponsesSheetTask2abc" }).where(eq(tasks.id, w.t2.id)).run();
    const readTabs = vi.fn(async (sheetId: string) => {
      if (sheetId !== SHEET) throw new Error("fetch failed");
      return syntheticResponsesSheet();
    });
    expect(await syncDueTasks(db, { readTabs }, tallinnTime("2026-09-10", 14, 0))).toEqual([]); // daytime: nothing
    const first = await syncDueTasks(db, { readTabs }, tallinnTime("2026-09-10", 2, 30));
    expect(first.map((r) => [r.taskId, r.ok])).toEqual([
      [w.t1.id, true],
      [w.t2.id, false],
    ]);
    expect(await syncDueTasks(db, { readTabs }, tallinnTime("2026-09-10", 4, 0))).toEqual([]); // already ran tonight
    expect((await syncDueTasks(db, { readTabs }, tallinnTime("2026-09-11", 2, 30))).length).toBe(2);
  });

  it("a busy database is recorded on the task as a failure, not thrown", async () => {
    const busy = Object.assign(new Error("database is locked"), { name: "SqliteError" });
    vi.spyOn(db, "transaction").mockImplementationOnce(() => {
      throw busy;
    });
    const out = await syncTaskFromSheet(db, { readTabs: reader() }, { actor: w.admin, trigger: "manual" }, w.t1.id, night);
    expect(out).toEqual({ ok: false, error: "The database was busy — the next run retries." });
    expect(db.select().from(sheetSyncs).where(eq(sheetSyncs.taskId, w.t1.id)).get()).toMatchObject({ ok: false });
  });
});

