import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/db/db";
import { auditLog, sheetGradings, sheetSyncs, tasks } from "@/lib/db/schema";
import { SheetsApiError } from "@/lib/google/sheets";
import { tallinnTime } from "@/lib/notify/grade-by";
import { memoryDb, testEnv } from "@/test/helpers";
import { parseResponsesSheet } from "./parse";
import { applyResponses, planResponses, responsesFingerprint } from "./plan";
import { syncDueTasks, syncTaskFromSheet } from "./sync";
import { SYNTHETIC_SUBMISSIONS, syntheticResponsesSheet } from "./testing/fixture";
import { responsesWorld } from "./testing/world";

const SHEET = "1SyntheticResponsesSheetTask1abc";

describe("syncing a task's linked responses sheet", () => {
  let db: Db;
  let w: ReturnType<typeof responsesWorld>;
  const night = tallinnTime("2026-09-10", 3, 0);

  afterEach(() => {
    vi.restoreAllMocks();
  });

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
    expect(status?.unmatched).toEqual([
      { key: expect.any(String), row: 3, reason: "code_no_email", text: "matched Grader Bravo by grader code (no email)" },
      { key: expect.any(String), row: 6, reason: "student", text: "student code “199999”" },
    ]);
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

  it("lists code-only grader matches to confirm, never attributing them", async () => {
    const rows = SYNTHETIC_SUBMISSIONS.map((r, i) => (i === 1 ? { ...r, email: "someone.else@example.test" } : r));
    const out = await syncTaskFromSheet(db, { readTabs: reader(rows) }, { actor: null, trigger: "nightly" }, w.t1.id, night);
    expect(out).toMatchObject({ ok: true });
    const status = db.select().from(sheetSyncs).where(eq(sheetSyncs.taskId, w.t1.id)).get();
    expect(status?.unmatched).toContainEqual({ key: expect.any(String), row: 3, reason: "code_only", text: "someone.else@example.test — grader code of Grader Bravo (matched by code only — confirm)" });
    expect(db.select().from(sheetGradings).where(eq(sheetGradings.studentId, w.s2.id)).get()).toMatchObject({ graderUserId: null, graderLabel: "someone.else@example.test" });
  });

  it("unmatched rows are keyed by submission, not by row number (the two tabs' row numbers collide)", async () => {
    const tabs = syntheticResponsesSheet([SYNTHETIC_SUBMISSIONS[0], SYNTHETIC_SUBMISSIONS[4]]);
    const like = (at: string, code: string) => tabs.responses[1].map((c, i) => (i === 0 ? at : i === 3 ? code : c));
    // responses rows 2–4 all match; the 199999 grading exists only in Numeric, where it is row 4 (after the Weights row)
    const responses = [tabs.responses[0], tabs.responses[1], like("20/03/2026 10:00:00", "100002"), like("21/03/2026 10:00:00", "100003")];
    const readTabs = vi.fn(async () => ({ responses, numeric: tabs.numeric }));
    await syncTaskFromSheet(db, { readTabs }, { actor: null, trigger: "nightly" }, w.t1.id, night);
    const unmatched = db.select().from(sheetSyncs).where(eq(sheetSyncs.taskId, w.t1.id)).get()?.unmatched ?? [];
    expect(unmatched.map((u) => [u.row, u.text])).toEqual([[4, "student code “199999”"]]);
  });

  it("removes rows this sheet no longer has — only its own; an empty sheet changes nothing", async () => {
    await syncTaskFromSheet(db, { readTabs: reader() }, { actor: null, trigger: "nightly" }, w.t1.id, night);
    const upload = { kind: "upload" as const, ref: "upload" };
    const extra = parseResponsesSheet(syntheticResponsesSheet([{ ...SYNTHETIC_SUBMISSIONS[0], at: "01/03/2026 08:00:00" }]));
    applyResponses(db, w.admin, w.t1.id, extra, upload, { fingerprint: responsesFingerprint(planResponses(db, w.admin, w.t1.id, extra, upload)) });
    expect(db.select().from(sheetGradings).all()).toHaveLength(5);

    const fewer = SYNTHETIC_SUBMISSIONS.filter((_, i) => i !== 2);
    expect(await syncTaskFromSheet(db, { readTabs: reader(fewer) }, { actor: null, trigger: "nightly" }, w.t1.id, night)).toMatchObject({ ok: true, applied: { removed: 1 } });
    expect(db.select().from(sheetGradings).all()).toHaveLength(4); // the upload's row stays

    const empty = await syncTaskFromSheet(db, { readTabs: reader([]) }, { actor: null, trigger: "nightly" }, w.t1.id, night);
    expect(empty).toEqual({ ok: false, error: "The sheet has no responses — nothing was changed." });
    expect(db.select().from(sheetGradings).all()).toHaveLength(4);
  });

  it("the failure text names the real error class", async () => {
    const run = (error: unknown) =>
      syncTaskFromSheet(db, { readTabs: vi.fn(async () => { throw error; }) }, { actor: null, trigger: "nightly" }, w.t1.id, night);
    expect(await run(new TypeError("fetch failed"))).toEqual({ ok: false, error: "Google Sheets could not be reached." });
    expect(await run(Object.assign(new Error("timeout"), { name: "TimeoutError" }))).toEqual({ ok: false, error: "Google Sheets could not be reached." });
    expect(await run(new SheetsApiError(502, "Unexpected Sheets payload"))).toEqual({ ok: false, error: "Google Sheets refused the request (HTTP 502)." });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await run(new RangeError("boom"))).toEqual({ ok: false, error: "The responses sheet could not be read (unexpected error) — see the server log." });
    expect(spy).toHaveBeenCalled();
  });

  it("refuses to remove most of a sheet's rows unattended (a reformatted or filtered sheet); an admin can allow it", async () => {
    const many = Array.from({ length: 6 }, (_, i) => ({ ...SYNTHETIC_SUBMISSIONS[0], at: `0${i + 1}/03/2026 10:00:00` }));
    await syncTaskFromSheet(db, { readTabs: reader(many) }, { actor: null, trigger: "nightly" }, w.t1.id, night);
    expect(db.select().from(sheetGradings).all()).toHaveLength(6);
    const two = many.slice(0, 2);
    const refused = await syncTaskFromSheet(db, { readTabs: reader(two) }, { actor: null, trigger: "nightly" }, w.t1.id, night);
    expect(refused).toEqual({ ok: false, error: expect.stringContaining("would remove 4 of 6 imported gradings") });
    expect(db.select().from(sheetGradings).all()).toHaveLength(6);
    const allowed = await syncTaskFromSheet(db, { readTabs: reader(two) }, { actor: w.admin, trigger: "manual", allowMassRemoval: true }, w.t1.id, night);
    expect(allowed).toMatchObject({ ok: true, applied: { removed: 4 } });
  });

  it("refuses any removal when most rows were unreadable (a reformatted Timestamp column)", async () => {
    await syncTaskFromSheet(db, { readTabs: reader() }, { actor: null, trigger: "nightly" }, w.t1.id, night);
    const tabs = syntheticResponsesSheet();
    const broken = tabs.responses.map((r, i) => (i > 1 ? ["not a date", ...r.slice(1)] : r));
    const numeric = tabs.numeric.map((r, i) => (i > 2 ? ["not a date", ...r.slice(1)] : r));
    const out = await syncTaskFromSheet(db, { readTabs: vi.fn(async () => ({ responses: broken, numeric })) }, { actor: null, trigger: "nightly" }, w.t1.id, night);
    expect(out).toEqual({ ok: false, error: expect.stringContaining("Most rows of the sheet could not be read") });
    expect(db.select().from(sheetGradings).all()).toHaveLength(4);
  });

  it("lists a code match on a row without an email, attributed, for the admin to check", async () => {
    await syncTaskFromSheet(db, { readTabs: reader() }, { actor: null, trigger: "nightly" }, w.t1.id, night);
    const status = db.select().from(sheetSyncs).where(eq(sheetSyncs.taskId, w.t1.id)).get();
    expect(status?.unmatched).toContainEqual({ key: expect.any(String), row: 3, reason: "code_no_email", text: "matched Grader Bravo by grader code (no email)" });
    expect(db.select().from(sheetGradings).where(eq(sheetGradings.studentId, w.s2.id)).get()?.graderUserId).toBe(w.bravo.id);
  });

  it("a sync takes over an earlier upload's rows; a row later deleted from the sheet is removed", async () => {
    const upload = { kind: "upload" as const, ref: "upload" };
    const all = parseResponsesSheet(syntheticResponsesSheet());
    applyResponses(db, w.admin, w.t1.id, all, upload, { fingerprint: responsesFingerprint(planResponses(db, w.admin, w.t1.id, all, upload)) });
    expect(await syncTaskFromSheet(db, { readTabs: reader() }, { actor: null, trigger: "nightly" }, w.t1.id, night)).toMatchObject({ ok: true, applied: { updated: 4 } });
    const fewer = SYNTHETIC_SUBMISSIONS.filter((_, i) => i !== 2);
    expect(await syncTaskFromSheet(db, { readTabs: reader(fewer) }, { actor: null, trigger: "nightly" }, w.t1.id, night)).toMatchObject({
      ok: true,
      applied: { created: 0, updated: 0, unchanged: 3, removed: 1 },
    });
  });
});
