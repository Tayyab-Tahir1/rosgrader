import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { Db } from "@/lib/db/db";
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
import { rolesOf, syncGroups } from "@/lib/meetings/groups-sync";
import { notifySubmissionChanges, type SubmissionChange } from "@/lib/notify/submissions";
import type { MoodleClient } from "./client";
import { assertCourseWritable } from "./course-guard";
import type { MoodleAssignment, MoodleSubmission } from "./schemas";
import { type CourseSnapshot, fetchCourseSnapshot } from "./snapshot";
import { applyStudentCode, codeFromIdnumber } from "./student-code";
import { slugify, taskSlugFromTitle, taskSortKey } from "./task-slug";

export { slugify };

export const STALE_AFTER_MS = 5 * 60 * 1000;

export type Writer = Pick<Db, "select" | "insert" | "update" | "delete">;

export interface SyncResult {
  courseId: number;
  students: { created: number; updated: number };
  tasks: { created: number; updated: number; removed: number; restored: number };
  submissions: { created: number; updated: number; unchanged: number };
  /** Submissions from users that are not in the roster (e.g. unenrolled). */
  skippedUnknownUsers: number;
  /** Group/team submissions (Moodle reports `userid` 0); not supported yet. */
  skippedGroupSubmissions: number;
  /** Submissions whose status is not one of new/draft/submitted/reopened. */
  skippedUnknownStatus: number;
  /** Students whose code sources disagree or whose code is taken. */
  codeConflicts: number;
  /** Things an admin should look at (duplicate/unnumbered task titles, group submissions, …). */
  warnings: string[];
  /** Set when the snapshot was older than the one already applied and nothing was written. */
  skipped?: "stale_snapshot";
}

/** True when the task has never been synced or its last sync is older than `maxAgeMs` (default 5 min). */
export function isStale(
  task: Pick<Task, "syncedAt"> & { removedAt?: Date | null },
  maxAgeMs: number = STALE_AFTER_MS,
  now: Date = new Date(),
): boolean {
  if (task.removedAt) return false; // removed tasks are never synced again
  return !task.syncedAt || now.getTime() - task.syncedAt.getTime() > maxAgeMs;
}

