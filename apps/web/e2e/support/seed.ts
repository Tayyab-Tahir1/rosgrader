import { copyFileSync, mkdirSync, statSync } from "node:fs";
import path from "node:path";
import { openDb } from "@/lib/db/db";
import { immediateTransactions } from "@/lib/db/immediate";
import { and, eq, inArray } from "drizzle-orm";
import { dropStudent } from "@/lib/allocation/drops";
import { type DemoCourse, seedDemoCourse } from "@/lib/allocation/testing/demo-course";
import { encrypt } from "@/lib/crypto";
import { allocations, analysisRuns, grades, moodleConnections, submissions, tasks, users } from "@/lib/db/schema";
import { submissionDir } from "@/lib/files/paths";
import { saveGrade } from "@/lib/grades/save";
import { markApproved } from "@/lib/review/testing";
import { assignFixtureRubric } from "@/lib/grades/testing/rubric";
import { unitsOf } from "@/lib/rubrics/model";
import { getTaskRubricVersionId, getVersionForGrading } from "@/lib/rubrics/repo";
import { addAdjustment, recomputeLatePenalties, setOverride } from "@/lib/grades/adjustments";
import { updateTaskSettings } from "@/lib/grades/settings";

let counter = 0;

let shared: ReturnType<typeof openDb> | null = null;

/**
 * The e2e server's database, for assertions about what a request did (or did not) store. One connection per worker,
 * and a write waits up to 30 s for the server's write lock: on a loaded CI runner the server can hold it past the
 * app's 5 s, and the test's write then failed with "database is locked". Its transactions begin IMMEDIATE: a deferred
 * one (saveGrade, rubric assignment) that read before the server committed failed at once, whatever the timeout.
 */
export function e2eDb() {
  if (shared) return shared;
  const dir = process.env.E2E_DATA_DIR;
  if (!dir) throw new Error("E2E_DATA_DIR is not set (run through playwright.config.ts)");
  shared = immediateTransactions(openDb(path.join(dir, "rosgrader.sqlite"), { busyTimeoutMs: 30_000 }));
  return shared;
}

/**
 * Write a fresh SYNTHETIC demo course into the e2e server's database (same SQLite file, WAL mode). Each call
 * creates a new course with unique Moodle ids, so specs don't depend on each other's data.
 */
export function seedCourse(opts: { name?: string; term?: string; base?: number } = {}): DemoCourse {
  const db = e2eDb();
  counter += 1;
  const stamp = (Date.now() % 1_000_000) * 10 + counter;
  return seedDemoCourse(db, { moodleCourseId: 50_000_000 + stamp, ...opts, base: opts.base ?? stamp * 100 });
}

/**
 * The demo course plus the states the screenshots show: a dropped student in the pool, a bonus, an override and
 * the automatic late penalty on Task 1. Codes stay 6-digit (base 100) — call once per e2e database.
 */
export function seedScreensCourse(): DemoCourse {
  const demo = seedCourse({ base: 100 });
  const db = e2eDb();
  const admin = { id: demo.admin.id, role: "admin" as const };
  const bravo = demo.graders[1];
  const theirs = db.select().from(allocations).where(and(eq(allocations.taskId, demo.tasks.t2.id), eq(allocations.graderId, bravo.id))).all();
  const open = theirs.find((a) => !db.select().from(grades).where(and(eq(grades.taskId, a.taskId), eq(grades.studentId, a.studentId))).get());
  if (open) dropStudent(db, { id: bravo.id, role: "grader" }, demo.tasks.t2.id, open.studentId, "graded this student before");
  addAdjustment(db, admin, demo.tasks.t1.id, demo.students[1].id, 1.5, "bonus: extra feature");
  setOverride(db, admin, demo.tasks.t1.id, demo.students[4].id, 7, "appeal decision");
  updateTaskSettings(db, admin, demo.tasks.t1.id, { latePenalty: { enabled: true, pointsPerDay: 1, cap: 3, graceMinutes: 15 } });
  recomputeLatePenalties(db, admin, demo.tasks.t1.id);
  return demo;
}

const VARIANTS = ["good", "wrong-rate", "wrong-topic", "bonus", "param-topic", "star-import", "sleep-loop", "bad-package-name"];

/**
 * Make Task 2 of a demo course gradeable end-to-end without Moodle: the task gets the synthetic Task 2 form as
 * its grading sheet and the "task-2" check spec, Grader Alpha a grader code, and every Task 2 submission a real
 * SYNTHETIC fixture archive in the file cache (as if downloaded) — Student 01's archive is also given to
 * Student 19 (or to every student index in `copies`) so the similarity panel has identical peers.
 */
