import { createHash } from "node:crypto";
import { and, eq, inArray, isNull, like } from "drizzle-orm";
import type { Db } from "@/lib/db/db";
import { allocations, courses, courseStudents, grades, gradingMarks, notifications, submissions, type Task, tasks, users } from "@/lib/db/schema";
import { importedDoneKeys, importedKey } from "@/lib/history/responses/imported-done";
import { eligibleForDistribution } from "@/lib/moodle/eligibility";
import { effectiveReviewer } from "@/lib/review/reviewer";
import { addDays, DAY_MS, effectiveGradeBy, tallinnDay, tallinnTime } from "./grade-by";
import { notify, type Writer } from "./notify";

/** Deadline messages go out from this Tallinn hour on their day. */
const MORNING_HOUR = 8;
/** Tasks whose grade-by date passed longer ago than this are left alone (no late "fully graded" mail). */
const STALE_AFTER_GRADE_BY_MS = 7 * DAY_MS;

export interface TaskProgress {
  /** Students whose submitted work needs a grade (eligible as Distribute sees it). */
  needs: number;
  /** Current grades submitted to the reviewer and not approved yet. */
  waiting: number;
  /** Needs-grading students without a current (non-returned) grade, by allocated grader id (0 = unallocated). */
  notGraded: Map<number, number>;
  /** A student whose extension is still running has no grade yet. */
  extensionOpen: boolean;
  /**
   * "studentId:versionHash" of every submitted or reopened, non-stale submission, whatever its extension: what re-arms
   * the completion message (an extension starting or ending never does).
   */
  versions: string[];
}

/** Where a task's grading stands for the review_waiting check (S12 §3a with the S20 extension rule). */
export function taskProgress(db: Pick<Db, "select">, task: Pick<Task, "id" | "courseId">, now: Date): TaskProgress {
  const roster = db.select({ id: courseStudents.studentId }).from(courseStudents).where(eq(courseStudents.courseId, task.courseId!)).all();
  const subs = new Map(db.select().from(submissions).where(eq(submissions.taskId, task.id)).all().map((s) => [s.studentId, s]));
  const current = new Map(
    db
      .select({ studentId: grades.studentId, status: grades.reviewStatus, updatedAt: grades.updatedAt })
      .from(grades)
      .where(and(eq(grades.taskId, task.id), eq(grades.isCurrent, true)))
      .all()
      .map((g) => [g.studentId, g]),
  );
  const done = new Set(
    db.select({ s: gradingMarks.studentId, done: gradingMarks.done }).from(gradingMarks).where(eq(gradingMarks.taskId, task.id)).all().filter((m) => m.done).map((m) => m.s),
  );
  // S27: graded on the responses sheet for this version (a resubmission makes it wait again)
  const imported = importedDoneKeys(db, [task.id]);
  const holder = new Map(db.select({ s: allocations.studentId, g: allocations.graderId }).from(allocations).where(eq(allocations.taskId, task.id)).all().map((a) => [a.s, a.g]));
  const progress: TaskProgress = { needs: 0, waiting: 0, notGraded: new Map(), extensionOpen: false, versions: [] };
  for (const { id } of roster) {
    const s = subs.get(id);
    const grade = current.get(id);
    const status = grade?.status;
    // a grade counts only for the version it was given on: a newer Moodle submission needs a re-grade first
    const forThisVersion = !grade || !s?.timemodified || grade.updatedAt.getTime() >= s.timemodified.getTime();
    const graded = (status !== undefined && status !== "returned" && forThisVersion) || done.has(id) || (!grade && imported.has(importedKey(task.id, id)));
    if (s && !s.stale && (s.status === "submitted" || s.status === "reopened")) progress.versions.push(`${id}:${s.versionHash ?? ""}`);
    if (!graded && s?.extensionUntil && s.extensionUntil.getTime() > now.getTime() && !s.stale) progress.extensionOpen = true;
    const eligibility = eligibleForDistribution(s ? { status: s.status, extensionUntil: s.extensionUntil, files: s.files, hasText: s.hasText, graded: false, stale: s.stale } : null, now);
    if (eligibility.state !== "eligible") continue;
    progress.needs += 1;
    if (status === "submitted" && forThisVersion) progress.waiting += 1;
    if (!graded) {
      const g = holder.get(id) ?? 0;
      progress.notGraded.set(g, (progress.notGraded.get(g) ?? 0) + 1);
    }
  }
  return progress;
}

const sum = (m: Map<number, number>) => [...m.values()].reduce((a, b) => a + b, 0);

/**
 * The completion "generation": which submission versions need grading. Only a new or resubmitted Moodle submission
 * (or one whose extension ended) moves it, so the message may go once more; grade saves, returns and rescores never do.
 */
function generation(p: TaskProgress): string {
  return createHash("sha256").update([...p.versions].sort().join("|")).digest("hex").slice(0, 16);
}

function byGraderLines(db: Pick<Db, "select">, notGraded: Map<number, number>): string[] {
  const top = [...notGraded].sort((a, b) => b[1] - a[1]).slice(0, 20);
  const ids = top.map(([id]) => id).filter((id) => id !== 0);
  const names = new Map(ids.length === 0 ? [] : db.select({ id: users.id, name: users.fullName }).from(users).where(inArray(users.id, ids)).all().map((u) => [u.id, u.name]));
  return top.map(([id, n]) => `${id === 0 ? "Not assigned" : (names.get(id) ?? "Unknown")}: ${n}`);
}

