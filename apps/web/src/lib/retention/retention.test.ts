import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Actor } from "@/lib/auth/types";
import { makeCourse, makeGrade, makeStudents, makeSubmission, makeTask, makeUser } from "@/lib/allocation/testing/synthetic";
import type { Db } from "@/lib/db/db";
import { analysisRuns, appSettings, auditLog, courses, grades, mailOutbox, publishLog, retentionRuns, submissions } from "@/lib/db/schema";
import { memoryDb, testEnv } from "@/test/helpers";
import { unpublishedSubmissions } from "./courses";
import { maybeRunScheduled, runRetention } from "./run";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date(2026, 10, 15, 12, 0, 0); // local time: the scheduler works in server-local hours
const ago = (days: number, extraMs = 0) => new Date(NOW.getTime() - days * DAY + extraMs);

let db: Db;
let base: string;
let dataDir: string;
let admin: Actor;
let taskId: number;
let courseId: number;
let studentIds: number[];
let moodleIds: number[];

beforeEach(() => {
  testEnv();
  db = memoryDb();
  base = mkdtempSync(path.join(tmpdir(), "rg-ret-"));
  dataDir = path.join(base, "shared", "data");
  mkdirSync(dataDir, { recursive: true });
  admin = { id: makeUser(db, "admin", "Admin A", "admin.a@example.test").id, role: "admin" };
  courseId = makeCourse(db, 37892).id;
  taskId = makeTask(db, courseId, "Task 2", 2, ago(60)).id;
  const st = makeStudents(db, courseId, 6, 1000);
  studentIds = st.map((s) => s.id);
  moodleIds = st.map((s) => s.moodleUserId!);
  for (const id of studentIds) makeSubmission(db, taskId, id, { at: ago(70) });
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const deps = (now = NOW) => ({ db, dataDir, now: () => now, pid: process.pid });
const subDir = (i: number) => path.join(dataDir, "submissions", String(taskId), String(moodleIds[i]));
function cache(i: number, bytes = 1000): void {
  mkdirSync(path.join(subDir(i), "v1", ".rosgrader"), { recursive: true });
  writeFileSync(path.join(subDir(i), "v1", "a.zip"), Buffer.alloc(bytes));
  writeFileSync(path.join(subDir(i), "v1", ".rosgrader", "a.view.zip"), Buffer.alloc(10));
  mkdirSync(path.join(dataDir, "peers", String(taskId)), { recursive: true });
  writeFileSync(path.join(dataDir, "peers", String(taskId), `student-${studentIds[i]}.v1.zip`), Buffer.alloc(bytes));
}
function grade(i: number, set: Partial<typeof grades.$inferInsert>): void {
  const g = makeGrade(db, taskId, studentIds[i], admin.id, 8, { at: ago(50) });
  if (Object.keys(set).length > 0) db.update(grades).set(set).where(eq(grades.id, g.id)).run();
}
const purgedAt = (i: number) => db.select().from(submissions).where(eq(submissions.studentId, studentIds[i])).get()!.filesPurgedAt;

describe("submission files", () => {
  it("purges a really published grade's files at exactly N days (not a millisecond before) and counts the bytes", async () => {
    for (const i of [0, 1, 2]) cache(i);
    grade(0, { publishedAt: ago(31) });
    grade(1, { publishedAt: ago(30) });
    grade(2, { publishedAt: ago(30, 1) });
    const run = await runRetention(deps(), "manual", admin);
    expect(existsSync(subDir(0))).toBe(false);
    expect(existsSync(subDir(1))).toBe(false);
    expect(existsSync(subDir(2))).toBe(true);
    expect(run.counts).toMatchObject({ submissions: 2, peers: 2 });
    expect(run.bytesFreed).toBe(2 * (1000 + 10 + 1000));
    expect(purgedAt(0)?.getTime()).toBe(NOW.getTime());
    expect(purgedAt(2)).toBeNull();
    expect(existsSync(path.join(dataDir, "peers", String(taskId), `student-${studentIds[2]}.v1.zip`))).toBe(true);
  });

  it("never purges unpublished, dry-run-only, test, discarded or superseded grades, or a resubmission after publishing", async () => {
    for (const i of [0, 1, 2, 3, 4, 5]) cache(i);
    grade(0, {}); // unpublished
    grade(1, {}); // a dry run only writes publish_log
    db.insert(publishLog).values({ runId: "r1", taskId, studentId: studentIds[1], actorId: admin.id, status: "dry_run", dryRun: true, score: 8, feedbackHash: "h", createdAt: ago(60) }).run();
    grade(2, { publishedAt: ago(60), isTest: true });
    grade(3, { publishedAt: ago(60), discardedAt: ago(40), isCurrent: false });
    grade(4, { publishedAt: ago(60), isCurrent: false });
    grade(5, { publishedAt: ago(60) });
    db.update(submissions).set({ timemodified: ago(59) }).where(eq(submissions.studentId, studentIds[5])).run();
    const run = await runRetention(deps(), "manual", admin);
    for (const i of [0, 1, 2, 3, 4, 5]) expect(existsSync(subDir(i)), `student ${i}`).toBe(true);
    expect(run.counts?.submissions).toBe(0);
  });

  it("archived course: purges published students N days after archiving, never unpublished ones", async () => {
    for (const i of [0, 1, 2]) cache(i);
    grade(0, { publishedAt: ago(5) });
    grade(1, {});
    grade(2, { publishedAt: ago(5) });
    db.update(courses).set({ status: "archived", archivedAt: ago(30) }).where(eq(courses.id, courseId)).run();
    let run = await runRetention(deps(), "manual", admin);
    expect(existsSync(subDir(0))).toBe(false);
    expect(existsSync(subDir(1))).toBe(true);
    expect(run.counts?.submissions).toBe(2);
    db.update(courses).set({ archivedAt: ago(29) }).where(eq(courses.id, courseId)).run();
    cache(0);
    run = await runRetention(deps(), "manual", admin);
    expect(existsSync(subDir(0))).toBe(true);
  });

  it("never follows a symlink planted in the cache", async () => {
    mkdirSync(path.join(base, "victim"));
    writeFileSync(path.join(base, "victim", "keep"), "keep");
    mkdirSync(path.join(dataDir, "submissions", String(taskId)), { recursive: true });
    const { symlinkSync } = await import("node:fs");
    symlinkSync(path.join(base, "victim"), subDir(0));
    grade(0, { publishedAt: ago(40) });
    const run = await runRetention(deps(), "manual", admin);
    expect(existsSync(path.join(base, "victim", "keep"))).toBe(true);
    expect(run.error).toMatch(/symlink/);
  });
});

describe("reports, outbox and temp dirs", () => {
  it("keeps analysis runs a grade references, the newest per submission version and unfinished runs", async () => {
    const sub = db.select().from(submissions).where(eq(submissions.studentId, studentIds[0])).get()!;
    const add = (version: string, status: "done" | "failed" | "running") =>
      db.insert(analysisRuns).values({ submissionId: sub.id, versionHash: version, status, report: { x: "y".repeat(50) }, startedAt: ago(10) }).returning().get().id;
    const old1 = add("v1", "done");
    const referenced = add("v1", "done");
    const running = add("v1", "running");
    const latestV1 = add("v1", "failed");
    const oldV2 = add("v2", "done");
    const latestV2 = add("v2", "done");
    grade(0, { analysisRunId: referenced });
    const run = await runRetention(deps(), "manual", admin);
    const left = db.select({ id: analysisRuns.id }).from(analysisRuns).all().map((r) => r.id).sort((a, b) => a - b);
    expect(left).toEqual([referenced, running, latestV1, latestV2].sort((a, b) => a - b));
    expect(left).not.toContain(old1);
    expect(left).not.toContain(oldV2);
    expect(run.counts?.reports).toBe(2);
    expect(run.bytesFreed).toBeGreaterThan(100);
  });

  it("deletes sent, suppressed and failed mail older than 90 days; queued and sending rows always stay", async () => {
    const mail = (status: "queued" | "sending" | "sent" | "failed" | "suppressed", createdAt: Date) =>
      db.insert(mailOutbox).values({ toAddress: "x@example.test", template: "invite", payload: "", status, createdAt }).run();
    for (const s of ["sent", "suppressed", "failed", "queued", "sending"] as const) mail(s, ago(91));
    mail("sent", ago(89));
    const run = await runRetention(deps(), "manual", admin);
    expect(run.counts?.outbox).toBe(3);
    expect(db.select({ s: mailOutbox.status }).from(mailOutbox).all().map((r) => r.s).sort()).toEqual(["queued", "sending", "sent"]);
  });

  it("sweeps stale archive/checker temp dirs (over 1 h) and nothing else in DATA_DIR/tmp", async () => {
    const tmp = path.join(dataDir, "tmp");
    for (const n of ["checker-old", "archive-old", "checker-new", "keep-me"]) {
      mkdirSync(path.join(tmp, n), { recursive: true });
      writeFileSync(path.join(tmp, n, "f"), Buffer.alloc(100));
    }
    const old = (NOW.getTime() - 2 * 60 * 60 * 1000) / 1000;
    const fresh = (NOW.getTime() - 10 * 60 * 1000) / 1000;
    for (const n of ["checker-old", "archive-old", "keep-me"]) utimesSync(path.join(tmp, n), old, old);
    utimesSync(path.join(tmp, "checker-new"), fresh, fresh);
    const run = await runRetention(deps(), "manual", admin);
    expect(run.counts?.tmp).toBe(2);
    expect(run.bytesFreed).toBe(200);
    expect(existsSync(path.join(tmp, "checker-new"))).toBe(true);
    expect(existsSync(path.join(tmp, "keep-me"))).toBe(true);
  });
});

describe("locking, audit and scheduling", () => {
  it("refuses to clean while an update holds the CLI lock: nothing is deleted, the skip is recorded", async () => {
    cache(0);
    grade(0, { publishedAt: ago(40) });
    mkdirSync(path.join(base, "shared", "update.lock"));
    const run = await runRetention(deps(), "schedule");
    expect(run.skipped).toMatch(/update/);
    expect(existsSync(subDir(0))).toBe(true);
    expect(existsSync(path.join(base, "shared", "cleanup.lock"))).toBe(false);
  });

  it("backs off from a live cleanup lock, takes over a dead one, and always releases its own", async () => {
    mkdirSync(path.join(base, "shared", "cleanup.lock"));
    writeFileSync(path.join(base, "shared", "cleanup.lock", "state"), `pid=${process.pid}\n`);
    expect((await runRetention({ ...deps(), pid: 1 }, "manual", admin)).skipped).toMatch(/another cleanup/);
    writeFileSync(path.join(base, "shared", "cleanup.lock", "state"), "pid=999999\n");
    expect((await runRetention(deps(), "manual", admin)).skipped).toBeNull();
    expect(existsSync(path.join(base, "shared", "cleanup.lock"))).toBe(false);
  });

  it("audits every run with its counts and bytes and writes the last-run file for `rosgrader status`", async () => {
    cache(0, 4000);
    grade(0, { publishedAt: ago(40) });
    const run = await runRetention(deps(), "manual", admin);
    const entry = db.select().from(auditLog).where(eq(auditLog.action, "retention.run")).get()!;
    expect(entry.actorId).toBe(admin.id);
    expect(entry.meta).toMatchObject({ runId: run.id, trigger: "manual", bytesFreed: 8010, counts: { submissions: 1 } });
    expect(JSON.parse(readFileSync(path.join(dataDir, "retention-last.json"), "utf8"))).toEqual({ finishedAt: NOW.toISOString(), bytesFreed: 8010, ok: true });
  });

  it("runs once a day at or after 04:00 local time; a skipped run is retried; a second tick is a no-op", async () => {
    const at = (h: number, m = 0) => new Date(2026, 10, 15, h, m);
    expect(await maybeRunScheduled(deps(at(3, 59)))).toBeNull();
    mkdirSync(path.join(base, "shared", "update.lock"));
    expect((await maybeRunScheduled(deps(at(4))))?.skipped).toMatch(/update/);
    rmSync(path.join(base, "shared", "update.lock"), { recursive: true });
    const first = await maybeRunScheduled(deps(at(5)));
    expect(first?.skipped).toBeNull();
    expect(await maybeRunScheduled(deps(at(6)))).toBeNull();
    expect(await maybeRunScheduled(deps(new Date(2026, 10, 16, 4, 1)))).not.toBeNull();
    expect(db.select().from(retentionRuns).all()).toHaveLength(3);
  });
});

describe("review fixes", () => {
  it("records a lasting update lock once a day, not on every hourly tick", async () => {
    mkdirSync(path.join(base, "shared", "update.lock"));
    const at = (h: number) => new Date(2026, 10, 15, h);
    expect((await maybeRunScheduled(deps(at(4))))?.skipped).toMatch(/update/);
    expect(await maybeRunScheduled(deps(at(5)))).toBeNull();
    expect(await maybeRunScheduled(deps(at(6)))).toBeNull();
    expect(db.select().from(retentionRuns).all()).toHaveLength(1);
    rmSync(path.join(base, "shared", "update.lock"), { recursive: true });
    expect((await maybeRunScheduled(deps(at(7))))?.skipped).toBeNull();
  });

  it("treats a lock dir whose state is not written yet as busy, unless it is old", async () => {
    const lock = path.join(base, "shared", "cleanup.lock");
    mkdirSync(lock);
    const born = statSync(lock).mtimeMs; // the lock clock is injected: tests may fake Date, file times are real
    expect((await runRetention({ ...deps(), lockClock: () => born + 2_000 }, "manual", admin)).skipped).toMatch(/another cleanup/);
    expect((await runRetention({ ...deps(), lockClock: () => born + 60_000 }, "manual", admin)).skipped).toBeNull();
  });

  it("concurrent takers of a stale lock: exactly one wins, none throws, and a loser never removes the winner's lock", async () => {
    const { withCleanupLock } = await import("./lock");
    const shared = path.join(base, "shared");
    mkdirSync(path.join(shared, "cleanup.lock"));
    writeFileSync(path.join(shared, "cleanup.lock", "state"), "pid=999999\n");
    let inside = 0;
    let most = 0;
    // the winner holds the lock until the other 9 have answered (or 2 s pass): a late taker under load could otherwise
    // legitimately win again after the release
    let losers = 0;
    let open: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      open = r;
      setTimeout(r, 2_000);
    });
    const take = async () => {
      const o = await withCleanupLock(shared, process.pid, async () => {
        inside += 1;
        most = Math.max(most, inside);
        await gate;
        inside -= 1;
        return "done";
      });
      if (!o.ok && ++losers === 9) open();
      return o;
    };
    const outcomes = await Promise.all(Array.from({ length: 10 }, take));
    expect(outcomes.filter((o) => o.ok)).toHaveLength(1);
    expect(outcomes.filter((o) => !o.ok && o.reason === "busy")).toHaveLength(9);
    expect(most).toBe(1);
    expect(existsSync(path.join(shared, "cleanup.lock"))).toBe(false);
  });

  it("deleting a course's files waits for an update to finish", async () => {
    const { purgeCourseFiles } = await import("./courses");
    cache(0);
    mkdirSync(path.join(base, "shared", "update.lock"));
    const name = db.select().from(courses).where(eq(courses.id, courseId)).get()!.name;
    await expect(purgeCourseFiles(db, admin, courseId, name, dataDir)).rejects.toThrow(/update is running/);
    expect(existsSync(subDir(0))).toBe(true);
  });
});

