import { eq } from "drizzle-orm";
import { getDb, type Db } from "@/lib/db/db";
import { courses } from "@/lib/db/schema";
import { refreshLatePenalties } from "@/lib/grades/adjustments";
import { ensureMailWorker, kickMailWorker } from "@/lib/mail/worker";
import { markAccessExpired, markAccessOk } from "@/lib/moodle/access/connections";
import { serviceAccess } from "@/lib/moodle/access/service";
import { type MoodleClient, moodleClientFromEnv } from "@/lib/moodle/client";
import { MoodleAuthError } from "@/lib/moodle/errors";
import { seniorAdminId } from "@/lib/auth/admin-rules";
import { importMoodleGradeHistory } from "@/lib/moodle/grade-history";
import { syncCourseIfStale } from "@/lib/moodle/sync";
import { refreshDueReferences } from "@/lib/reference/store";
import { type DistributionCheckResult, runDistributionChecks } from "./auto";

/**
 * S37: every 15 minutes, refresh each active course from Moodle (with the course's service access; reads only) and
 * then run the distribution checks (lib/allocation/auto.ts). Without this, Moodle is read only when someone opens a
 * queue, and automatic distribution would wait for a visitor. Started at server boot (src/instrumentation.ts) and with
 * the other background work on the first page view.
 */
const TICK_MS = 15 * 60 * 1000;
const FIRST_TICK_MS = 60 * 1000;
/** A course read by a queue view within this window is not read again. */
const SYNC_MAX_AGE_MS = 10 * 60 * 1000;
const SYNC_TIMEOUT_MS = 60 * 1000;
/** S39: Moodle's grades (the points of work graded outside the app, e.g. Excel Done marks) are read this often. */
const GRADES_EVERY_MS = 60 * 60 * 1000;
const gradesReadAt = new Map<number, number>();

type Env = Record<string, string | undefined>;

export interface PassDeps {
  /** Bring one course up to date with Moodle; failures are the caller's to log. */
  refresh: (db: Db, courseId: number) => Promise<void>;
}

async function refreshFromMoodle(db: Db, courseId: number): Promise<void> {
  if (!process.env.MOODLE_URL) return;
  const access = serviceAccess(db, courseId);
  if (!access) return;
  try {
    const result = await withTimeout(syncCourseIfStale({ db, moodle: moodleClientFromEnv() }, courseId, access.token, SYNC_MAX_AGE_MS));
    if (result) {
      markAccessOk(db, access.userId);
      refreshLatePenalties(db, courseId);
    }
    await withTimeout(pullMoodleGrades(db, courseId, access.token, moodleClientFromEnv()));
  } catch (error) {
    // Moodle refused the key: stop using it (this alerts the admins, as a refused queue sync does)
    if (error instanceof MoodleAuthError) markAccessExpired(db, access.userId);
    throw error;
  }
}

/** A Moodle call that never answers must not hold the pass (and every later pass) forever. */
async function withTimeout<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Moodle did not answer within ${SYNC_TIMEOUT_MS / 1000} s`)), SYNC_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Hourly per course: Moodle's grades into the grade history, on the senior admin's authority (read-only). Only a
 * successful read starts the hour, so a failed one is tried again on the next pass. Returns whether it read.
 */
export async function pullMoodleGrades(db: Db, courseId: number, token: string, moodle: MoodleClient, now: Date = new Date()): Promise<boolean> {
  if (now.getTime() - (gradesReadAt.get(courseId) ?? -Infinity) < GRADES_EVERY_MS) return false;
  const admin = seniorAdminId(db);
  if (admin === null) return false;
  await importMoodleGradeHistory({ db, moodle }, { id: admin, role: "admin" }, courseId, token, now, { automatic: true });
  gradesReadAt.set(courseId, now.getTime());
  return true;
}

/** Tests only. */
export function resetMoodleGradePulls(): void {
  gradesReadAt.clear();
}

/** One pass: Moodle first (course by course; a failure only skips that course's refresh), then the checks. */
export async function distributionPass(db: Db, deps: PassDeps = { refresh: refreshFromMoodle }, now: () => Date = () => new Date()): Promise<DistributionCheckResult> {
  const active = db.select({ id: courses.id }).from(courses).where(eq(courses.status, "active")).all();
  for (const course of active) {
    try {
      await deps.refresh(db, course.id);
    } catch (error) {
      console.error(`[distribution] Moodle refresh of course ${course.id} failed:`, error instanceof Error ? error.message : "unknown error");
    }
  }
  return runDistributionChecks(db, now());
}

const globalForPass = globalThis as unknown as { rosgraderDistribution?: { timer: ReturnType<typeof setInterval>; running: boolean } };

async function tick(): Promise<void> {
  const state = globalForPass.rosgraderDistribution;
  if (!state || state.running) return;
  state.running = true;
  try {
    const result = await distributionPass(getDb());
    if (result.assigned > 0) console.info(`[distribution] ${result.assigned} student(s) assigned automatically`);
    // mails queued by the pass (and Moodle access alerts) go out now, not on the next mail tick
    kickMailWorker();
    // S41: each course's reference solutions, once a day (a failure is recorded on the course and logged); after the
    // mails, so a slow GitHub never holds them up
    await refreshDueReferences(getDb());
  } catch (error) {
    console.error("[distribution] pass failed:", error instanceof Error ? error.message : "unknown error");
  } finally {
    state.running = false;
  }
}

/**
 * Every 15 minutes, first a minute after start; also keeps the mail worker running so its messages go out without a
 * page view. Returns whether it started. ROSGRADER_DISTRIBUTION_SCHEDULE=0 turns it off (the e2e run).
 */
export function ensureDistributionScheduler(env: Env = process.env): boolean {
  if (globalForPass.rosgraderDistribution || env.ROSGRADER_DISTRIBUTION_SCHEDULE === "0") return false;
  const timer = setInterval(() => void tick(), TICK_MS);
  timer.unref?.();
  globalForPass.rosgraderDistribution = { timer, running: false };
  setTimeout(() => void tick(), FIRST_TICK_MS).unref?.();
  ensureMailWorker();
  return true;
}

/** Tests only. */
export function stopDistributionScheduler(): void {
  const state = globalForPass.rosgraderDistribution;
  if (state) clearInterval(state.timer);
  globalForPass.rosgraderDistribution = undefined;
}
