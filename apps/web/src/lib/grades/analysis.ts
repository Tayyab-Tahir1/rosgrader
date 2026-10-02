import { stat } from "node:fs/promises";
import path from "node:path";
import { and, desc, eq, ne } from "drizzle-orm";
import { assertStudentAccess } from "@/lib/allocation/access";
import { assertRotationConfirmed } from "@/lib/allocation/drops";
import { audit } from "@/lib/audit";
import { type Actor, DomainError } from "@/lib/auth/types";
import { CheckerError } from "@/lib/checker-client/client";
import { preparePeers } from "@/lib/checker-client/peers";
import { type CheckerReport, parseReport } from "@/lib/checker-client/report";
import type { Db } from "@/lib/db/db";
import { analysisRuns, students, submissions, tasks } from "@/lib/db/schema";
import { submissionDir, uniqueSafeNames } from "@/lib/files/paths";
import type { MoodleClient } from "@/lib/moodle/client";
import { assertTaskWritable } from "@/lib/moodle/course-guard";
import { MoodleAuthError } from "@/lib/moodle/errors";
import { fetchSubmissionFiles } from "@/lib/moodle/files";
import { versionHashOf } from "@/lib/moodle/sync";

export interface Analyser {
  analyse(req: { taskId: string; submissionPath: string; peerPaths: string[]; build?: boolean }): Promise<CheckerReport>;
}

export interface AnalysisDeps {
  db: Db;
  moodle: MoodleClient;
  checker: Analyser;
  dataDir: string;
  now?: () => Date;
}

export type AnalysisState =
  | { state: "done"; runId: number; report: CheckerReport; cached: boolean }
  | { state: "running"; runId: number; startedAt: Date }
  | { state: "failed"; runId: number | null; message: string; reason?: AnalysisFailure }
  | { state: "no_submission" };

/** Why an analysis could not fetch files: no Moodle access at all, or Moodle refused the access used (expired). */
export type AnalysisFailure = "no_moodle_access" | "moodle_auth";

export const NO_MOODLE_ACCESS_MESSAGE =
  "Waiting for an admin to connect Moodle — this submission's files haven't been downloaded yet. Analyse again once Moodle is connected.";
export const MOODLE_AUTH_MESSAGE = "Moodle access is missing or expired — an admin must reconnect it (Admin → Moodle connection).";

/** A run still "running" after this long is considered dead (the checker stops at 180 s). */
const STALE_RUN_MS = 5 * 60_000;

type Reader = Pick<Db, "select">;

/** The cached analysis of the student's current submission version, without running anything. */
export function currentAnalysis(db: Reader, taskId: number, studentId: number, now = new Date()): AnalysisState {
  const sub = db.select().from(submissions).where(and(eq(submissions.taskId, taskId), eq(submissions.studentId, studentId))).get();
  if (!sub || sub.status === "new" || !(sub.files?.length ?? 0)) return { state: "no_submission" };
  const version = sub.versionHash ?? versionHashOf(sub.files ?? [], sub.timemodified);
  const run = db
    .select()
    .from(analysisRuns)
    .where(and(eq(analysisRuns.submissionId, sub.id), eq(analysisRuns.versionHash, version)))
    .orderBy(desc(analysisRuns.id))
    .get();
  if (!run) return { state: "failed", runId: null, message: "not analysed yet" };
  if (run.status === "done") {
    const report = parseReport(run.report);
    return report ? { state: "done", runId: run.id, report, cached: true } : { state: "failed", runId: run.id, message: "The stored report is unreadable" };
  }
  if ((run.status === "running" || run.status === "queued") && now.getTime() - run.startedAt.getTime() < STALE_RUN_MS) {
    return { state: "running", runId: run.id, startedAt: run.startedAt };
  }
  const err = (run.report as { error?: unknown } | null)?.error;
  return { state: "failed", runId: run.id, message: typeof err === "string" ? err : "The analysis did not finish" };
}

/** Cached peer archives of the same task (only students whose files were already downloaded — nothing new). */
async function cachedPeers(db: Reader, dataDir: string, taskId: number, exceptStudentId: number) {
  const rows = db
    .select({ sub: submissions, moodleUserId: students.moodleUserId })
    .from(submissions)
    .innerJoin(students, eq(students.id, submissions.studentId))
    .where(and(eq(submissions.taskId, taskId), ne(submissions.studentId, exceptStudentId)))
    .all();
  const out: { studentId: number; version: string; file: string }[] = [];
  for (const { sub, moodleUserId } of rows) {
    const files = sub.files ?? [];
    if (moodleUserId === null || files.length !== 1 || sub.status === "new" || sub.stale) continue;
    const version = sub.versionHash ?? versionHashOf(files, sub.timemodified);
    const file = path.join(submissionDir(dataDir, taskId, moodleUserId, version), uniqueSafeNames([files[0].name])[0]);
    if ((await stat(file).catch(() => null))?.size === files[0].size) out.push({ studentId: sub.studentId, version, file });
  }
  return out;
}

