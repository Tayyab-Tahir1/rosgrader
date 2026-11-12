import { and, eq, inArray, isNull } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { seniorAdminId } from "@/lib/auth/admin-rules";
import { assertAdmin } from "@/lib/auth/authorize";
import { type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { allocations, courses, courseStudents, distributionRuns, grades, gradingMarks, submissions, type Task, tasks } from "@/lib/db/schema";
import { importedDoneKeys, importedKey } from "@/lib/history/responses/imported-done";
import { hasSubmittedWork } from "@/lib/moodle/eligibility";
import { DAY_MS, effectiveGradeBy, tallinnDay, tallinnTime } from "@/lib/notify/grade-by";
import { notify } from "@/lib/notify/notify";
import { type Board, type BoardRow, commitPlan, loadBoard, previewDistribution } from "./board";
import { type Plan, planDistribution, plusOneHolders } from "./distribute";
import { compareTasks, earlierTasks, pairDistances } from "./rotation";

/**
 * S37 automatic distribution (Admin → Settings, per course; off by default). While it is on, every new eligible
 * submission is handed out as it arrives — before the deadline (held back as below), at it, and late work after it — with the same planner
 * as "Distribute" / "Distribute new" (fair share, the +1 rotation, no repeat pairs where avoidable). Dropped students
 * and those held by deactivated users stay with the admins. An hour after a task's deadline the admins get a summary;
 * with it off they get "N submissions to distribute" instead, then daily for a week while any wait.
 *
 * Which tasks: those still being graded — the grade-by date (set, or due + 7 days) has not passed, or the task has no
 * dates. Work arriving after grading closed waits for an admin, as do old tasks when the switch goes on.
 *
 * Before the task's deadline (S38), arrivals are held back to the expected split:
 * - the expected number of submissions is the course's average over earlier tasks (the roster size on the first
 *   task; the task's own count once that is higher), and each grader may hold their share of it — 51 over 8 graders
 *   is 6 each and 7 for three, the +1 rotating as usual;
 * - busy graders (more than BUSY_AFTER ungraded students on earlier tasks whose grade-by date has not passed; a
 *   returned grade counts) get nothing until they are down to BUSY_AFTER or that grade-by date passes, then fill up to
 *   their share;
 * - whatever nobody may take waits in the Unassigned pool.
 * Once the deadline passes, everything waiting is handed out to everyone by the normal fair split, busy or not, and
 * then the split is evened out once (`evenOutTask`): automatically placed students their grader has not opened move
 * from graders above their fair share to those below it.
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

/** S38: a grader is busy with more than this many ungraded students left on earlier tasks still being graded. */
export const BUSY_AFTER = 2;

/**
 * Graders still working through an earlier queue of the course: more than BUSY_AFTER ungraded allocated students on
 * earlier tasks whose grade-by date has not passed (tasks without dates never make anyone busy).
 */
export function busyGraders(db: Reader, taskId: number, now: Date): Set<number> {
  const open = earlierTasks(db, taskId).filter((t) => {
    const gradeBy = effectiveGradeBy(t);
    return gradeBy !== null && now.getTime() < gradeBy.getTime();
  });
  const ids = open.map((t) => t.id);
  if (ids.length === 0) return new Set();
  const done = doneKeys(db, ids);
  const left = new Map<number, number>();
  for (const a of db.select().from(allocations).where(inArray(allocations.taskId, ids)).all()) {
    if (!done.has(importedKey(a.taskId, a.studentId))) left.set(a.graderId, (left.get(a.graderId) ?? 0) + 1);
  }
  return new Set([...left].filter(([, n]) => n > BUSY_AFTER).map(([g]) => g));
}

/**
 * How many students usually submit in this course: the average over earlier tasks with any submission, else the
 * roster size (the first task).
 */
export function expectedSubmissions(db: Reader, taskId: number): number {
  const counts = earlierTasks(db, taskId)
    .map((t) =>
      db
        .select({ status: submissions.status, files: submissions.files, hasText: submissions.hasText })
        .from(submissions)
        .where(eq(submissions.taskId, t.id))
        .all()
        .filter((x) => hasSubmittedWork(x)).length,
    )
    .filter((n) => n > 0);
  if (counts.length > 0) return Math.round(counts.reduce((a, b) => a + b, 0) / counts.length);
  const task = db.select({ courseId: tasks.courseId }).from(tasks).where(eq(tasks.id, taskId)).get();
  return task?.courseId ? db.select({ id: courseStudents.id }).from(courseStudents).where(eq(courseStudents.courseId, task.courseId)).all().length : 0;
}

/** Before the deadline (or without one) arrivals are held back to the expected split; after it everyone takes work. */
export function holdsBack(task: Pick<Task, "dueAt">, now: Date): boolean {
  return task.dueAt === null || now.getTime() < task.dueAt.getTime();
}

/** Cheap pre-check before the board is built: some submission of the task has no allocation yet. */
function anyUnallocatedWork(db: Reader, taskId: number): boolean {
  const held = new Set(db.select({ s: allocations.studentId }).from(allocations).where(eq(allocations.taskId, taskId)).all().map((a) => a.s));
  return db
    .select({ s: submissions.studentId, status: submissions.status, files: submissions.files, hasText: submissions.hasText })
    .from(submissions)
    .where(eq(submissions.taskId, taskId))
    .all()
    .some((x) => hasSubmittedWork(x) && !held.has(x.s));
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
      const hold = holdsBack(task, now) ? { busy: busyGraders(tx, taskId, now), expected: expectedSubmissions(tx, taskId) } : undefined;
      const { plan } = previewDistribution(tx, actor, taskId, kind, now, hold);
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

/**
 * S38: once after the deadline, even the split out — the expected-share caps or busy graders can leave some graders
 * ahead (fewer students submitted than usual). Only students automatic distribution placed and their grader has not
 * opened (no draft, not graded, no admin-confirmed pair, not reassigned by an admin) move, from graders above their
 * fair share to those below it; a move that would make a repeat pair is skipped. Who keeps the +1 of an uneven total: those already holding the most (fewest moves).
 * Re-armed when the deadline moves later. Returns the number moved.
 */
export function evenOutTask(db: Db, taskId: number, now: Date = new Date()): number {
  return db.transaction(
    (tx) => {
      const task = tx.select().from(tasks).where(eq(tasks.id, taskId)).get();
      if (!task?.courseId || task.removedAt || !task.dueAt || holdsBack(task, now) || !inAutoScope(task, now)) return 0;
      if (task.autoEvenedAt && task.autoEvenedAt.getTime() >= task.dueAt.getTime()) return 0;
      if (!autoDistributeOn(tx, task.courseId)) return 0;
      const actor = automaticActor(tx);
      if (!actor) return 0;
      const board = loadBoard(tx, actor, taskId, now);
      // the waiting work goes out first (autoDistributeTask, same pass); until it has, try again on the next pass
      if (board.pool.some((p) => p.kind === "new")) return 0;
      tx.update(tasks).set({ autoEvenedAt: now }).where(eq(tasks.id, taskId)).run();
      const moves = evenOutMoves(tx, board, taskId);
      if (moves.length === 0) return 0;
      applyMoves(tx, actor.id, board, taskId, moves, now);
      return moves.length;
    },
    { behavior: "immediate" },
  );
}

interface Move {
  studentId: number;
  from: number;
  to: number;
}

/** The plan: fair targets keeping the +1 with the fullest, movable students from above target to below it. */
function evenOutMoves(db: Reader, board: Board, taskId: number): Move[] {
  const n = board.graders.length;
  if (n < 2) return [];
  const total = board.graders.reduce((sum, g) => sum + g.load, 0);
  const base = Math.floor(total / n);
  const byLoad = [...board.graders].sort((a, b) => b.load - a.load || a.id - b.id);
  const target = new Map(byLoad.map((g, i) => [g.id, base + (i < total % n ? 1 : 0)]));
  const auto = new Set(
    db
      .select({ s: allocations.studentId })
      .from(allocations)
      .where(and(eq(allocations.taskId, taskId), eq(allocations.automatic, true)))
      .all()
      .map((a) => a.s),
  );
  const assignedAt = new Map(db.select().from(allocations).where(eq(allocations.taskId, taskId)).all().map((a) => [a.studentId, a.assignedAt.getTime()]));
  // to-do = not opened, no draft, not graded; latest placed first (the least likely to be planned for)
  const movable = board.rows
    .filter((r) => r.state === "to-do" && !r.overrideConfirmed && auto.has(r.studentId) && (board.graders.find((g) => g.id === r.graderId)?.load ?? 0) > (target.get(r.graderId) ?? 0))
    .sort((a, b) => (assignedAt.get(b.studentId) ?? 0) - (assignedAt.get(a.studentId) ?? 0) || a.studentId - b.studentId);
  const giving = new Map<number, number>();
  const picked: BoardRow[] = [];
  for (const r of movable) {
    const g = board.graders.find((x) => x.id === r.graderId)!;
    const n = giving.get(g.id) ?? 0;
    if (g.load - n <= (target.get(g.id) ?? 0)) continue;
    giving.set(g.id, n + 1);
    picked.push(r);
  }
  const receivers = board.graders.filter((g) => g.load < (target.get(g.id) ?? 0));
  if (picked.length === 0 || receivers.length === 0) return [];
  const pairs = pairDistances(new Map(picked.map((r) => [r.studentId, r.prior])));
  const plan = planDistribution(
    picked.map((r) => ({ id: r.studentId, prior: pairs.get(r.studentId) ?? new Map() })),
    receivers.map((g) => ({ id: g.id, load: g.load, courseTotal: g.courseTotal, gotExtraLast: false, cap: target.get(g.id) ?? 0 })),
  );
  const from = new Map(picked.map((r) => [r.studentId, r.graderId]));
  // moving is optional: a student stays rather than go to someone who graded them before
  return plan.assignments.filter((a) => !a.repeat).map((a) => ({ studentId: a.studentId, from: from.get(a.studentId)!, to: a.graderId }));
}

function applyMoves(tx: Pick<Db, "select" | "insert" | "update">, adminId: number, board: Board, taskId: number, moves: Move[], now: Date): void {
  for (const m of moves) {
    tx.update(allocations)
      .set({ graderId: m.to, assignedBy: adminId, assignedAt: now, overrideConfirmed: false, openedAt: null, automatic: true })
      .where(and(eq(allocations.taskId, taskId), eq(allocations.studentId, m.studentId), eq(allocations.graderId, m.from)))
      .run();
  }
  const received: Record<string, number> = {};
  const lost = new Map<number, number>();
  for (const m of moves) {
    received[m.to] = (received[m.to] ?? 0) + 1;
    lost.set(m.from, (lost.get(m.from) ?? 0) + 1);
  }
  const loads = new Map(board.graders.map((g) => [g.id, g.load]));
  for (const m of moves) {
    loads.set(m.from, loads.get(m.from)! - 1);
    loads.set(m.to, loads.get(m.to)! + 1);
  }
  const run = tx
    .insert(distributionRuns)
    .values({ taskId, kind: "even_out", counts: received, extraGraderIds: plusOneHolders(loads), createdBy: adminId, createdAt: now, automatic: true })
    .returning({ id: distributionRuns.id })
    .get();
  audit(tx, { actorId: adminId, action: "allocation.even_out", target: `task:${taskId}`, meta: { automatic: true, moved: moves } }, now);
  notify(tx, { kind: "assigned", taskId, actionKey: `auto:${taskId}:run:${run.id}`, actorId: null, counts: new Map(Object.entries(received).map(([g, c]) => [Number(g), c])) }, now);
  for (const [graderId, count] of lost) notify(tx, { kind: "unassigned", taskId, fromGraderId: graderId, count, actionKey: `even:${run.id}`, actorId: null }, now);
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

/** In course task order (S46): an earlier task is handed out first, so the next one sees its new allocations. */
function liveTasks(db: Reader, courseId: number): Task[] {
  return db
    .select()
    .from(tasks)
    .where(and(eq(tasks.courseId, courseId), isNull(tasks.removedAt)))
    .all()
    .sort(compareTasks);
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
  /** S38: students moved by the evening-out after a deadline. */
  moved: number;
  messages: number;
}

/**
 * One pass over every live task of every active course: automatic runs where the switch is on, then the deadline
 * messages. One task's failure never stops the others.
 */
export function runDistributionChecks(db: Db, now: Date = new Date()): DistributionCheckResult {
  const result: DistributionCheckResult = { assigned: 0, moved: 0, messages: 0 };
  const actor = automaticActor(db);
  if (!actor) return result;
  const active = db.select({ id: courses.id, auto: courses.autoDistribute }).from(courses).where(eq(courses.status, "active")).all();
  for (const course of active) {
    for (const task of liveTasks(db, course.id)) {
      try {
        if (course.auto) {
          result.assigned += autoDistributeTask(db, task.id, now)?.assignments.length ?? 0;
          result.moved += evenOutTask(db, task.id, now);
        }
        result.messages += deadlineMessage(db, task, actor, course.auto, now);
      } catch (error) {
        console.error(`[distribution] task ${task.id} failed:`, error instanceof Error ? error.message : "unknown error");
      }
    }
  }
  return result;
}