describe("fix round 1: who may lose files", () => {
  afterEach(() => {
    delete process.env.ROSGRADER_SAFE_MOODLE_COURSES;
  });
  const safeMode = () => db.update(appSettings).set({ value: "safe" }).where(eq(appSettings.key, "safety.mode")).run();

  it("safe mode: only an allowlisted sandbox course's published files may go", async () => {
    cache(0);
    grade(0, { publishedAt: ago(40) });
    safeMode();
    await runRetention(deps(), "manual", admin);
    expect(existsSync(subDir(0))).toBe(true);
    process.env.ROSGRADER_SAFE_MOODLE_COURSES = "37892";
    await runRetention(deps(), "manual", admin);
    expect(existsSync(subDir(0))).toBe(false);
  });

  it("an archived course counts its days from archiving only: published long ago but archived yesterday stays", async () => {
    cache(0);
    grade(0, { publishedAt: ago(45) }); // after the submission (-70): eligible by publish age alone
    db.update(courses).set({ status: "archived", archivedAt: ago(1) }).where(eq(courses.id, courseId)).run();
    await runRetention(deps(), "manual", admin);
    expect(existsSync(subDir(0))).toBe(true);
  });

  it("a grade published after a newer, ungraded resubmission arrived never purges that resubmission", async () => {
    cache(0);
    grade(0, { updatedAt: ago(80), publishedAt: ago(40) }); // graded v1 at -80, published at -40
    db.update(submissions).set({ timemodified: ago(60), versionHash: "v2" }).where(eq(submissions.studentId, studentIds[0])).run(); // v2 at -60
    await runRetention(deps(), "manual", admin);
    expect(existsSync(subDir(0))).toBe(true);
  });

  it("a grade whose analysis ran on an older version never purges the newer one", async () => {
    cache(0);
    const sub = db.select().from(submissions).where(eq(submissions.studentId, studentIds[0])).get()!;
    const run = db.insert(analysisRuns).values({ submissionId: sub.id, versionHash: "old-version", status: "done", report: {}, startedAt: ago(90) }).returning().get();
    grade(0, { publishedAt: ago(40), analysisRunId: run.id });
    await runRetention(deps(), "manual", admin);
    expect(existsSync(subDir(0))).toBe(true);
  });

  it("an unpublished grade on a submission without a Moodle timestamp is kept", async () => {
    cache(0);
    db.update(submissions).set({ timemodified: null }).where(eq(submissions.studentId, studentIds[0])).run();
    grade(0, { updatedAt: ago(100) });
    await runRetention(deps(), "manual", admin);
    expect(existsSync(subDir(0))).toBe(true);
  });

  it("a cleanup lock whose pid now belongs to another process (different start time) is stale", async () => {
    const { procStartTime } = await import("./lock");
    const mine = procStartTime(process.pid);
    mkdirSync(path.join(base, "shared", "cleanup.lock"));
    const start = mine === null ? "" : `start=${Number(mine) + 1}\n`;
    writeFileSync(path.join(base, "shared", "cleanup.lock", "state"), `pid=${process.pid}\n${start}`);
    const run = await runRetention({ ...deps(), pid: 1 }, "manual", admin);
    if (mine === null) expect(run.skipped).toMatch(/another cleanup/); // no /proc (macOS): pid check only
    else expect(run.skipped).toBeNull();
  });
});

