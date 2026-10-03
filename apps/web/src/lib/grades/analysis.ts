import { constants as fsConstants } from "node:fs";
import { copyFile, link, mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import path from "node:path";
import { and, desc, eq, ne } from "drizzle-orm";
import { assertStudentAccess } from "@/lib/allocation/access";
import { assertRotationConfirmed, assertRotationConfirmedToView } from "@/lib/allocation/drops";
import { audit } from "@/lib/audit";
import { type Actor, AccessDeniedError, DomainError } from "@/lib/auth/types";
import { CheckerError } from "@/lib/checker-client/client";
import { preparePeers } from "@/lib/checker-client/peers";
import { type CheckerReport, parseReport } from "@/lib/checker-client/report";
import type { Db } from "@/lib/db/db";
import { analysisRuns, students, submissions, tasks } from "@/lib/db/schema";
import { archiveSettled, type ArchiveTools, archiveViewState, findArchiveTools, OTHER_ARCHIVE, prepareArchiveView, viewSource } from "@/lib/files/archive-extract";
import { adoptLegacyNames } from "@/lib/files/legacy-names";
import { submissionDir, uniqueSafeNames } from "@/lib/files/paths";
import { serviceAccess } from "@/lib/moodle/access/service";
import type { MoodleClient } from "@/lib/moodle/client";
import { assertTaskWritable } from "@/lib/moodle/course-guard";
import { MoodleAuthError } from "@/lib/moodle/errors";
import { type FetchedSubmission, fetchSubmissionFiles } from "@/lib/moodle/files";
import { applyStudentCode, detectCodeFromPackageName, normalizeCode } from "@/lib/moodle/student-code";
import { versionHashOf } from "@/lib/moodle/sync";
import { listSubmission, type SubmissionSource } from "./submission-view";

export interface Analyser {
  analyse(req: { taskId: string; submissionPath: string; peerPaths: string[]; build?: boolean }): Promise<CheckerReport>;
}

export interface FilesDeps {
  db: Db;
  moodle: MoodleClient;
  dataDir: string;
  /** bsdtar for .rar / .7z; found on the host when omitted, null = not available. */
  archiveTools?: ArchiveTools | null;
  /** The course's Moodle access for downloads (default: `serviceAccess`). */
  access?: (courseId: number) => { token: string } | null;
}

export interface AnalysisDeps extends FilesDeps {
  checker: Analyser;
  now?: () => Date;
}

export type AnalysisState =
  | { state: "done"; runId: number; report: CheckerReport; cached: boolean }
  | { state: "running"; runId: number; startedAt: Date }
  | { state: "failed"; runId: number | null; message: string; reason?: AnalysisFailure }
  /** The files were downloaded, but the task has no check spec: nothing to analyse. */
  | { state: "no_spec" }
  | { state: "no_submission" };

export const ARCHIVE_PENDING_MESSAGE = "An archive in this submission could not be opened right now — the analysis runs again on the next open.";
export const ARCHIVE_UNAVAILABLE_MESSAGE = "Archive viewing isn't available on this server, so the analysis does not run on this submission's archive — an admin can install the archive tools.";

export const NO_SPEC_MESSAGE = "No automatic checks for this task yet — review the files and fill the sheet manually.";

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
    const dir = submissionDir(dataDir, taskId, moodleUserId, version);
    await adoptLegacyNames(dir, files);
    const file = path.join(dir, uniqueSafeNames([files[0].name])[0]);
    if ((await stat(file).catch(() => null))?.size !== files[0].size) continue;
    // a peer's .rar / .7z is compared through its view zip, when it was opened before
    const view = OTHER_ARCHIVE.test(files[0].name) ? await archiveViewState({ path: file }) : null;
    out.push({ studentId: sub.studentId, version, file: view?.state === "ready" ? view.viewPath : file });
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
  const tools = toolsOf(deps);
  const fail = (message: string, reason?: AnalysisFailure): AnalysisState => {
    deps.db
      .update(analysisRuns)
      .set({ status: "failed", report: { error: message }, finishedAt: (deps.now ?? (() => new Date()))() })
      .where(eq(analysisRuns.id, run.id))
      .run();
    return { state: "failed", runId: run.id, message, ...(reason ? { reason } : {}) };
  };

  // S18: download first (the files are shown either way), only then ask whether there is anything to check
  let fetched;
  try {
    fetched = await fetchOnce(deps, actor, sub.id, token ?? "");
  } catch (error) {
    if (error instanceof MoodleAuthError) return fail(MOODLE_AUTH_MESSAGE, "moodle_auth");
    return fail(`Could not fetch the submission from Moodle: ${error instanceof Error ? error.message : "unknown error"}`);
  }
  const archivesSettled = await prepareArchives(deps.dataDir, tools, fetched.files);
  if (!task.specId) {
    // not a failed run: once a spec is linked, the next open analyses on its own
    deps.db.delete(analysisRuns).where(eq(analysisRuns.id, run.id)).run();
    return { state: "no_spec" };
  }
  // an archive that is not opened yet (backing off, no tools, failed): no report on its unopened bytes — the next open
  // runs it again. Decided by the prepare step; the view is checked too, in case it changed in between.
  const view = archivesSettled ? await viewSource(fetched.files, tools) : null;
  if (!view || view.pending.length > 0 || view.unavailable || view.transient) {
    deps.db.delete(analysisRuns).where(eq(analysisRuns.id, run.id)).run();
    return { state: "failed", runId: null, message: tools ? ARCHIVE_PENDING_MESSAGE : ARCHIVE_UNAVAILABLE_MESSAGE };
  }
  // a .rar / .7z goes to the checker as its repacked view zip; several files go as a clean dir of the student's own
  // files (the version dir also holds `.rosgrader/` and download leftovers)
  let input: string | null = null;
  const started = Date.now();
  try {
    const submissionPath = view.source.files.length === 1 ? view.source.files[0].path : (input = await checkerInput(deps.dataDir, view.source.files));
    const peers = await preparePeers(deps.dataDir, taskId, await cachedPeers(deps.db, deps.dataDir, taskId, studentId));
    const report = await deps.checker.analyse({ taskId: task.specId, submissionPath, peerPaths: peers });
    const finishedAt = (deps.now ?? (() => new Date()))();
    deps.db
      .update(analysisRuns)
      .set({ status: "done", report, durations: { ...(report.durations ?? {}), total_s: (Date.now() - started) / 1000 }, finishedAt })
      .where(eq(analysisRuns.id, run.id))
      .run();
    audit(deps.db, { actorId: actor.id, action: "analysis.run", target: `task:${taskId}/student:${studentId}`, meta: { runId: run.id, force: !!opts.force, status: report.status } }, finishedAt);
    savePackageCode(deps.db, studentId, [normalizeCode(report.submission?.detected_student_code)], finishedAt);
    return { state: "done", runId: run.id, report, cached: false };
  } catch (error) {
    if (error instanceof CheckerError) return fail(error.message);
    // file-system or internal errors: logged here, not shown (they carry paths)
    console.error("analysis failed", { taskId, studentId, runId: run.id }, error);
    return fail("The analysis failed (internal error) — try Re-analyse, or tell an admin if it keeps failing");
  } finally {
    if (input) await rm(input, { recursive: true, force: true });
  }
}