const isDueOver = (task: Pick<Task, "dueAt">, now: Date) => !task.dueAt || task.dueAt.getTime() < now.getTime();

function checkReviewWaiting(tx: Writer, task: Task, p: TaskProgress, gradeBy: Date | null, now: Date): number {
  if (p.needs === 0) return 0;
  const reviewer = effectiveReviewer(tx, task.courseId!);
  if (!reviewer) return 0;
  const notGraded = sum(p.notGraded);
  if (isDueOver(task, now) && notGraded === 0 && !p.extensionOpen && p.waiting > 0) {
    const key = `review_waiting:${task.id}:done:${generation(p)}:${reviewer.id}`;
    return notify(tx, { kind: "review_waiting", taskId: task.id, reviewerId: reviewer.id, dedupeKey: key, data: { reason: "complete", waiting: p.waiting, notGraded: 0, byGrader: [] } }, now);
  }
  if (!gradeBy || gradeDueStage(gradeBy, now) !== "today") return 0;
  const already = tx
    .select({ id: notifications.id })
    .from(notifications)
    .where(and(eq(notifications.kind, "review_waiting"), like(notifications.dedupeKey, `review_waiting:${task.id}:%`)))
    .get();
  if (already) return 0;
  return notify(
    tx,
    { kind: "review_waiting", taskId: task.id, reviewerId: reviewer.id, dedupeKey: `review_waiting:${task.id}:grade_by:${reviewer.id}`, data: { reason: "grade_by", waiting: p.waiting, notGraded, byGrader: byGraderLines(tx, p.notGraded) } },
    now,
  );
}

/** "soon" from 08:00 two days before the grade-by day, "today" from 08:00 on the day until the end of it; else null. */
export function gradeDueStage(gradeBy: Date, now: Date): "soon" | "today" | null {
  const day = tallinnDay(gradeBy);
  const today = tallinnTime(day, MORNING_HOUR);
  if (now >= today && now <= gradeBy) return "today";
  if (now >= tallinnTime(addDays(day, -2), MORNING_HOUR) && now < today) return "soon";
  return null;
}

/** Whole Tallinn calendar days from `now` to the grade-by day (0 on the day). */
function daysLeft(gradeBy: Date, now: Date): number {
  const ms = (day: string) => Date.parse(`${day}T00:00:00Z`);
  return Math.round((ms(tallinnDay(gradeBy)) - ms(tallinnDay(now))) / DAY_MS);
}

function checkGradeDue(tx: Writer, task: Task, p: TaskProgress, gradeBy: Date | null, now: Date): number {
  const stage = gradeBy && gradeDueStage(gradeBy, now);
  if (!stage) return 0;
  let written = 0;
  for (const [graderId, remaining] of p.notGraded) {
    if (graderId === 0) continue;
    written += notify(tx, { kind: "grade_due", taskId: task.id, graderId, stage, remaining, gradeBy: gradeBy!, daysLeft: daysLeft(gradeBy!, now) }, now);
  }
  return written;
}

/**
 * Runs on every mail-worker tick: `review_waiting` (once per task completion, or once on the grade-by date) and
 * `grade_due` (2 days before and on the grade-by date). Live tasks of active courses only; tasks more than 7 days past
 * their grade-by date are skipped, and a task without any date gets only the completion message. Idempotent: every
 * message has a dedupe key, checked against `notifications` (see lib/notify/notify.ts).
 */
export function runNotifyChecks(db: Db, now: Date = new Date()): { reviewWaiting: number; gradeDue: number } {
  const live = db
    .select({ task: tasks })
    .from(tasks)
    .innerJoin(courses, eq(courses.id, tasks.courseId))
    .where(and(eq(courses.status, "active"), isNull(tasks.removedAt)))
    .all()
    .map((r) => r.task);
  // one aggregate query: only tasks someone holds students on can ever be complete or have work left
  const allocated = new Set(db.selectDistinct({ taskId: allocations.taskId }).from(allocations).all().map((r) => r.taskId));
  const result = { reviewWaiting: 0, gradeDue: 0 };
  for (const task of live) {
    const gradeBy = effectiveGradeBy(task);
    // cheap pre-filter, before any per-task query. Tasks long past their grade-by date are left alone; the completion
    // check needs allocations and a passed (or no) due date; the date-based stages need a grade-by window.
    if (gradeBy && now.getTime() - gradeBy.getTime() > STALE_AFTER_GRADE_BY_MS) continue;
    const completionWork = allocated.has(task.id) && isDueOver(task, now);
    const dateWork = gradeBy !== null && gradeDueStage(gradeBy, now) !== null;
    if (!completionWork && !dateWork) continue;
    try {
      db.transaction(
        (tx) => {
          const progress = taskProgress(tx, task, now);
          result.reviewWaiting += checkReviewWaiting(tx, task, progress, gradeBy, now);
          result.gradeDue += checkGradeDue(tx, task, progress, gradeBy, now);
        },
        { behavior: "immediate" },
      );
    } catch (error) {
      // one task's bad data never stops the checks of the others (or the mail pass after them)
      console.error(`[notify] checks for task ${task.id} failed:`, error instanceof Error ? error.message : "unknown error");
    }
  }
  return result;
}