describe("fix round 3: one coverage rule for the purge and the Delete-files warning", () => {
  it("a submission is counted as unpublished exactly when the cleanup would keep it for lack of a covering publish", async () => {
    const setSub = (i: number, set: Partial<typeof submissions.$inferInsert>) => db.update(submissions).set(set).where(eq(submissions.studentId, studentIds[i])).run();
    for (const i of [0, 1, 2, 3, 4, 5]) cache(i);
    grade(0, { publishedAt: ago(40) }); // covered
    grade(1, { updatedAt: ago(80), publishedAt: ago(40) }); // resubmitted after grading, before publishing
    setSub(1, { timemodified: ago(60), versionHash: "v2" });
    const sub2 = db.select().from(submissions).where(eq(submissions.studentId, studentIds[2])).get()!;
    const run = db.insert(analysisRuns).values({ submissionId: sub2.id, versionHash: "old-version", status: "done", report: {}, startedAt: ago(90) }).returning().get();
    grade(2, { publishedAt: ago(40), analysisRunId: run.id }); // graded another version
    setSub(3, { timemodified: null });
    grade(3, { updatedAt: ago(100) }); // saved, never published, no Moodle timestamp
    setSub(4, { timemodified: null });
    grade(4, { publishedAt: ago(40) }); // published, no Moodle timestamp: covered
    // 5: no grade at all
    const counted = unpublishedSubmissions(db, courseId);
    await runRetention(deps(), "manual", admin);
    const kept = [0, 1, 2, 3, 4, 5].filter((i) => existsSync(subDir(i)));
    expect(kept).toEqual([1, 2, 3, 5]);
    expect(counted).toBe(kept.length);
  });

  it("a lock that cannot be created is reported as an error, not as another cleanup, and is retried by the next tick", async () => {
    cache(0);
    grade(0, { publishedAt: ago(40) });
    const notADir = path.join(base, "not-a-dir");
    writeFileSync(notADir, "x");
    const run = await runRetention({ ...deps(), sharedDir: path.join(notADir, "shared") }, "manual", admin);
    expect(run.skipped).toMatch(/lock could not be created/);
    expect(run.error).toMatch(/lock could not be created/);
    expect(existsSync(subDir(0))).toBe(true);
  });
});