/** Stable hash of a submission's file list; changes whenever a file is added, replaced or resized. */
export function versionHashOf(files: SubmissionFile[], submissionModified?: Date | number | null): string {
  const canonical = files
    .map((f) => [f.name, f.size, f.mime ?? "", f.timemodified ?? 0] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const modified = submissionModified instanceof Date ? Math.floor(submissionModified.getTime() / 1000) : (submissionModified ?? 0);
  return createHash("sha256").update(JSON.stringify([canonical, modified])).digest("hex").slice(0, 16);
}

/** A submission is effectively late only if it is after the due date *and* after any granted extension. */
export function isEffectivelyLate(sub: { late: boolean; timemodified: Date | null; extensionUntil: Date | null }): boolean {
  if (!sub.late) return false;
  return !(sub.extensionUntil && sub.timemodified && sub.timemodified <= sub.extensionUntil);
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

/** Online text with something in it: visible words, or an embedded picture, link, video or frame. */
const textHolds = (html: string) => /<(img|a|video|audio|iframe|object|embed)\b/i.test(html) || html.replace(/<[^>]*>/g, "").replace(/&nbsp;/gi, " ").trim() !== "";

/**
 * S52: does the online-text part hold anything? false without an online-text part; null when Moodle sent the part
 * without its text (`editorfields`), so the submission is not judged empty on a guess.
 */
export function hasOnlineText(sub: Pick<MoodleSubmission, "plugins">): boolean | null {
  const parts = sub.plugins.filter((p) => p.type === "onlinetext");
  if (parts.length === 0) return false;
  if (parts.every((p) => !Array.isArray(p.editorfields))) return null;
  return parts.some((p) => (p.editorfields ?? []).some((f) => textHolds(f.text ?? "")));
}

/** S52: the assignment's maximum grade in points, or null (scale, ungraded, unknown). */
export const maxGradeOf = (a: Pick<MoodleAssignment, "grade">): number | null => (typeof a.grade === "number" && a.grade > 0 ? a.grade : null);

const isStatus = (s: string): s is (typeof SUBMISSION_STATUSES)[number] =>
  (SUBMISSION_STATUSES as readonly string[]).includes(s);

/**
 * Write a snapshot into the DB. Idempotent: unchanged rows are not rewritten, mappings on tasks are preserved.
 * The first statements re-assert (inside the caller's transaction) that the course is writable and that no newer
 * snapshot was applied meanwhile, so an archive or a racing sync between fetch and write cannot be overridden.
 */
export function applySnapshot(tx: Writer, courseRef: Pick<Course, "id">, snap: CourseSnapshot): SyncResult {
  const now = snap.fetchedAt;
  const course = assertCourseWritable(tx, courseRef.id);
  const result: SyncResult = {
    courseId: course.id,
    students: { created: 0, updated: 0 },
    tasks: { created: 0, updated: 0, removed: 0, restored: 0 },
    submissions: { created: 0, updated: 0, unchanged: 0 },
    skippedUnknownUsers: 0,
    skippedGroupSubmissions: 0,
    skippedUnknownStatus: 0,
    codeConflicts: 0,
    warnings: [],
  };
  if (course.lastSyncedAt && course.lastSyncedAt > snap.fetchedAt) {
    result.skipped = "stale_snapshot";
    return result;
  }

  // --- roster (students only; teachers/TAs are not graded) ---
  const studentIdByMoodle = new Map<number, number>();
  for (const u of snap.users) {
    const roles = rolesOf(u);
    if (roles.length > 0 && !roles.includes("student")) continue;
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
    tx.insert(courseStudents).values({ courseId: course.id, studentId, enrolledAt: now, moodleRoles: roles }).onConflictDoNothing().run();
    tx.update(courseStudents)
      .set({ moodleRoles: roles })
      .where(and(eq(courseStudents.courseId, course.id), eq(courseStudents.studentId, studentId)))
      .run();
    applyStudentCode(tx, studentId, { moodle: codeFromIdnumber(u.idnumber) });
    const after = tx.select({ c: students.codeConflict }).from(students).where(eq(students.id, studentId)).get();
    if (after?.c) result.codeConflicts += 1;
  }

  // --- S45: Moodle groups (one per TA) for the meeting lists; teachers are members but never students ---
  syncGroups(tx, course.id, snap.users, studentIdByMoodle, now);

  // --- tasks (matched on assign id; formUrl / sheet / spec / weights are never touched) ---
  const courseTasks = tx.select().from(tasks).where(eq(tasks.courseId, course.id)).all();
  const taken = new Set(courseTasks.map((t) => t.slug));
  const byAssign = new Map(courseTasks.filter((t) => t.assignId !== null).map((t) => [t.assignId as number, t]));
  const inSnapshot = new Set(snap.assignments.map((a) => a.id));
  const taskByAssign = new Map<number, Task>();

  // Existing tasks first so they keep their slug; new ones then get the next free one.
  const known = snap.assignments.filter((a) => byAssign.has(a.id)).sort((a, b) => a.id - b.id);
  const fresh = snap.assignments.filter((a) => !byAssign.has(a.id)).sort((a, b) => a.id - b.id);
  const flagSlug = (title: string, wanted: ReturnType<typeof taskSlugFromTitle>, got: string) => {
    if (!wanted.numbered) result.warnings.push(`Assignment "${title}" has no task number in its title; using slug "${got}"`);
    else if (got !== wanted.slug) {
      result.warnings.push(`Duplicate task number in "${title}": slug "${wanted.slug}" is taken, using "${got}"`);
    }
  };

  for (const a of known) {
    const existing = byAssign.get(a.id)!;
    const dueAt = secondsToDate(a.duedate);
    const cutoffAt = secondsToDate(a.cutoffdate);
    const maxGrade = maxGradeOf(a);
    const wanted = taskSlugFromTitle(a.name);
    let slug = existing.slug;
    if (slug !== wanted.slug && !taken.has(wanted.slug)) {
      taken.delete(slug);
      taken.add(wanted.slug);
      slug = wanted.slug;
    }
    flagSlug(a.name, wanted, slug);
    const changed =
      existing.slug !== slug ||
      existing.title !== a.name ||
      existing.moodleCmid !== a.cmid ||
      !sameTime(existing.dueAt, dueAt) ||
      !sameTime(existing.cutoffAt, cutoffAt) ||
      existing.maxGrade !== maxGrade;
    if (changed) {
      tx.update(tasks).set({ slug, title: a.name, moodleCmid: a.cmid, dueAt, cutoffAt, maxGrade }).where(eq(tasks.id, existing.id)).run();
      result.tasks.updated += 1;
    }
    if (existing.removedAt) {
      tx.update(tasks).set({ removedAt: null }).where(eq(tasks.id, existing.id)).run();
      tx.update(submissions).set({ stale: false }).where(eq(submissions.taskId, existing.id)).run();
      result.tasks.restored += 1;
    }
    taskByAssign.set(a.id, { ...existing, slug, title: a.name, dueAt, cutoffAt, maxGrade, removedAt: null });
  }

  const sortedFresh = [...fresh].sort((a, b) => {
    const [ka, kb] = [taskSortKey(taskSlugFromTitle(a.name).slug), taskSortKey(taskSlugFromTitle(b.name).slug)];
    return ka[0] - kb[0] || ka[1] - kb[1] || a.name.localeCompare(b.name, "en", { numeric: true });
  });
  const baseOrder = courseTasks.reduce((m, t) => Math.max(m, t.sortOrder + 1), 0);
  for (const a of fresh) {
    const wanted = taskSlugFromTitle(a.name);
    let slug = wanted.slug;
    for (let i = 2; taken.has(slug); i++) slug = `${wanted.slug}-${i}`;
    taken.add(slug);
    flagSlug(a.name, wanted, slug);
    const created = tx
      .insert(tasks)
      .values({
        courseId: course.id,
        slug,
        title: a.name,
        moodleCmid: a.cmid,
        assignId: a.id,
        dueAt: secondsToDate(a.duedate),
        cutoffAt: secondsToDate(a.cutoffdate),
        maxGrade: maxGradeOf(a),
        sortOrder: baseOrder + sortedFresh.indexOf(a),
        createdAt: now,
      })
      .returning()
      .get();
    result.tasks.created += 1;
    taskByAssign.set(a.id, created);
  }

  // Assignments that vanished from Moodle: keep the rows, flag them, stop treating them as live work.
  for (const t of courseTasks) {
    if (t.assignId === null || inSnapshot.has(t.assignId) || t.removedAt) continue;
    tx.update(tasks).set({ removedAt: now }).where(eq(tasks.id, t.id)).run();
    tx.update(submissions).set({ stale: true }).where(eq(submissions.taskId, t.id)).run();
    result.tasks.removed += 1;
  }

  // --- submissions (latest attempt per student) ---
  const changes: SubmissionChange[] = [];
  for (const [assignId, task] of taskByAssign) {
    const latest = new Map<number, MoodleSubmission>();
    for (const s of snap.submissions.get(assignId) ?? []) {
      if (s.userid <= 0) {
        result.skippedGroupSubmissions += 1;
        continue;
      }
      const prev = latest.get(s.userid);
      if (!prev || s.attemptnumber >= prev.attemptnumber) latest.set(s.userid, s);
    }
    for (const [moodleUserId, s] of latest) {
      const studentId = studentIdByMoodle.get(moodleUserId);
      if (!isStatus(s.status)) {
        result.skippedUnknownStatus += 1;
        continue;
      }
      if (studentId === undefined) {
        result.skippedUnknownUsers += 1;
        continue;
      }
      const files = filesOf(s);
      const timemodified = secondsToDate(s.timemodified);
      const counted = s.status === "submitted" || s.status === "reopened";
      const late = counted && task.dueAt !== null && timemodified !== null && timemodified > task.dueAt;
      const ext = snap.extensions.get(assignId)?.get(moodleUserId);
      const extensionUntil = ext ? new Date(ext * 1000) : null;
      const versionHash = versionHashOf(files, s.timemodified);
      const hasText = hasOnlineText(s);
      const existing = tx
        .select()
        .from(submissions)
        .where(and(eq(submissions.taskId, task.id), eq(submissions.studentId, studentId)))
        .get();
      const next = { status: s.status, timemodified, late, extensionUntil, versionHash, files, hasText, stale: false, syncedAt: now };
      if (!existing) {
        tx.insert(submissions).values({ taskId: task.id, studentId, ...next }).run();
        result.submissions.created += 1;
      } else if (
        existing.status === next.status &&
        existing.versionHash === versionHash &&
        existing.late === late &&
        existing.hasText === hasText &&
        !existing.stale &&
        sameTime(existing.timemodified, timemodified) &&
        sameTime(existing.extensionUntil, extensionUntil)
      ) {
        tx.update(submissions).set({ syncedAt: now }).where(eq(submissions.id, existing.id)).run();
        result.submissions.unchanged += 1;
      } else {
        tx.update(submissions).set(next).where(eq(submissions.id, existing.id)).run();
        result.submissions.updated += 1;
        changes.push({ submissionId: existing.id, taskId: task.id, studentId, before: existing, after: next });
      }
    }
    tx.update(tasks).set({ syncedAt: now }).where(eq(tasks.id, task.id)).run();
  }
  if (result.skippedGroupSubmissions > 0) {
    result.warnings.push(
      `${result.skippedGroupSubmissions} group submission(s) skipped — group assignments are not supported yet`,
    );
  }

  tx.update(courses).set({ lastSyncedAt: now }).where(eq(courses.id, course.id)).run();
  // S20: the holding grader hears about resubmitted / reopened work (emit only).
  notifySubmissionChanges(tx, changes, now);
  return result;
}

export interface SyncDeps {
  db: Db;
  moodle: MoodleClient;
  now?: () => Date;
  /** Test seam: runs between the Moodle fetch and the write transaction (where races can happen). */
  afterFetch?: () => void | Promise<void>;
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
    const fetchStartedAt = (deps.now ?? (() => new Date()))();
    const course = assertCourseWritable(deps.db, courseId);
    const snap = await fetchCourseSnapshot(deps.moodle, course.moodleCourseId, token, fetchStartedAt);
    await deps.afterFetch?.();
    return deps.db.transaction((tx) => applySnapshot(tx, course, snap));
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
  const all = deps.db.select().from(tasks).where(eq(tasks.courseId, courseId)).all();
  const live = all.filter((t) => !t.removedAt);
  if (live.length > 0 && live.every((t) => !isStale(t, maxAgeMs, now))) return null;
  if (live.length === 0 && all.length > 0) {
    // every task was removed from Moodle: fall back to the course-level timestamp
    const last = deps.db.select({ at: courses.lastSyncedAt }).from(courses).where(eq(courses.id, courseId)).get()?.at;
    if (last && now.getTime() - last.getTime() <= maxAgeMs) return null;
  }
  return syncCourse(deps, courseId, token);
}
