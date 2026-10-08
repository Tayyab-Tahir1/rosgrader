import { createHash } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { assertAdmin } from "@/lib/auth/authorize";
import { type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { courses, referenceFiles, referenceSources, tasks } from "@/lib/db/schema";
import { decrypt, encrypt } from "@/lib/crypto";
import { type FetchLike, parseGithubUrl, readFiles, readTree } from "./github";
import { matchReferenceFiles } from "./match";

/**
 * S41: a course's reference (model) solutions, kept in the database from a public GitHub repository. The AI check
 * reads the files that match a task to choose sheet options; graders never see them here. A course without its own
 * setting uses the IAS0220 repository.
 */
export const DEFAULT_REFERENCE_URL = "https://github.com/Centre-for-Biorobotics/ias0220_mujoco";
/** The repository is checked this often (one GitHub request when nothing changed). */
export const REFERENCE_CHECK_EVERY_MS = 24 * 60 * 60 * 1000;
/** A failed check is tried again this much later, not a day later. */
export const REFERENCE_RETRY_AFTER_MS = 60 * 60 * 1000;

export interface ReferenceStatus {
  url: string;
  /** False when the admin cleared the link: no reference for this course. */
  enabled: boolean;
  fetchedAt: Date | null;
  checkedAt: Date | null;
  error: string | null;
  failedAt: Date | null;
  fileCount: number;
  /** Files left out by the size caps. */
  skipped: number;
  /** S42: an access token is saved (it is never shown again). */
  hasToken: boolean;
}

export function referenceStatus(db: Pick<Db, "select">, courseId: number): ReferenceStatus {
  const row = db.select().from(referenceSources).where(eq(referenceSources.courseId, courseId)).get();
  const url = row ? row.url : DEFAULT_REFERENCE_URL;
  return {
    url,
    enabled: url !== "",
    fetchedAt: row?.fetchedAt ?? null,
    checkedAt: row?.checkedAt ?? null,
    error: row?.error ?? null,
    failedAt: row?.failedAt ?? null,
    fileCount: row?.fileCount ?? 0,
    skipped: row?.skipped ?? 0,
    hasToken: Boolean(row?.tokenEnc),
  };
}

const CLEARED = { treeSha: null, checkedAt: null, error: null, failedAt: null, fileCount: 0, skipped: 0, fetchedAt: null } as const;

/** Set (or clear, with "") a course's repository link. A new link is downloaded on the next check, or "Refresh now". */
export function setReferenceUrl(db: Db, actor: Actor, courseId: number, input: string, now: Date = new Date()): void {
  const url = input.trim();
  if (url) parseGithubUrl(url);
  db.transaction((tx) => {
    const admin = assertAdmin(tx, actor);
    if (!tx.select({ id: courses.id }).from(courses).where(eq(courses.id, courseId)).get()) throw new DomainError("course_not_found", "Course not found");
    const before = referenceStatus(tx, courseId);
    if (before.url === url && tx.select().from(referenceSources).where(eq(referenceSources.courseId, courseId)).get()) return;
    // S42: turning the reference off, or a repository of another owner, forgets the token; the same owner keeps it
    const sameOwner = url !== "" && before.url !== "" && parseGithubUrl(url).owner.toLowerCase() === parseGithubUrl(before.url).owner.toLowerCase();
    const set = sameOwner ? { url, ...CLEARED } : { url, ...CLEARED, tokenEnc: null };
    tx.insert(referenceSources).values({ courseId, ...set }).onConflictDoUpdate({ target: referenceSources.courseId, set }).run();
    tx.delete(referenceFiles).where(eq(referenceFiles.courseId, courseId)).run();
    audit(tx, { actorId: admin.id, action: "reference.set", target: `course:${courseId}`, meta: { url } }, now);
  });
}

/**
 * GitHub's token formats: fine-grained (`github_pat_…`) and classic (`ghp_…`); anything else is refused before it is
 * stored, so a pasted password or note never reaches the database.
 */
const GITHUB_TOKEN = /^(github_pat_[A-Za-z0-9_]{20,255}|gh[pousr]_[A-Za-z0-9]{30,255})$/;

/**
 * S42: save (or, with null, remove) the read-only access token for a course's private repository, encrypted. The next
 * check runs at once (the 15-minute pass, or Refresh now); a token is never shown again or written to the audit log.
 */
export function setReferenceToken(db: Db, actor: Actor, courseId: number, input: string | null, now: Date = new Date()): void {
  const token = input === null ? null : input.trim();
  if (token !== null && !GITHUB_TOKEN.test(token)) throw new DomainError("bad_reference_token", "That isn't a GitHub access token — paste the token that starts with github_pat_ (or ghp_).");
  db.transaction((tx) => {
    const admin = assertAdmin(tx, actor);
    if (!tx.select({ id: courses.id }).from(courses).where(eq(courses.id, courseId)).get()) throw new DomainError("course_not_found", "Course not found");
    const { url } = referenceStatus(tx, courseId);
    const set = { tokenEnc: token === null ? null : encrypt(token), checkedAt: null, failedAt: null, error: null };
    tx.insert(referenceSources).values({ courseId, url, ...set }).onConflictDoUpdate({ target: referenceSources.courseId, set }).run();
    audit(tx, { actorId: admin.id, action: "reference.token", target: `course:${courseId}`, meta: { saved: token !== null } }, now);
  });
}

/** The course's saved token, or null; one that can't be decrypted (the secret key changed) is reported, not used. */
function savedToken(db: Pick<Db, "select">, courseId: number): string | null {
  const row = db.select({ tokenEnc: referenceSources.tokenEnc }).from(referenceSources).where(eq(referenceSources.courseId, courseId)).get();
  if (!row?.tokenEnc) return null;
  try {
    return decrypt(row.tokenEnc);
  } catch {
    throw new DomainError("reference_token_unreadable", "The saved access token can't be read any more (the server's secret key changed) — save it again.");
  }
}

/** Whether the course's repository is due a check: daily, or an hour after a failed one. */
export function referenceDue(status: ReferenceStatus, now: Date): boolean {
  if (!status.enabled) return false;
  if (status.failedAt && now.getTime() - status.failedAt.getTime() < REFERENCE_RETRY_AFTER_MS) return false;
  return status.checkedAt === null || now.getTime() - status.checkedAt.getTime() >= REFERENCE_CHECK_EVERY_MS;
}

export interface RefreshOutcome {
  changed: boolean;
  fileCount: number;
}

type RefreshDeps = { fetch?: FetchLike; env?: Record<string, string | undefined> };

/**
 * One check per course and link at a time: "Refresh now" during the daily pass shares the running check — unless the
 * link changed since it started (that check is discarded, so a new one starts for the new link).
 */
const inFlight = new Map<string, Promise<RefreshOutcome>>();

/** What a check reads with: the link and the saved token (S42). A check whose setup changed meanwhile is discarded. */
function setupOf(db: Pick<Db, "select">, courseId: number): string {
  const row = db.select({ tokenEnc: referenceSources.tokenEnc }).from(referenceSources).where(eq(referenceSources.courseId, courseId)).get();
  const token = row?.tokenEnc ? createHash("sha256").update(row.tokenEnc).digest("hex") : "";
  return `${referenceStatus(db, courseId).url}\n${token}`;
}

/**
 * Check the course's repository and, when its tree changed, replace the stored files. A failure is recorded (and
 * thrown) but the earlier files stay in use. If the admin changes the link or the token while the check runs, nothing
 * is stored.
 */
export function refreshReference(db: Db, courseId: number, deps: RefreshDeps = {}, now: Date = new Date()): Promise<RefreshOutcome> {
  const key = `${courseId}\n${setupOf(db, courseId)}`;
  const running = inFlight.get(key);
  if (running) return running;
  const check = runCheck(db, courseId, deps, now).finally(() => inFlight.delete(key));
  inFlight.set(key, check);
  return check;
}

async function runCheck(db: Db, courseId: number, deps: RefreshDeps, now: Date): Promise<RefreshOutcome> {
  if (!db.select({ id: courses.id }).from(courses).where(eq(courses.id, courseId)).get()) throw new DomainError("course_not_found", "Course not found");
  const status = referenceStatus(db, courseId);
  if (!status.enabled) throw new DomainError("reference_off", "This course has no reference repository.");
  const row = db.select().from(referenceSources).where(eq(referenceSources.courseId, courseId)).get();
  const setup = setupOf(db, courseId);
  const changedMeanwhile = () => new DomainError("reference_changed", "The repository link or access token changed during the check — refresh again.");
  /** Write the check's result only while the link and token are still the ones that were read. */
  const record = (set: Partial<typeof referenceSources.$inferInsert>, files?: { path: string; text: string }[]) =>
    db.transaction((tx) => {
      if (setupOf(tx, courseId) !== setup) throw changedMeanwhile();
      if (files) {
        tx.delete(referenceFiles).where(eq(referenceFiles.courseId, courseId)).run();
        for (const f of files) tx.insert(referenceFiles).values({ courseId, path: f.path, text: f.text }).run();
      }
      tx.insert(referenceSources)
        .values({ courseId, url: status.url, ...set })
        .onConflictDoUpdate({ target: referenceSources.courseId, set: { url: status.url, ...set } })
        .run();
    });
  try {
    const ref = parseGithubUrl(status.url);
    const token = savedToken(db, courseId);
    const snapshot = await readTree(ref, { ...deps, token });
    if (row?.treeSha === snapshot.treeSha) {
      record({ checkedAt: now, error: null, failedAt: null });
      return { changed: false, fileCount: row.fileCount };
    }
    const { files, skipped } = await readFiles(ref, snapshot, { ...deps, token });
    record({ treeSha: snapshot.treeSha, fetchedAt: now, checkedAt: now, error: null, failedAt: null, fileCount: files.length, skipped }, files);
    return { changed: true, fileCount: files.length };
  } catch (error) {
    if (error instanceof DomainError && error.code === "reference_changed") throw error;
    const message = error instanceof DomainError ? error.message : `The repository could not be read (${error instanceof Error ? error.message : "unknown error"}).`;
    try {
      // checkedAt stays: the next pass tries again an hour from now (referenceDue), not a day
      record({ error: message, failedAt: now });
    } catch (recordError) {
      if (!(recordError instanceof DomainError)) throw recordError;
    }
    throw error instanceof DomainError ? error : new DomainError("reference_unavailable", message);
  }
}

/** Every stored file path of the course's reference, sorted. */
export function referencePaths(db: Pick<Db, "select">, courseId: number): string[] {
  return db
    .select({ path: referenceFiles.path })
    .from(referenceFiles)
    .where(eq(referenceFiles.courseId, courseId))
    .all()
    .map((r) => r.path)
    .sort();
}

export interface TaskReference {
  /** The files the AI reads for this task. */
  paths: string[];
  /** True while the task uses the automatic match (no admin choice). */
  automatic: boolean;
  /** Every file of the course's reference, to choose from. */
  all: string[];
}

export function taskReference(db: Pick<Db, "select">, taskId: number): TaskReference {
  const task = db.select({ courseId: tasks.courseId, title: tasks.title, chosen: tasks.referencePaths }).from(tasks).where(eq(tasks.id, taskId)).get();
  if (!task?.courseId || !referenceStatus(db, task.courseId).enabled) return { paths: [], automatic: true, all: [] };
  const all = referencePaths(db, task.courseId);
  if (task.chosen) return { paths: task.chosen.filter((p) => all.includes(p)), automatic: false, all };
  return { paths: matchReferenceFiles(all, task.title), automatic: true, all };
}

/** An admin's choice of reference files for a task; null goes back to the automatic match. */
export function setTaskReferencePaths(db: Db, actor: Actor, taskId: number, paths: readonly string[] | null, now: Date = new Date()): void {
  db.transaction((tx) => {
    const admin = assertAdmin(tx, actor);
    const task = tx.select({ courseId: tasks.courseId }).from(tasks).where(eq(tasks.id, taskId)).get();
    if (!task?.courseId) throw new DomainError("task_not_found", "Task not found");
    const known = new Set(referencePaths(tx, task.courseId));
    const chosen = paths === null ? null : [...new Set(paths)].filter((p) => known.has(p)).sort();
    tx.update(tasks).set({ referencePaths: chosen }).where(eq(tasks.id, taskId)).run();
    audit(tx, { actorId: admin.id, action: "task.reference_files", target: `task:${taskId}`, meta: { paths: chosen } }, now);
  });
}

/** The task's reference files with their text, for the AI. */
export function referenceTextsForTask(db: Pick<Db, "select">, taskId: number): { path: string; text: string }[] {
  const task = db.select({ courseId: tasks.courseId }).from(tasks).where(eq(tasks.id, taskId)).get();
  const { paths } = taskReference(db, taskId);
  if (!task?.courseId || paths.length === 0) return [];
  return db
    .select({ path: referenceFiles.path, text: referenceFiles.text })
    .from(referenceFiles)
    .where(and(eq(referenceFiles.courseId, task.courseId), inArray(referenceFiles.path, paths)))
    .all()
    .sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * The daily check, from the 15-minute background pass: every active course whose repository is due. One course's
 * failure (recorded on it) doesn't stop the others. Returns how many courses got new files.
 */
export async function refreshDueReferences(db: Db, deps: RefreshDeps = {}, now: Date = new Date()): Promise<number> {
  let changed = 0;
  for (const course of db.select({ id: courses.id }).from(courses).where(eq(courses.status, "active")).all()) {
    if (!referenceDue(referenceStatus(db, course.id), now)) continue;
    try {
      if ((await refreshReference(db, course.id, deps, now)).changed) changed += 1;
    } catch (error) {
      console.error(`[reference] course ${course.id}:`, error instanceof Error ? error.message : "unknown error");
    }
  }
  return changed;
}