/**
 * A fresh `DATA_DIR/tmp/checker-*` dir holding only the submission's files (hard links; copies only across devices),
 * so the checker never sees `.rosgrader/` or download leftovers. A .rar / .7z is included as its view zip under
 * `<file>.zip`. The checker analyses a dir in place and does not open archives inside it: a multi-file submission is
 * checked on its loose files, as before. Names are made unique first (case-insensitive) — a student's own
 * `solution.rar.zip` next to `solution.rar` gets its own name, and nothing is ever written over an existing file.
 * The dir is removed again if building it fails.
 */
export async function checkerInput(dataDir: string, files: { name: string; path: string; zip?: boolean }[]): Promise<string> {
  const root = path.join(dataDir, "tmp");
  await mkdir(root, { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(path.join(root, "checker-"));
  // the student's own names first: a view never takes the name of a file they handed in
  const isView = (f: (typeof files)[number]) => Boolean(f.zip) && !/\.zip$/i.test(f.name);
  const order = [...files.keys()].sort((a, b) => Number(isView(files[a])) - Number(isView(files[b])));
  const unique = uniqueSafeNames(order.map((i) => (isView(files[i]) ? `${files[i].name}.zip` : files[i].name)));
  const names: string[] = [];
  order.forEach((i, k) => (names[i] = unique[k]));
  try {
    for (const [i, f] of files.entries()) {
      const target = path.join(dir, names[i]);
      await link(f.path, target).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EXDEV" && error.code !== "EPERM") throw error;
        return copyFile(f.path, target, fsConstants.COPYFILE_EXCL);
      });
    }
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
  return dir;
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
  await adoptLegacyNames(dir, files);
  const names = uniqueSafeNames(files.map((f) => f.name));
  const out: { name: string; path: string }[] = [];
  for (const [i, f] of files.entries()) {
    const p = path.join(dir, names[i]);
    if ((await stat(p).catch(() => null))?.size !== f.size) return null;
    out.push({ name: names[i], path: p });
  }
  return { version, files: out };
}

const toolsOf = (deps: FilesDeps): ArchiveTools | null => (deps.archiveTools === undefined ? findArchiveTools() : deps.archiveTools);

/**
 * One download per submission at a time: opening a student starts the file download and the analysis together,
 * and both would otherwise download the same files twice and race to rename them into place.
 */
const inflight = new Map<string, Promise<FetchedSubmission>>();

function fetchOnce(deps: FilesDeps, actor: Actor, submissionId: number, token: string): Promise<FetchedSubmission> {
  const key = `${deps.dataDir}\0${submissionId}`;
  const running = inflight.get(key);
  if (running) return running;
  const p = fetchSubmissionFiles({ db: deps.db, moodle: deps.moodle, dataDir: deps.dataDir }, actor, submissionId, token).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/**
 * Repack every cached .rar / .7z into its view zip (once); a failure leaves the original downloadable. True when every
 * archive is settled (a view, or a refusal for good), from these results — not from a later look at the back-off clock.
 */
async function prepareArchives(dataDir: string, tools: ArchiveTools | null, files: { name: string; path: string }[]): Promise<boolean> {
  let settled = true;
  for (const f of files.filter((x) => OTHER_ARCHIVE.test(x.name))) {
    try {
      if (!archiveSettled(await prepareArchiveView(f, { dataDir, tools }))) settled = false;
    } catch (error) {
      settled = false;
      console.error("archive view failed", error instanceof Error ? error.name : "unknown");
    }
  }
  return settled;
}

/**
 * The package's own code (the weakest source; S19's rules decide, including reclaims): the first candidate that holds
 * one. Automatic, so no actor.
 */
function savePackageCode(db: Db, studentId: number, candidates: (string | null | undefined)[], now: Date = new Date()): void {
  const code = candidates.find((c): c is string => Boolean(c));
  if (code) db.transaction((tx) => applyStudentCode(tx, studentId, { package: code }, { actorId: null, now }));
}

/** Codes named by each file's single root folder (`ias0220_900001/…`), then by the file names. */
async function packageCandidates(source: SubmissionSource): Promise<(string | null)[]> {
  const roots: (string | null)[] = [];
  for (const f of source.files) {
    const tree = await listSubmission({ files: [f] }).catch(() => []);
    const tops = new Set(tree.filter((e) => e.path.includes("/")).map((e) => e.path.split("/")[0]));
    if (tops.size === 1) roots.push(detectCodeFromPackageName([...tops][0]));
  }
  return [...roots, ...source.files.map((f) => detectCodeFromPackageName(f.name))];
}

export type FilesState =
  | { state: "ready"; notes: string[] }
  | { state: "no_submission" }
  | { state: "failed"; message: string; reason?: AnalysisFailure };

/**
 * S18 "files on open": download the student's current files when the review page opens — whether or not the task
 * has a spec or the checker is up — and repack .rar / .7z for the viewer. Same rights as the review page: admins
 * (also `?view=1` / `?review=1`, which never mark anything opened), the allocated grader once a rotation repeat is
 * confirmed; a grader's read-only history sees only files already cached. Uses the course's service access.
 */
export async function ensureSubmissionFiles(deps: FilesDeps, actor: Actor, taskId: number, studentId: number): Promise<FilesState> {
  const access = assertStudentAccess(deps.db, actor, taskId, studentId);
  assertRotationConfirmedToView(deps.db, access, taskId, studentId);
  const row = deps.db
    .select({ sub: submissions, courseId: tasks.courseId })
    .from(submissions)
    .innerJoin(tasks, eq(tasks.id, submissions.taskId))
    .where(and(eq(submissions.taskId, taskId), eq(submissions.studentId, studentId)))
    .get();
  if (!row || row.sub.status === "new" || !(row.sub.files?.length ?? 0)) return { state: "no_submission" };
  const readOnly = access.via === "history";
  let cached = await cachedSubmission(deps.db, deps.dataDir, taskId, studentId);
  if (!cached) {
    if (readOnly) throw new DomainError("read_only", "Earlier grades are read-only — only files that were already downloaded are shown");
    const token = row.courseId ? (deps.access ?? ((id) => serviceAccess(deps.db, id)))(row.courseId)?.token : null;
    if (!token) return { state: "failed", message: NO_MOODLE_ACCESS_MESSAGE, reason: "no_moodle_access" };
    try {
      await fetchOnce(deps, actor, row.sub.id, token);
    } catch (error) {
      if (error instanceof MoodleAuthError) return { state: "failed", message: MOODLE_AUTH_MESSAGE, reason: "moodle_auth" };
      if (error instanceof AccessDeniedError) throw error;
      return { state: "failed", message: `Could not fetch the submission from Moodle: ${error instanceof Error ? error.message : "unknown error"}` };
    }
    cached = await cachedSubmission(deps.db, deps.dataDir, taskId, studentId);
    if (!cached) return { state: "failed", message: "Could not fetch the submission from Moodle: the files did not arrive complete" };
  }
  const tools = toolsOf(deps);
  if (!readOnly) await prepareArchives(deps.dataDir, tools, cached.files);
  const view = await viewSource(cached.files, tools);
  if (!readOnly) savePackageCode(deps.db, studentId, await packageCandidates(view.source));
  return { state: "ready", notes: view.notes };
}

/**
 * The cached submission as the viewer reads it: a .rar / .7z is replaced by its view zip once one exists. The
 * "Download original" route keeps using `cachedSubmission` (the student's own file).
 */
export async function viewableSubmission(
  db: Reader,
  dataDir: string,
  taskId: number,
  studentId: number,
  tools: ArchiveTools | null = findArchiveTools(),
): Promise<(Awaited<ReturnType<typeof viewSource>> & { version: string }) | null> {
  const cached = await cachedSubmission(db, dataDir, taskId, studentId);
  return cached ? { ...(await viewSource(cached.files, tools)), version: cached.version } : null;
}