/**
 * PLAN §3 "Autonomy trigger": analysis runs only when a grader opens a student, once per submission version
 * (cached in `analysis_runs`), or again on "Re-analyse". Files are fetched through S2 with the actor's rights
 * (allocated grader or admin) and the course's Moodle access (`token`, null/empty when nobody connected Moodle: then only
 * already-cached files can be analysed); peers are the task's already-cached submissions.
 */
export async function ensureAnalysis(
  deps: AnalysisDeps,
  actor: Actor,
  taskId: number,
  studentId: number,
  token: string | null,
  opts: { force?: boolean } = {},
): Promise<AnalysisState> {
  const now = (deps.now ?? (() => new Date()))();
  const access = assertStudentAccess(deps.db, actor, taskId, studentId);
  if (access.via === "history") throw new DomainError("read_only", "Earlier grades are read-only; nothing is analysed");
  assertTaskWritable(deps.db, taskId);
  assertRotationConfirmed(deps.db, access.user.id, taskId, studentId);
  const current = currentAnalysis(deps.db, taskId, studentId, now);
  if (current.state === "no_submission" || current.state === "running") return current;
  if (current.state === "done" && !opts.force) return current;

  if (!token && !(await cachedSubmission(deps.db, deps.dataDir, taskId, studentId))) {
    return { state: "failed", runId: null, message: NO_MOODLE_ACCESS_MESSAGE, reason: "no_moodle_access" };
  }

  const task = deps.db.select().from(tasks).where(eq(tasks.id, taskId)).get()!;
  const sub = deps.db.select().from(submissions).where(and(eq(submissions.taskId, taskId), eq(submissions.studentId, studentId))).get()!;
  const version = sub.versionHash ?? versionHashOf(sub.files ?? [], sub.timemodified);
  const run = deps.db.insert(analysisRuns).values({ submissionId: sub.id, versionHash: version, status: "running", startedAt: now }).returning().get();
  const fail = (message: string, reason?: AnalysisFailure): AnalysisState => {
    deps.db
      .update(analysisRuns)
      .set({ status: "failed", report: { error: message }, finishedAt: (deps.now ?? (() => new Date()))() })
      .where(eq(analysisRuns.id, run.id))
      .run();
    return { state: "failed", runId: run.id, message, ...(reason ? { reason } : {}) };
  };
  if (!task.specId) return fail("This task has no check spec linked yet (admin: Tasks → Configure).");

  let fetched;
  try {
    fetched = await fetchSubmissionFiles({ db: deps.db, moodle: deps.moodle, dataDir: deps.dataDir }, actor, sub.id, token ?? "");
  } catch (error) {
    if (error instanceof MoodleAuthError) return fail(MOODLE_AUTH_MESSAGE, "moodle_auth");
    return fail(`Could not fetch the submission from Moodle: ${error instanceof Error ? error.message : "unknown error"}`);
  }
  const submissionPath = fetched.files.length === 1 ? fetched.files[0].path : fetched.dir;
  const started = Date.now();
  try {
    const peers = await preparePeers(deps.dataDir, taskId, await cachedPeers(deps.db, deps.dataDir, taskId, studentId));
    const report = await deps.checker.analyse({ taskId: task.specId, submissionPath, peerPaths: peers });
    const finishedAt = (deps.now ?? (() => new Date()))();
    deps.db
      .update(analysisRuns)
      .set({ status: "done", report, durations: { ...(report.durations ?? {}), total_s: (Date.now() - started) / 1000 }, finishedAt })
      .where(eq(analysisRuns.id, run.id))
      .run();
    audit(deps.db, { actorId: actor.id, action: "analysis.run", target: `task:${taskId}/student:${studentId}`, meta: { runId: run.id, force: !!opts.force, status: report.status } }, finishedAt);
    return { state: "done", runId: run.id, report, cached: false };
  } catch (error) {
    if (error instanceof CheckerError) return fail(error.message);
    // file-system or internal errors: logged here, not shown (they carry paths)
    console.error("analysis failed", { taskId, studentId, runId: run.id }, error);
    return fail("The analysis failed (internal error) — try Re-analyse, or tell an admin if it keeps failing");
  }
}

/** The student's current submission files if they are completely cached (the review opened them before). */
export async function cachedSubmission(
  db: Reader,
  dataDir: string,
  taskId: number,
  studentId: number,
): Promise<{ version: string; files: { name: string; path: string }[] } | null> {
  const row = db
    .select({ sub: submissions, moodleUserId: students.moodleUserId })
    .from(submissions)
    .innerJoin(students, eq(students.id, submissions.studentId))
    .where(and(eq(submissions.taskId, taskId), eq(submissions.studentId, studentId)))
    .get();
  const files = row?.sub.files ?? [];
  if (!row || row.moodleUserId === null || files.length === 0) return null;
  const version = row.sub.versionHash ?? versionHashOf(files, row.sub.timemodified);
  const dir = submissionDir(dataDir, taskId, row.moodleUserId, version);
  const names = uniqueSafeNames(files.map((f) => f.name));
  const out: { name: string; path: string }[] = [];
  for (const [i, f] of files.entries()) {
    const p = path.join(dir, names[i]);
    if ((await stat(p).catch(() => null))?.size !== f.size) return null;
    out.push({ name: names[i], path: p });
  }
  return { version, files: out };
}
