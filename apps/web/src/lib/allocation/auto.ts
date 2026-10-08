import { and, eq, inArray, isNull } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { seniorAdminId } from "@/lib/auth/admin-rules";
import { assertAdmin } from "@/lib/auth/authorize";
import { type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { allocations, courses, grades, gradingMarks, submissions, type Task, tasks } from "@/lib/db/schema";
import { importedDoneKeys, importedKey } from "@/lib/history/responses/imported-done";
import { DAY_MS, effectiveGradeBy, tallinnDay, tallinnTime } from "@/lib/notify/grade-by";
import { notify } from "@/lib/notify/notify";
import { type Board, commitPlan, loadBoard, previewDistribution } from "./board";
import type { Plan } from "./distribute";
import { earlierTasks } from "./rotation";

/**
 * S37 automatic distribution (Admin → Settings, per course; off by default). While it is on, every new eligible
 * submission is handed out as it arrives — before the deadline, at it, and late work after it — with the same planner
 * as "Distribute" / "Distribute new" (fair share, the +1 rotation, no repeat pairs where avoidable). Dropped students
 * and those held by deactivated users stay with the admins. An hour after a task's deadline the admins get a summary;
 * with it off they get "N submissions to distribute" instead, then daily for a week while any wait.
 *
 * Which tasks: those still being graded — the grade-by date (set, or due + 7 days) has not passed, or the task has no
 * dates. Work arriving after grading closed waits for an admin, as do old tasks when the switch goes on.
 *
 * Busy graders: someone with ungraded students on an earlier task whose grade-by date has not passed sits new
 * arrivals out while anyone else can take them; the fair share still counts them, so once their earlier queue is
 * done (or its grade-by date passes) later arrivals go to them first until the shares even out.
 */

/** The deadline message goes out this long after the due date. */
export const AFTER_DEADLINE_MS = 60 * 60 * 1000;
/** Manual-mode reminders repeat daily from this Tallinn hour… */
const MORNING_HOUR = 8;
/** …for this long after the deadline; later tasks are left alone (no summary either). */
const REMIND_FOR_MS = 7 * DAY_MS;

type Reader = Pick<Db, "select">;

/** The senior admin, on whose authority automatic runs are made (null without an active admin). */
function automaticActor(db: Reader): Actor | null {
  const id = seniorAdminId(db);
  return id === null ? null : { id, role: "admin" };
}

/** Is automatic distribution on for this course (and the course still running)? */
export function autoDistributeOn(db: Reader, courseId: number): boolean {
  const row = db.select({ on: courses.autoDistribute, status: courses.status }).from(courses).where(eq(courses.id, courseId)).get();
  return Boolean(row?.on && row.status === "active");
}

/** Automatic distribution handles a task while it is being graded: grade-by date not passed, or no dates at all. */
export function inAutoScope(task: Pick<Task, "gradeByAt" | "dueAt">, now: Date): boolean {
  const gradeBy = effectiveGradeBy(task);
  return gradeBy === null || now.getTime() < gradeBy.getTime();
}

/** Graded (or done on the responses sheet): a returned grade still needs its grader. */
function doneKeys(db: Reader, taskIds: number[]): Set<string> {
  const done = new Set<string>();
  if (taskIds.length === 0) return done;
  for (const g of db.select().from(grades).where(and(inArray(grades.taskId, taskIds), eq(grades.isCurrent, true))).all()) {
    if (g.reviewStatus !== "returned") done.add(importedKey(g.taskId, g.studentId));
  }
  for (const m of db.select().from(gradingMarks).where(inArray(gradingMarks.taskId, taskIds)).all()) if (m.done) done.add(importedKey(m.taskId, m.studentId));
  for (const key of importedDoneKeys(db, taskIds)) done.add(key);
  return done;
}

/**
 * Graders still working through an earlier queue of the course: an ungraded allocated student on an earlier task
 * whose grade-by date has not passed (tasks without dates never make anyone busy).
 */
export function busyGraders(db: Reader, taskId: number, now: Date): Set<number> {
  const open = earlierTasks(db, taskId).filter((t) => {
    const gradeBy = effectiveGradeBy(t);
    return gradeBy !== null && now.getTime() < gradeBy.getTime();
  });
  const ids = open.map((t) => t.id);
  if (ids.length === 0) return new Set();
  const done = doneKeys(db, ids);
  const busy = new Set<number>();
  for (const a of db.select().from(allocations).where(inArray(allocations.taskId, ids)).all()) {
    if (!done.has(importedKey(a.taskId, a.studentId))) busy.add(a.graderId);
  }
  return busy;
}

/** Cheap pre-check before the board is built: some submission of the task has no allocation yet. */
function anyUnallocatedWork(db: Reader, taskId: number): boolean {
  const held = new Set(db.select({ s: allocations.studentId }).from(allocations).where(eq(allocations.taskId, taskId)).all().map((a) => a.s));
  return db
    .select({ s: submissions.studentId, status: submissions.status })
    .from(submissions)
    .where(eq(submissions.taskId, taskId))
    .all()
    .some((x) => (x.status === "submitted" || x.status === "reopened") && !held.has(x.s));
}

/**
 * Hand out the task's new submissions now (one immediate transaction; a no-op when nothing new waits, the switch is
 * off or the task is out of scope). Returns the plan written, or null.
 */
export function autoDistributeTask(db: Db, taskId: number, now: Date = new Date()): Plan | null {
  return db.transaction(
    (tx) => {
      const task = tx.select().from(tasks).where(eq(tasks.id, taskId)).get();
      if (!task?.courseId || task.removedAt || !inAutoScope(task, now) || !autoDistributeOn(tx, task.courseId)) return null;
      const actor = automaticActor(tx);
      if (!actor || !anyUnallocatedWork(tx, taskId)) return null;
      const board = loadBoard(tx, actor, taskId, now);
      if (!board.pool.some((p) => p.kind === "new")) return null;
      const kind = board.distributed ? "distribute_new" : "distribute";
      const { plan } = previewDistribution(tx, actor, taskId, kind, now, busyGraders(tx, taskId, now));
      if (plan.assignments.length === 0) return null;
      commitPlan(tx, actor.id, taskId, kind, plan, true, now);
      return plan;
    },
    { behavior: "immediate" },
  );
}

/**
 * Hand out the new submissions of every task in scope now (right after the switch goes on). One task's failure is
 * logged and skipped. Returns the number assigned.
 */
export function autoDistributeCourse(db: Db, courseId: number, now: Date = new Date()): number {
  let assigned = 0;
  for (const task of liveTasks(db, courseId)) {
    try {
      assigned += autoDistributeTask(db, task.id, now)?.assignments.length ?? 0;
    } catch (error) {
      console.error(`[distribution] task ${task.id} failed:`, error instanceof Error ? error.message : "unknown error");
    }
  }
  return assigned;
}

/** Admin → Settings: switch automatic distribution for a course (any admin; audited). */
export function setAutoDistribute(db: Db, actor: Actor, courseId: number, on: boolean, now: Date = new Date()): void {
  db.transaction((tx) => {
    const admin = assertAdmin(tx, actor);
    const course = tx.select({ on: courses.autoDistribute, status: courses.status }).from(courses).where(eq(courses.id, courseId)).get();
    if (!course) throw new DomainError("course_not_found", "Course not found");
    if (course.status !== "active") throw new DomainError("course_archived", "The course is archived");
    if (course.on === on) return;
    tx.update(courses).set({ autoDistribute: on }).where(eq(courses.id, courseId)).run();
    audit(tx, { actorId: admin.id, action: "course.auto_distribute", target: `course:${courseId}`, meta: { on } }, now);
  });
}

export interface WaitingSummary {
  /** New submissions waiting in the Unassigned pool, over every live task of the course. */
  ready: number;
  tasks: { id: number; title: string; ready: number }[];
}

/** What switching automatic distribution on would hand out right away (Admin → Settings): tasks in scope only. */
export function waitingForDistribution(db: Db, actor: Actor, courseId: number, now: Date = new Date()): WaitingSummary {
  const out: WaitingSummary = { ready: 0, tasks: [] };
  for (const task of liveTasks(db, courseId)) {
    if (!inAutoScope(task, now) || !anyUnallocatedWork(db, task.id)) continue;
    const ready = loadBoard(db, actor, task.id, now).pool.filter((p) => p.kind === "new").length;
    if (ready === 0) continue;
    out.ready += ready;
    out.tasks.push({ id: task.id, title: task.title, ready });
  }
  return out;
}

function liveTasks(db: Reader, courseId: number): Task[] {
  return db
    .select()
    .from(tasks)
    .where(and(eq(tasks.courseId, courseId), isNull(tasks.removedAt)))
    .all();
}

/**
 * Which deadline message is due now for a task due at `dueAt` (null: none). The first goes an hour after the
 * deadline; manual-mode repeats from 08:00 Tallinn on each later day, up to a week after the deadline.
 */
export function deadlineSlot(dueAt: Date, now: Date): "first" | `day:${string}` | null {
  const first = dueAt.getTime() + AFTER_DEADLINE_MS;
  if (now.getTime() < first || now.getTime() - dueAt.getTime() > REMIND_FOR_MS) return null;
  const today = tallinnDay(now);
  if (today === tallinnDay(new Date(first)) || now < tallinnTime(today, MORNING_HOUR)) return "first";
  return `day:${today}`;
}

const counts = (board: Board) => ({
  allocated: board.counts.allocated,
  ready: board.pool.filter((p) => p.kind === "new").length,
  waiting: board.waiting.length,
  needsAdmin: board.pool.filter((p) => p.kind !== "new").length,
});

/** The deadline message for one task, if one is due (idempotent: the dedupe keys carry the deadline and the slot). */
function deadlineMessage(db: Db, task: Task, actor: Actor, automatic: boolean, now: Date): number {
  if (!task.dueAt) return 0;
  const slot = deadlineSlot(task.dueAt, now);
  // the automatic summary goes once (any time in the week, if the pass could not run in the first hours); manual
  // reminders repeat daily while submissions wait
  if (!slot) return 0;
  return db.transaction(
    (tx) => {
      const data = counts(loadBoard(tx, actor, task.id, now));
      // nothing to report: no submissions at all (automatic), or none waiting (manual)
      if (automatic ? data.allocated + data.ready + data.waiting + data.needsAdmin === 0 : data.ready === 0) return 0;
      const key = `distribution:${task.id}:${task.dueAt!.getTime()}:${automatic ? "summary" : slot}`;
      return notify(tx, { kind: "distribution", taskId: task.id, dedupeKey: (userId) => `${key}:${userId}`, data: { mode: automatic ? "automatic" : "manual", ...data } }, now);
    },
    { behavior: "immediate" },
  );
}

export interface DistributionCheckResult {
  assigned: number;
  messages: number;
}

/**
 * One pass over every live task of every active course: automatic runs where the switch is on, then the deadline
 * messages. One task's failure never stops the others.
 */
export function runDistributionChecks(db: Db, now: Date = new Date()): DistributionCheckResult {
  const result: DistributionCheckResult = { assigned: 0, messages: 0 };
  const actor = automaticActor(db);
  if (!actor) return result;
  const active = db.select({ id: courses.id, auto: courses.autoDistribute }).from(courses).where(eq(courses.status, "active")).all();
  for (const course of active) {
    for (const task of liveTasks(db, course.id)) {
      try {
        if (course.auto) result.assigned += autoDistributeTask(db, task.id, now)?.assignments.length ?? 0;
        result.messages += deadlineMessage(db, task, actor, course.auto, now);
      } catch (error) {
        console.error(`[distribution] task ${task.id} failed:`, error instanceof Error ? error.message : "unknown error");
      }
    }
  }
  return result;
}
