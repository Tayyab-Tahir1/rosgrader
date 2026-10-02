import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { makeAllocation, makeCourse, makeGrade, makeStudents, makeSubmission, makeTask, makeUser } from "@/lib/allocation/testing/synthetic";
import { sha256 } from "@/lib/crypto";
import { type Db, openDb } from "@/lib/db/db";
import { appSettings, grades, publishLog, tasks } from "@/lib/db/schema";
import { addAdjustment } from "@/lib/grades/adjustments";
import { loadScores, scoreKey } from "@/lib/grades/repo";
import { applyPublish } from "@/lib/publish/apply";
import { buildPublishPreview } from "@/lib/publish/preview";
import type { AssignmentInfo, PublishPort } from "@/lib/publish/types";
import { goLive } from "@/lib/safety/mode";
import { testEnv } from "@/test/helpers";
import { LEGACY_SETTLED_KEY, settleLegacyApprovals } from "./legacy";
import { reviewCount } from "./review";
import { reviewBucket } from "./state";

/**
 * Fix round 2, item 1: grades published before the review gate existed are "approved" only as far as the evidence goes —
 * the last successful publish — never as far as the current score. Migration 0016 marks every grade with `published_at`
 * as approved; `settleLegacyApprovals` (once, when the database is opened) reads the sent `publish_log` rows to decide.
 */
const T0 = new Date("2026-10-01T10:00:00Z");
const ENV = { ROSGRADER_SAFE_MODE: "0" };
const POINTS: AssignmentInfo = { assignId: 502, maxGrade: 10, kind: "points", markingWorkflow: false };
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function seed(db: Db) {
  const admin = makeUser(db, "admin", "Admin", "a@example.test", T0);
  const g = makeUser(db, "grader", "Grader", "g@example.test", T0);
  const course = makeCourse(db, 1, undefined, undefined, T0);
  const task = makeTask(db, course.id, "Task 2", 2, null, T0);
  db.update(tasks).set({ assignId: 502 }).where(eq(tasks.id, task.id)).run();
  const [s1, s2, s3] = makeStudents(db, course.id, 3, 0, T0);
  for (const s of [s1, s2, s3]) {
    makeSubmission(db, task.id, s.id, { at: T0 });
    makeAllocation(db, task.id, s.id, g.id, T0);
  }
  return { admin: { id: admin.id, role: "admin" as const }, graderId: g.id, courseId: course.id, task, s1, s2, s3 };
}

type World = ReturnType<typeof seed>;

/** A grade as migration 0016 leaves a published one: `approved`, no score or hash yet; plus the log row of what was sent. */
function published(db: Db, w: World, studentId: number, points: number, opts: { sent?: { score: number; feedback: string } | null; at?: Date } = {}) {
  const g = makeGrade(db, w.task.id, studentId, w.graderId, points, { at: opts.at ?? T0, commentStudent: "Fine." });
  db.update(grades).set({ publishedAt: T0, reviewStatus: "approved", reviewedAt: T0 }).where(eq(grades.id, g.id)).run();
  const sent = opts.sent === undefined ? { score: points, feedback: "Fine." } : opts.sent;
  if (sent) logPublish(db, w, studentId, g.id, { status: "sent", dryRun: false, ...sent });
  return g;
}

function logPublish(db: Db, w: World, studentId: number, gradeId: number, p: { status: "sent" | "failed" | "dry_run"; dryRun: boolean; score: number; feedback: string }) {
  db.insert(publishLog)
    .values({ runId: "r", taskId: w.task.id, studentId, gradeId, actorId: w.admin.id, status: p.status, dryRun: p.dryRun, score: p.score, feedback: p.feedback, feedbackHash: sha256(p.feedback), createdAt: T0 })
    .run();
}

const row = (db: Db, id: number) => db.select().from(grades).where(eq(grades.id, id)).get()!;
const bucketOf = (db: Db, w: World, id: number) => reviewBucket(row(db, id), loadScores(db, [w.task.id]).get(scoreKey(w.task.id, row(db, id).studentId)) ?? null);
/** What the database looks like right after the migration, before the open hook has run. */
const beforeSettle = (db: Db) => db.delete(appSettings).where(eq(appSettings.key, LEGACY_SETTLED_KEY)).run();

