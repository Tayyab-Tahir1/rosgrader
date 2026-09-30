import { createHash } from "node:crypto";
import { mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { DomainError } from "@/lib/auth/types";
import { type Db, dataDir as defaultDataDir } from "@/lib/db/db";
import {
  type Course,
  courses,
  courseStudents,
  students,
  type SubmissionFile,
  submissions,
  SUBMISSION_STATUSES,
  type Task,
  tasks,
} from "@/lib/db/schema";
import { isInside, submissionDir, uniqueSafeNames } from "@/lib/files/paths";
import { DEFAULT_MAX_FILE_BYTES, type MoodleClient } from "./client";
import { assertCourseWritable } from "./course-guard";
import type { MoodleSubmission } from "./schemas";
import { type CourseSnapshot, fetchCourseSnapshot } from "./snapshot";
import { applyStudentCode } from "./student-code";

export const STALE_AFTER_MS = 5 * 60 * 1000;

export type Writer = Pick<Db, "select" | "insert" | "update" | "delete">;

export interface SyncResult {
  courseId: number;
  students: { created: number; updated: number };
  tasks: { created: number; updated: number };
  submissions: { created: number; updated: number; unchanged: number };
  /** Submissions from users that are not in the roster (e.g. unenrolled). */
  skippedUnknownUsers: number;
  /** Students whose code sources disagree or whose code is taken. */
  codeConflicts: number;
}

/** True when the task has never been synced or its last sync is older than `maxAgeMs` (default 5 min). */
export function isStale(task: Pick<Task, "syncedAt">, maxAgeMs: number = STALE_AFTER_MS, now: Date = new Date()): boolean {
  return !task.syncedAt || now.getTime() - task.syncedAt.getTime() > maxAgeMs;
}

/** Stable hash of a submission's file list; changes whenever a file is added, replaced or resized. */
export function versionHashOf(files: SubmissionFile[]): string {
  const canonical = files
    .map((f) => [f.name, f.size, f.mime ?? "", f.timemodified ?? 0] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex").slice(0, 16);
}

/** A submission is effectively late only if it is after the due date *and* after any granted extension. */
export function isEffectivelyLate(sub: { late: boolean; timemodified: Date | null; extensionUntil: Date | null }): boolean {
  if (!sub.late) return false;
  return !(sub.extensionUntil && sub.timemodified && sub.timemodified <= sub.extensionUntil);
}

export function slugify(title: string): string {
  const s = title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "");
  return s === "" ? "task" : s;
}

const secondsToDate = (s: number): Date | null => (s > 0 ? new Date(s * 1000) : null);
const sameTime = (a: Date | null, b: Date | null) => (a?.getTime() ?? null) === (b?.getTime() ?? null);

function filesOf(sub: MoodleSubmission): SubmissionFile[] {
  const out: SubmissionFile[] = [];
  for (const plugin of sub.plugins) {
    if (plugin.type !== "file") continue;
    for (const area of plugin.fileareas) {
      for (const f of area.files) {
        out.push({ name: f.filename, size: f.filesize, url: f.fileurl, mime: f.mimetype, timemodified: f.timemodified });
      }
    }
  }
  return out;
}

const isStatus = (s: string): s is (typeof SUBMISSION_STATUSES)[number] =>
  (SUBMISSION_STATUSES as readonly string[]).includes(s);

/** Write a snapshot into the DB. Idempotent: unchanged rows are not rewritten, mappings on tasks are preserved. */
export function applySnapshot(tx: Writer, course: Course, snap: CourseSnapshot, now: Date): SyncResult {
  const result: SyncResult = {
    courseId: course.id,
    students: { created: 0, updated: 0 },
    tasks: { created: 0, updated: 0 },
    submissions: { created: 0, updated: 0, unchanged: 0 },
    skippedUnknownUsers: 0,
    codeConflicts: 0,
  };

  // --- roster (students only; teachers/TAs are not graded) ---
  const studentIdByMoodle = new Map<number, number>();
  for (const u of snap.users) {
    const roles = u.roles?.map((r) => r.shortname).filter(Boolean);
    if (roles && roles.length > 0 && !roles.includes("student")) continue;
    const fullName = u.fullname.trim() || `${u.firstname} ${u.lastname}`.trim();
    const firstName = u.firstname.trim() || null;
    const lastName = u.lastname.trim() || null;
    const email = u.email?.trim() || null;
    const existing = tx.select().from(students).where(eq(students.moodleUserId, u.id)).get();
    let studentId: number;
    if (existing) {
      studentId = existing.id;
      if (
        existing.fullName !== fullName ||
        existing.firstName !== firstName ||
        existing.lastName !== lastName ||
        (email !== null && existing.email !== email)
      ) {
        tx.update(students)
          .set({ fullName, firstName, lastName, email: email ?? existing.email })
          .where(eq(students.id, existing.id))
          .run();
        result.students.updated += 1;
      }
    } else {
      studentId = tx
        .insert(students)
        .values({ moodleUserId: u.id, fullName, firstName, lastName, email, createdAt: now })
        .returning({ id: students.id })
        .get().id;
      result.students.created += 1;
    }
    studentIdByMoodle.set(u.id, studentId);
    tx.insert(courseStudents).values({ courseId: course.id, studentId, enrolledAt: now }).onConflictDoNothing().run();
    applyStudentCode(tx, studentId, { moodle: u.idnumber });
    const after = tx.select({ c: students.codeConflict }).from(students).where(eq(students.id, studentId)).get();
    if (after?.c) result.codeConflicts += 1;
  }

  // --- tasks (matched on assign id; formUrl / sheet / spec / weights are never touched) ---
  const ordered = [...snap.assignments].sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
  const taken = new Set(
    tx.select({ slug: tasks.slug }).from(tasks).where(eq(tasks.courseId, course.id)).all().map((t) => t.slug),
  );
  const taskByAssign = new Map<number, Task>();
  ordered.forEach((a, index) => {
    const dueAt = secondsToDate(a.duedate);
    const cutoffAt = secondsToDate(a.cutoffdate);
    const existing = tx
      .select()
      .from(tasks)
      .where(and(eq(tasks.courseId, course.id), eq(tasks.assignId, a.id)))
      .get();
    if (existing) {
      const changed =
        existing.title !== a.name ||
        existing.moodleCmid !== a.cmid ||
        !sameTime(existing.dueAt, dueAt) ||
        !sameTime(existing.cutoffAt, cutoffAt);
      if (changed) {
        tx.update(tasks).set({ title: a.name, moodleCmid: a.cmid, dueAt, cutoffAt }).where(eq(tasks.id, existing.id)).run();
        result.tasks.updated += 1;
      }
      taskByAssign.set(a.id, { ...existing, title: a.name, dueAt, cutoffAt });
      return;
    }
    let slug = slugify(a.name);
    for (let i = 2; taken.has(slug); i++) slug = `${slugify(a.name)}-${i}`;
    taken.add(slug);
    const created = tx
      .insert(tasks)
      .values({
        courseId: course.id,
        slug,
        title: a.name,
        moodleCmid: a.cmid,
        assignId: a.id,
        dueAt,
        cutoffAt,
        sortOrder: index,
        createdAt: now,
      })
      .returning()
      .get();
    result.tasks.created += 1;
    taskByAssign.set(a.id, created);
  });

  // --- submissions (latest attempt per student) ---
  for (const [assignId, task] of taskByAssign) {
    const latest = new Map<number, MoodleSubmission>();
    for (const s of snap.submissions.get(assignId) ?? []) {
      if (s.userid <= 0) continue;
      const prev = latest.get(s.userid);
      if (!prev || s.attemptnumber >= prev.attemptnumber) latest.set(s.userid, s);
    }
    for (const [moodleUserId, s] of latest) {
      const studentId = studentIdByMoodle.get(moodleUserId);
      if (studentId === undefined || !isStatus(s.status)) {
        result.skippedUnknownUsers += 1;
        continue;
      }
      const files = filesOf(s);
      const timemodified = secondsToDate(s.timemodified);
      const counted = s.status === "submitted" || s.status === "reopened";
      const late = counted && task.dueAt !== null && timemodified !== null && timemodified > task.dueAt;
      const ext = snap.extensions.get(assignId)?.get(moodleUserId);
      const extensionUntil = ext ? new Date(ext * 1000) : null;
      const versionHash = versionHashOf(files);
      const existing = tx
        .select()
        .from(submissions)
        .where(and(eq(submissions.taskId, task.id), eq(submissions.studentId, studentId)))
        .get();
      const next = { status: s.status, timemodified, late, extensionUntil, versionHash, files, syncedAt: now };
      if (!existing) {
        tx.insert(submissions).values({ taskId: task.id, studentId, ...next }).run();
        result.submissions.created += 1;
      } else if (
        existing.status === next.status &&
        existing.versionHash === versionHash &&
        existing.late === late &&
        sameTime(existing.timemodified, timemodified) &&
        sameTime(existing.extensionUntil, extensionUntil)
      ) {
        tx.update(submissions).set({ syncedAt: now }).where(eq(submissions.id, existing.id)).run();
        result.submissions.unchanged += 1;
      } else {
        tx.update(submissions).set(next).where(eq(submissions.id, existing.id)).run();
        result.submissions.updated += 1;
      }
    }
    tx.update(tasks).set({ syncedAt: now }).where(eq(tasks.id, task.id)).run();
  }

  tx.update(courses).set({ lastSyncedAt: now }).where(eq(courses.id, course.id)).run();
  return result;
}

export interface SyncDeps {
  db: Db;
  moodle: MoodleClient;
  now?: () => Date;
}

const inflight = new Map<number, Promise<SyncResult>>();

/**
 * Pull roster, assignments, submissions and extensions for a local course from Moodle into the DB.
 * `courseId` is the local `courses.id`. Concurrent calls for the same course share one run.
 * Archived courses are refused. Network first, then a single transaction.
 */
export function syncCourse(deps: SyncDeps, courseId: number, token: string): Promise<SyncResult> {
  const running = inflight.get(courseId);
  if (running) return running;
  const run = (async () => {
    const course = assertCourseWritable(deps.db, courseId);
    const snap = await fetchCourseSnapshot(deps.moodle, course.moodleCourseId, token);
    const now = (deps.now ?? (() => new Date()))();
    return deps.db.transaction((tx) => applySnapshot(tx, course, snap, now));
  })().finally(() => inflight.delete(courseId));
  inflight.set(courseId, run);
  return run;
}

/** Sync only when some task of the course is stale. Returns null when nothing was needed. */
export async function syncCourseIfStale(
  deps: SyncDeps,
  courseId: number,
  token: string,
  maxAgeMs: number = STALE_AFTER_MS,
): Promise<SyncResult | null> {
  const now = (deps.now ?? (() => new Date()))();
  const rows = deps.db.select().from(tasks).where(eq(tasks.courseId, courseId)).all();
  if (rows.length > 0 && rows.every((t) => !isStale(t, maxAgeMs, now))) return null;
  return syncCourse(deps, courseId, token);
}

export interface FetchedFile {
  name: string;
  path: string;
  size: number;
}

export interface FetchedSubmission {
  /** Directory the checker should analyse. */
  dir: string;
  versionHash: string;
  files: FetchedFile[];
}

export interface FetchFilesDeps {
  db: Db;
  moodle: MoodleClient;
  dataDir?: string;
  maxFileBytes?: number;
}

/**
 * Download a submission's files into `${DATA_DIR}/submissions/<taskId>/<studentMoodleId>/<version>/`
 * — called only when a grader opens the student. Files already present with the right size are reused.
 */
export async function fetchSubmissionFiles(
  deps: FetchFilesDeps,
  submissionId: number,
  token: string,
): Promise<FetchedSubmission> {
  const row = deps.db
    .select({ sub: submissions, moodleUserId: students.moodleUserId })
    .from(submissions)
    .innerJoin(students, eq(students.id, submissions.studentId))
    .where(eq(submissions.id, submissionId))
    .get();
  if (!row) throw new DomainError("submission_not_found", "Submission not found");
  if (row.moodleUserId === null) throw new DomainError("student_without_moodle_id", "Student has no Moodle id");
  const files = row.sub.files ?? [];
  const versionHash = row.sub.versionHash ?? versionHashOf(files);
  const root = deps.dataDir ?? defaultDataDir();
  const dir = submissionDir(root, row.sub.taskId, row.moodleUserId, versionHash);
  await mkdir(dir, { recursive: true });

  const names = uniqueSafeNames(files.map((f) => f.name));
  const out: FetchedFile[] = [];
  for (const [i, file] of files.entries()) {
    const dest = path.join(dir, names[i]);
    if (!isInside(dir, dest)) throw new DomainError("unsafe_path", "Refusing to write outside the cache");
    if (!file.url) throw new DomainError("file_without_url", `File ${file.name} has no download URL`);
    const present = await stat(dest).catch(() => null);
    if (!present || present.size !== file.size) {
      await deps.moodle.downloadFile(file.url, token, dest, deps.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES);
    }
    out.push({ name: names[i], path: dest, size: file.size });
  }
  return { dir, versionHash, files: out };
}
