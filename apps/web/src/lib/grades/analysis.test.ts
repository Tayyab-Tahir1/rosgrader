import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { confirmRotation } from "@/lib/allocation/drops";
import { makeAllocation, makeCourse, makeGrade, makeStudents, makeSubmission, makeTask, makeUser } from "@/lib/allocation/testing/synthetic";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
import { CheckerError } from "@/lib/checker-client/client";
import type { Db } from "@/lib/db/db";
import { analysisRuns, courses, submissions, tasks } from "@/lib/db/schema";
import { submissionDir } from "@/lib/files/paths";
import { MoodleClient } from "@/lib/moodle/client";
import { memoryDb, testEnv } from "@/test/helpers";
import { type Analyser, currentAnalysis, ensureAnalysis, MOODLE_AUTH_MESSAGE, NO_MOODLE_ACCESS_MESSAGE } from "./analysis";

const REPORT = { schema_version: "1", status: "ok", task_id: "task-2", checks: [], rubric: [], similarity: [], summary_markdown: "" };

describe("analysis on open", () => {
  let db: Db;
  let dataDir: string;
  let calls: { taskId: string; submissionPath: string; peerPaths: string[] }[];
  let checker: Analyser;
  const moodle = new MoodleClient({ baseUrl: "https://moodle.example.test", fetch: async () => new Response("offline", { status: 503 }) });

  beforeEach(() => {
    testEnv();
    db = memoryDb();
    dataDir = mkdtempSync(path.join(tmpdir(), "rg-an-"));
    calls = [];
    checker = { analyse: async (req) => (calls.push(req), REPORT as never) };
  });
  afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

  function world() {
    const admin = makeUser(db, "admin", "Admin", "a@example.test");
    const g = makeUser(db, "grader", "Grader", "g@example.test");
    const h = makeUser(db, "grader", "Other", "h@example.test");
    const course = makeCourse(db, 1);
    const t = makeTask(db, course.id, "Task 2", 2, null);
    db.update(tasks).set({ specId: "task-2" }).where(eq(tasks.id, t.id)).run();
    const s = makeStudents(db, course.id, 3, 0);
    const subs = s.map((st) => makeSubmission(db, t.id, st.id));
    // cache the files of students 0 and 1 (as if opened before)
    for (const i of [0, 1]) {
      const dir = submissionDir(dataDir, t.id, s[i].moodleUserId!, subs[i].versionHash!);
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, subs[i].files![0].name), Buffer.alloc(2048));
    }
    makeAllocation(db, t.id, s[0].id, g.id);
    return { admin, g, h, t, s, subs };
  }
  const deps = () => ({ db, moodle, checker, dataDir });

  it("runs once per version for the allocated grader, with cached peers named student-<id>", async () => {
    const w = world();
    const first = await ensureAnalysis(deps(), { id: w.g.id, role: "grader" }, w.t.id, w.s[0].id, "");
    expect(first).toMatchObject({ state: "done", cached: false });
    expect(calls).toHaveLength(1);
    expect(calls[0].taskId).toBe("task-2");
    expect(path.basename(calls[0].submissionPath)).toBe(w.subs[0].files![0].name);
    expect(calls[0].peerPaths.map((p) => path.basename(p).split(".")[0])).toEqual([`student-${w.s[1].id}`]);
    const again = await ensureAnalysis(deps(), { id: w.g.id, role: "grader" }, w.t.id, w.s[0].id, "");
    expect(again).toMatchObject({ state: "done", cached: true });
    expect(calls).toHaveLength(1);
    await ensureAnalysis(deps(), { id: w.g.id, role: "grader" }, w.t.id, w.s[0].id, "", { force: true });
    expect(calls).toHaveLength(2);
    expect(readdirSync(path.join(dataDir, "peers", String(w.t.id)))).toHaveLength(1);
  });

  it("refuses graders who are not allocated, and read-only history", async () => {
    const w = world();
    await expect(ensureAnalysis(deps(), { id: w.h.id, role: "grader" }, w.t.id, w.s[0].id, "")).rejects.toThrow(AccessDeniedError);
    makeGrade(db, w.t.id, w.s[2].id, w.h.id, 5);
    await expect(ensureAnalysis(deps(), { id: w.h.id, role: "grader" }, w.t.id, w.s[2].id, "")).rejects.toThrow(DomainError);
    expect(calls).toHaveLength(0);
  });

  it("nothing runs on an archived course, nor for an unconfirmed rotation repeat", async () => {
    const w = world();
    const g = { id: w.g.id, role: "grader" as const };
    const t1 = makeTask(db, w.t.courseId!, "Task 1", 1, null);
    makeGrade(db, t1.id, w.s[0].id, w.g.id, 6);
    await expect(ensureAnalysis(deps(), g, w.t.id, w.s[0].id, "")).rejects.toThrow(/graded this student before/);
    confirmRotation(db, g, w.t.id, w.s[0].id);
    db.update(courses).set({ status: "archived" }).run();
    await expect(ensureAnalysis(deps(), g, w.t.id, w.s[0].id, "")).rejects.toThrow(/archived/);
    expect(calls).toHaveLength(0);
    expect(db.select().from(analysisRuns).all()).toEqual([]);
  });

  it("records failures (uncached files with Moodle down, checker errors) without throwing; no spec is not a failure", async () => {
    const w = world();
    const admin = { id: w.admin.id, role: "admin" as const };
    // student 2's files are not cached and Moodle is down
    const down = await ensureAnalysis(deps(), admin, w.t.id, w.s[2].id, "tok");
    expect(down).toMatchObject({ state: "failed" });
    expect((down as { message: string }).message).toMatch(/Could not fetch the submission/);
    checker = { analyse: async () => Promise.reject(new CheckerError("The checker is not reachable")) };
    const broken = await ensureAnalysis(deps(), admin, w.t.id, w.s[0].id, "");
    expect(broken).toMatchObject({ state: "failed", message: "The checker is not reachable" });
    expect(currentAnalysis(db, w.t.id, w.s[0].id)).toMatchObject({ state: "failed", message: "The checker is not reachable" });
    expect(db.select().from(analysisRuns).all().every((r) => r.status === "failed")).toBe(true);
    db.update(tasks).set({ specId: null }).run();
    const runs = db.select().from(analysisRuns).all().length;
    expect(await ensureAnalysis(deps(), admin, w.t.id, w.s[1].id, "")).toEqual({ state: "no_spec" });
    expect(db.select().from(analysisRuns).all()).toHaveLength(runs);
  });

  it("without any Moodle access: cached files are analysed, uncached ones wait for an admin without calling Moodle", async () => {
    const w = world();
    let moodleCalls = 0;
    const counting = new MoodleClient({ baseUrl: "https://moodle.example.test", fetch: async () => (moodleCalls++, new Response("offline", { status: 503 })) });
    const admin = { id: w.admin.id, role: "admin" as const };
    const waiting = await ensureAnalysis({ ...deps(), moodle: counting }, admin, w.t.id, w.s[2].id, null);
    expect(waiting).toEqual({ state: "failed", runId: null, message: NO_MOODLE_ACCESS_MESSAGE, reason: "no_moodle_access" });
    expect(moodleCalls).toBe(0);
    expect(db.select().from(analysisRuns).all()).toEqual([]);
    expect(await ensureAnalysis({ ...deps(), moodle: counting }, admin, w.t.id, w.s[0].id, null)).toMatchObject({ state: "done" });
  });

  it("Moodle refusing the access used reports it as missing or expired (for the caller to expire), not as a sign-in problem", async () => {
    const w = world();
    const refusing = new MoodleClient({
      baseUrl: "https://moodle.example.test",
      fetch: async () => Response.json({ exception: "moodle_exception", errorcode: "invalidtoken", message: "Invalid token" }),
    });
    const files = w.subs[2].files!.map((f) => ({ ...f, url: "https://moodle.example.test/webservice/pluginfile.php/1/assignsubmission_file/submission_files/1/x.zip" }));
    db.update(submissions).set({ files }).where(eq(submissions.id, w.subs[2].id)).run();
    const result = await ensureAnalysis({ ...deps(), moodle: refusing }, { id: w.admin.id, role: "admin" }, w.t.id, w.s[2].id, "expired-token");
    expect(result).toMatchObject({ state: "failed", message: MOODLE_AUTH_MESSAGE, reason: "moodle_auth" });
    expect(MOODLE_AUTH_MESSAGE).not.toMatch(/Uni-ID/);
  });

  it("a run still in progress is reported as running (no second checker call)", async () => {
    const w = world();
    db.insert(analysisRuns).values({ submissionId: w.subs[0].id, versionHash: w.subs[0].versionHash!, status: "running", startedAt: new Date() }).run();
    expect(await ensureAnalysis(deps(), { id: w.g.id, role: "grader" }, w.t.id, w.s[0].id, "")).toMatchObject({ state: "running" });
    expect(calls).toHaveLength(0);
  });
});