describe("settleLegacyApprovals", () => {
  it("(c) an unchanged published grade is approved with the score that was sent, and is not re-sent", async () => {
    testEnv();
    const db = openDb(":memory:");
    const w = seed(db);
    const g = published(db, w, w.s1.id, 8);
    beforeSettle(db);
    expect(settleLegacyApprovals(db)).toBe(1);
    expect(row(db, g.id)).toMatchObject({ reviewStatus: "approved", approvedFinal: 8 });
    expect(row(db, g.id).approvedFeedbackHash).not.toBeNull();
    expect(bucketOf(db, w, g.id)).toBe("approved");
    const preview = buildPublishPreview(db, w.admin, w.task.id, POINTS);
    expect(preview.rows.find((r) => r.studentId === w.s1.id)).toMatchObject({ status: "published" });
    const port: PublishPort = { assignment: async () => POINTS, saveGrade: async () => { throw new Error("must not be re-sent"); } };
    expect(await applyPublish(db, w.admin, { taskId: w.task.id, assignment: POINTS, port }, T0)).toMatchObject({ sent: 0 });
  });

  it("(a) published 8, then −3 was added, then the upgrade: changed after approval, and it counts in the reviewer's badge", () => {
    testEnv();
    const db = openDb(":memory:");
    const w = seed(db);
    const g = published(db, w, w.s1.id, 8);
    addAdjustment(db, w.admin, w.task.id, w.s1.id, -3, "late handing in of the report", T0);
    beforeSettle(db);
    settleLegacyApprovals(db);
    expect(row(db, g.id)).toMatchObject({ reviewStatus: "approved", approvedFinal: 8, approvedFeedbackHash: null }); // what was published, nothing more
    expect(bucketOf(db, w, g.id)).toBe("changed");
    expect(reviewCount(db, w.courseId)).toBe(1);
    expect(buildPublishPreview(db, w.admin, w.task.id, POINTS).rows.find((r) => r.studentId === w.s1.id)?.status).toBe("approval_changed");
  });

  it("the same when the comment or a reason differs from what was sent", () => {
    testEnv();
    const db = openDb(":memory:");
    const w = seed(db);
    const g = published(db, w, w.s1.id, 8, { sent: { score: 8, feedback: "The comment as it was sent." } });
    beforeSettle(db);
    settleLegacyApprovals(db);
    expect(row(db, g.id).approvedFeedbackHash).toBeNull(); // the current comment ("Fine.") is not what the student read
    expect(bucketOf(db, w, g.id)).toBe("changed");
  });

  it("a sent text that carried the adjustment reasons also matches (Publish with the toggle on)", () => {
    testEnv();
    const db = openDb(":memory:");
    const w = seed(db);
    const g = published(db, w, w.s1.id, 8, { sent: { score: 9, feedback: "Fine.\n\nAdjustments:\n+1 — bonus: extra feature" } });
    addAdjustment(db, w.admin, w.task.id, w.s1.id, 1, "bonus: extra feature", T0);
    beforeSettle(db);
    settleLegacyApprovals(db);
    expect(row(db, g.id)).toMatchObject({ approvedFinal: 9 });
    expect(bucketOf(db, w, g.id)).toBe("approved");
  });

  it("(b) a published real grade behind a test grade: after Go live and a restart it is still 'changed', never silently approved", () => {
    testEnv();
    const dir = mkdtempSync(path.join(tmpdir(), "rg-legacy-"));
    dirs.push(dir);
    const file = path.join(dir, "rosgrader.sqlite");
    const first = openDb(file);
    const w = seed(first);
    // the real grade R was published, then a test resubmission T replaced it (safe mode)
    const r = published(first, w, w.s1.id, 8);
    first.update(grades).set({ isCurrent: false }).where(eq(grades.id, r.id)).run();
    const t = makeGrade(first, w.task.id, w.s1.id, w.graderId, 4, { at: new Date(T0.getTime() + 60_000) });
    first.update(grades).set({ isTest: true, supersededGradeId: r.id }).where(eq(grades.id, t.id)).run();
    beforeSettle(first);
    // upgrade: the app opens the database
    const upgraded = openDb(file);
    expect(row(upgraded, r.id)).toMatchObject({ reviewStatus: "approved", approvedFinal: 8, approvedFeedbackHash: null });
    // Go live discards the test grade and brings R back as the current grade
    goLive(upgraded, w.admin, { confirm: "LIVE", discardTestGrades: true }, ENV, T0);
    expect(row(upgraded, r.id)).toMatchObject({ isCurrent: true });
    expect(bucketOf(upgraded, w, r.id)).toBe("changed");
    // …and it stays that way across a restart
    const restarted = openDb(file);
    expect(row(restarted, r.id)).toMatchObject({ approvedFinal: 8, approvedFeedbackHash: null });
    expect(bucketOf(restarted, w, r.id)).toBe("changed");
    expect(reviewCount(restarted, w.courseId)).toBe(1);
  });

  it("a published grade with no successful publish on record stays submitted (a failed or dry-run log row is no evidence)", () => {
    testEnv();
    const db = openDb(":memory:");
    const w = seed(db);
    const none = published(db, w, w.s1.id, 8, { sent: null });
    const failed = published(db, w, w.s2.id, 7, { sent: null });
    logPublish(db, w, w.s2.id, failed.id, { status: "failed", dryRun: false, score: 7, feedback: "Fine." });
    const dry = published(db, w, w.s3.id, 6, { sent: null });
    logPublish(db, w, w.s3.id, dry.id, { status: "dry_run", dryRun: true, score: 6, feedback: "Fine." });
    beforeSettle(db);
    settleLegacyApprovals(db);
    for (const g of [none, failed, dry]) expect(row(db, g.id)).toMatchObject({ reviewStatus: "submitted", reviewedAt: null, approvedFinal: null });
    expect(reviewCount(db, w.courseId)).toBe(3);
  });

  it("uses the last sent publish, not an older one", () => {
    testEnv();
    const db = openDb(":memory:");
    const w = seed(db);
    const g = published(db, w, w.s1.id, 8, { sent: { score: 5, feedback: "Old text" } });
    logPublish(db, w, w.s1.id, g.id, { status: "sent", dryRun: false, score: 8, feedback: "Fine." });
    logPublish(db, w, w.s1.id, g.id, { status: "dry_run", dryRun: true, score: 2, feedback: "ignored" });
    beforeSettle(db);
    settleLegacyApprovals(db);
    expect(row(db, g.id)).toMatchObject({ approvedFinal: 8 });
    expect(bucketOf(db, w, g.id)).toBe("approved");
  });

  it("settles non-current migrated rows too (their hash stays null: what the student sees now is not theirs)", () => {
    testEnv();
    const db = openDb(":memory:");
    const w = seed(db);
    const old = published(db, w, w.s1.id, 8);
    db.update(grades).set({ isCurrent: false }).where(eq(grades.id, old.id)).run();
    beforeSettle(db);
    expect(settleLegacyApprovals(db)).toBe(1);
    expect(row(db, old.id)).toMatchObject({ reviewStatus: "approved", approvedFinal: 8, approvedFeedbackHash: null });
  });

  it("is one-shot: completion is recorded, and a later run (a restart) changes nothing", () => {
    testEnv();
    const db = openDb(":memory:");
    const w = seed(db);
    const g = published(db, w, w.s1.id, 8);
    beforeSettle(db);
    expect(settleLegacyApprovals(db)).toBe(1);
    expect(db.select().from(appSettings).where(eq(appSettings.key, LEGACY_SETTLED_KEY)).get()?.value).toBe("1");
    // a grade that becomes approved-without-score afterwards (cannot happen in the app) is left alone
    db.update(grades).set({ approvedFinal: null, approvedFeedbackHash: null }).where(eq(grades.id, g.id)).run();
    expect(settleLegacyApprovals(db)).toBe(0);
    expect(row(db, g.id).approvedFinal).toBeNull();
  });

  it("runs when the database is opened — once", () => {
    testEnv();
    const dir = mkdtempSync(path.join(tmpdir(), "rg-legacy-"));
    dirs.push(dir);
    const file = path.join(dir, "rosgrader.sqlite");
    const first = openDb(file); // a fresh database: nothing to settle, completion recorded
    const w = seed(first);
    const g = published(first, w, w.s1.id, 8);
    expect(row(first, g.id).approvedFinal).toBeNull();
    expect(openDb(file) && row(first, g.id).approvedFinal).toBeNull(); // already settled for good: not run again
    beforeSettle(first);
    expect(row(openDb(file), g.id)).toMatchObject({ approvedFinal: 8 });
  });
});