export function prepareReview(demo: DemoCourse, copies: number[] = [18]): { versionId: number } {
  const dir = process.env.E2E_DATA_DIR!;
  const db = e2eDb();
  const admin = { id: demo.admin.id, role: "admin" as const };
  const t2 = demo.tasks.t2;
  // grades also go to the task's responses sheet (the in-memory fake sheet in the e2e server, E2E_FAKE_SHEETS=1)
  db.update(tasks).set({ specId: "task-2", responsesSheetId: "1SyntheticResponsesSheet0123456789" }).where(eq(tasks.id, t2.id)).run();
  updateTaskSettings(db, admin, t2.id, { appendToSheet: true });
  const versionId = assignFixtureRubric(db, admin, t2.id, "task-2");
  for (const g of [demo.admin, ...demo.graders]) {
    const u = db.select().from(users).where(eq(users.id, g.id)).get()!;
    if (!u.graderCode) db.update(users).set({ graderCode: `9${String(700000 + u.id).slice(-5)}` }).where(eq(users.id, u.id)).run();
  }
  const subs = db.select().from(submissions).where(eq(submissions.taskId, t2.id)).all();
  // the demo's synthetic analyses don't match the real sheet's rows: analyse for real (fake checker) on open
  db.delete(analysisRuns).where(inArray(analysisRuns.submissionId, subs.map((s) => s.id))).run();
  for (const sub of subs) {
    const student = demo.students.find((s) => s.id === sub.studentId)!;
    const index = demo.students.indexOf(student);
    const variant = copies.includes(index) ? VARIANTS[0] : VARIANTS[index % VARIANTS.length];
    const source = path.resolve(process.cwd(), "../../fixtures/submissions/task-2", `${variant}.zip`);
    const name = `${student.code}__${variant}.zip`;
    const target = path.join(submissionDir(dir, t2.id, student.moodleUserId!, sub.versionHash!), name);
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(source, target);
    db.update(submissions).set({ files: [{ name, size: statSync(target).size, mime: "application/zip" }] }).where(eq(submissions.id, sub.id)).run();
  }
  return { versionId };
}

/** Submit a complete grade (first option everywhere) for a student of a prepared Task 2, as that student's grader. */
export function gradeForScreens(demo: DemoCourse, studentIndex: number): void {
  const db = e2eDb();
  const t2 = demo.tasks.t2.id;
  const student = demo.students[studentIndex];
  const alloc = db.select().from(allocations).where(and(eq(allocations.taskId, t2), eq(allocations.studentId, student.id))).get()!;
  const grader = db.select().from(users).where(eq(users.id, alloc.graderId)).get()!;
  const actor = { id: grader.id, role: grader.role };
  const versionId = getTaskRubricVersionId(db, t2)!;
  const rubric = getVersionForGrading(db, actor, versionId);
  const answers: Record<string, string | string[]> = {};
  for (const u of unitsOf(rubric)) {
    if (u.role === "grader_code" || u.role === "student_code") continue;
    if (u.options.length > 0) answers[u.key] = u.kind === "multi_choice" ? [u.options[0].label] : u.options[0].label;
    else if (u.required) answers[u.key] = u.role === "student_comment" ? "Clean package and correct topics. The publish rate is 1 Hz instead of 2 Hz (−1)." : "—";
  }
  saveGrade(db, actor, { taskId: t2, studentId: student.id, answers, rubricVersionId: versionId });
}

/**
 * Approve every current grade of a task the way the reviewing admin's Approve leaves them (final score and comment hash
 * at this moment) — for specs that exercise what comes after the review (Publish). The review flow itself has its own spec.
 */
export function approveTaskGrades(taskId: number, reviewerId: number): number {
  const db = e2eDb();
  const current = db.select().from(grades).where(and(eq(grades.taskId, taskId), eq(grades.isCurrent, true))).all();
  for (const g of current) markApproved(db, g.id, reviewerId);
  return current.length;
}

/**
 * An admin's connected Moodle access (S14), as Admin → Moodle connection would store it. The app's Moodle is faked,
 * so the token is synthetic. Needs ROSGRADER_SECRET_KEY = E2E_SECRET_KEY; undo with disconnectMoodle().
 */
export function connectMoodle(userId: number): void {
  process.env.ROSGRADER_SECRET_KEY = process.env.E2E_SECRET_KEY;
  const db = e2eDb();
  const user = db.select().from(users).where(eq(users.id, userId)).get()!;
  const now = new Date();
  const values = { encToken: encrypt("synthetic-moodle-token"), moodleUserId: user.moodleUserId ?? 8_000_000 + userId, username: user.username, connectedAt: now, lastOkAt: now, status: "ok" as const };
  db.insert(moodleConnections).values({ userId, ...values }).onConflictDoUpdate({ target: moodleConnections.userId, set: values }).run();
}

export function disconnectMoodle(userIds: number[]): void {
  e2eDb().delete(moodleConnections).where(inArray(moodleConnections.userId, userIds)).run();
}
