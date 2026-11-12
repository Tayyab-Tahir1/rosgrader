import { createHash } from "node:crypto";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { assertAdmin } from "@/lib/auth/authorize";
import { type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import {
  allocationDrops,
  allocations,
  courses,
  courseStudents,
  distributionRuns,
  type DistributionKind,
  gradeDrafts,
  grades,
  students,
  submissions,
  tasks,
  users,
} from "@/lib/db/schema";
import { type Eligibility, loadEligibility } from "@/lib/moodle/eligibility";
import { notify } from "@/lib/notify/notify";
import { isEffectivelyLate } from "@/lib/moodle/sync";
import { assertTaskAssignable, loadTask } from "./access";
import { fairTargets, type Plan, type PlanGrader, type PlanStudent, planDistribution } from "./distribute";
import { closestDistance, compareTasks, gradedBy, needsRotationConfirm, onlyAssigned, type PriorGrading, pairDistances, priorGradings, rotationPhrase, rotationSentence } from "./rotation";
import { importedDoneKeys, importedKey } from "@/lib/history/responses/imported-done";

type Reader = Pick<Db, "select">;

export interface BoardGrader {
  id: number;
  name: string;
  role: "admin" | "grader";
  load: number;
  graded: number;
  /** Fair share of everything on this task (allocated + Unassigned pool). */
  target: number;
  courseTotal: number;
}

export interface BoardRow {
  studentId: number;
  name: string;
  code: string | null;
  graderId: number;
  state: "to-do" | "in-progress" | "graded";
  late: boolean;
  overrideConfirmed: boolean;
  /** S27: graded on the responses sheet (no app grade, not resubmitted since): done; the admin can leave it. */
  gradedOnSheet: boolean;
  /** S52: not graded and nothing handed in — handed out before S52 (or withdrawn); nothing to grade. */
  nothingSubmitted: boolean;
  prior: PriorGrading[];
}

export interface PoolEntry {
  studentId: number;
  name: string;
  code: string | null;
  /** dropped by their grader · held by a deactivated grader · newly eligible, never assigned */
  kind: "dropped" | "orphaned" | "new";
  late: boolean;
  drop?: { graderId: number; graderName: string; reason: string | null; at: Date };
  /** For "orphaned": the deactivated grader still holding the allocation. */
  heldBy?: { graderId: number; graderName: string };
  prior: PriorGrading[];
}

export interface Board {
  task: { id: number; title: string; courseId: number; archived: boolean; removed: boolean; dueAt: Date | null };
  graders: BoardGrader[];
  rows: BoardRow[];
  pool: PoolEntry[];
  waiting: { studentId: number; name: string; until: Date }[];
  counts: Record<Eligibility["state"], number> & { allocated: number };
  /** Distribute is the first split of a task; afterwards only "Distribute new" / "Rebalance dropped". */
  distributed: boolean;
  /** S37: `automatic` = made by automatic distribution (then `by` is the senior admin on whose authority it ran). */
  lastRun: { kind: DistributionKind; at: Date; by: string; automatic: boolean } | null;
  /** S37: automatic distribution is on for the task's course. */
  autoDistribute: boolean;
}

/** Every active user grades — admins included, no opt-out (PLAN §3). */
function pool(db: Reader) {
  return db
    .select({ id: users.id, name: users.fullName, role: users.role })
    .from(users)
    .where(eq(users.active, true))
    .all()
    .sort((a, b) => a.id - b.id);
}

/** Graders holding the +1 on the most recent earlier task of the course that was distributed (latest record). */
function extrasOfPreviousTask(db: Reader, taskId: number, courseId: number): Set<number> {
  const current = db.select().from(tasks).where(eq(tasks.id, taskId)).get()!;
  const earlier = db
    .select()
    .from(tasks)
    .where(eq(tasks.courseId, courseId))
    .all()
    .filter((t) => compareTasks(t, current) < 0)
    .sort(compareTasks)
    .reverse();
  for (const t of earlier) {
    const run = db.select().from(distributionRuns).where(eq(distributionRuns.taskId, t.id)).orderBy(desc(distributionRuns.id)).get();
    if (run) return new Set(run.extraGraderIds);
  }
  return new Set();
}

function courseTotals(db: Reader, courseId: number): Map<number, number> {
  const ids = db.select({ id: tasks.id }).from(tasks).where(eq(tasks.courseId, courseId)).all().map((t) => t.id);
  const out = new Map<number, number>();
  if (ids.length === 0) return out;
  for (const a of db.select({ g: allocations.graderId }).from(allocations).where(inArray(allocations.taskId, ids)).all()) {
    out.set(a.g, (out.get(a.g) ?? 0) + 1);
  }
  return out;
}

/** Admin allocation board for a task: loads vs fair share, allocations, Unassigned pool, waiting extensions. */
export function loadBoard(db: Reader, actor: Actor, taskId: number, now = new Date()): Board {
  assertAdmin(db, actor);
  const task = loadTask(db, taskId);
  const courseId = task.courseId!;
  const people = pool(db);
  const active = new Set(people.map((p) => p.id));
  const names = new Map(db.select({ id: users.id, name: users.fullName }).from(users).all().map((u) => [u.id, u.name]));
  const allAllocs = db.select().from(allocations).where(eq(allocations.taskId, taskId)).all();
  const allocated = new Set(allAllocs.map((a) => a.studentId));
  const drops = db
    .select()
    .from(allocationDrops)
    .where(and(eq(allocationDrops.taskId, taskId), isNull(allocationDrops.resolvedAt)))
    .all();
  const dropped = new Map(drops.map((d) => [d.studentId, d]));
  const eligibility = loadEligibility(db as Db, taskId, now);
  const studentRows = new Map(
    db
      .select({ id: students.id, name: students.fullName, code: students.code })
      .from(students)
      .all()
      .map((s) => [s.id, s]),
  );
  const subs = new Map(db.select().from(submissions).where(eq(submissions.taskId, taskId)).all().map((s) => [s.studentId, s]));
  const graded = new Map(
    db
      .select({ studentId: grades.studentId, graderId: grades.graderId })
      .from(grades)
      .where(and(eq(grades.taskId, taskId), eq(grades.isCurrent, true)))
      .all()
      .map((g) => [g.studentId, g.graderId]),
  );
  const drafts = new Set(
    db.select({ s: gradeDrafts.studentId, g: gradeDrafts.graderId }).from(gradeDrafts).where(eq(gradeDrafts.taskId, taskId)).all().map((d) => `${d.s}:${d.g}`),
  );
  const prior = priorGradings(db, taskId);
  // S27: graded on the responses sheet (not resubmitted since), with no app grade — done, but left with its holder
  const importedDone = importedDoneKeys(db, [taskId]);
  const onSheet = (studentId: number) => !graded.has(studentId) && importedDone.has(importedKey(taskId, studentId));
  const done = (studentId: number) => graded.has(studentId) || onSheet(studentId);
  const state = new Map(eligibility.map((e) => [e.studentId, e.result.state]));
  // Allocations still held by deactivated users go back to the pool (ungraded ones only).
  const orphaned = allAllocs.filter((a) => !active.has(a.graderId) && !done(a.studentId));
  const allocs = allAllocs.filter((a) => !orphaned.includes(a));
  const late = (id: number) => {
    const s = subs.get(id);
    return Boolean(s && isEffectivelyLate(s));
  };
  const name = (id: number) => studentRows.get(id)?.name ?? `Student #${id}`;

  const poolEntries: PoolEntry[] = [];
  for (const d of drops) {
    // still waiting only while nobody holds the student and the work still needs grading
    if (allocated.has(d.studentId) || state.get(d.studentId) !== "eligible") continue;
    poolEntries.push({
      studentId: d.studentId,
      name: name(d.studentId),
      code: studentRows.get(d.studentId)?.code ?? null,
      kind: "dropped",
      late: late(d.studentId),
      drop: { graderId: d.graderId, graderName: names.get(d.graderId) ?? "Unknown", reason: d.reason, at: d.droppedAt },
      prior: prior.get(d.studentId) ?? [],
    });
  }
  for (const a of orphaned) {
    poolEntries.push({
      studentId: a.studentId,
      name: name(a.studentId),
      code: studentRows.get(a.studentId)?.code ?? null,
      kind: "orphaned",
      late: late(a.studentId),
      heldBy: { graderId: a.graderId, graderName: names.get(a.graderId) ?? "Unknown" },
      prior: prior.get(a.studentId) ?? [],
    });
  }
  const counts = { eligible: 0, waiting_extension: 0, not_submitted: 0, draft: 0, already_graded: 0, task_removed: 0, allocated: allocs.length };
  const waiting: Board["waiting"] = [];
  for (const e of eligibility) {
    counts[e.result.state] += 1;
    if (e.result.state === "waiting_extension") waiting.push({ studentId: e.studentId, name: name(e.studentId), until: e.result.until });
    if (e.result.state === "eligible" && !allocated.has(e.studentId) && !dropped.has(e.studentId)) {
      poolEntries.push({
        studentId: e.studentId,
        name: name(e.studentId),
        code: studentRows.get(e.studentId)?.code ?? null,
        kind: "new",
        late: late(e.studentId),
        prior: prior.get(e.studentId) ?? [],
      });
    }
  }
  const totals = courseTotals(db, courseId);
  const extras = extrasOfPreviousTask(db, taskId, courseId);
  const planGraders: PlanGrader[] = people.map((p) => ({
    id: p.id,
    load: allocs.filter((a) => a.graderId === p.id).length,
    courseTotal: totals.get(p.id) ?? 0,
    gotExtraLast: extras.has(p.id),
  }));
  // loads of active graders only: deactivated users' students are part of the pool above
  const { targets } = fairTargets(allocs.length + poolEntries.length, planGraders);
  const lastRun = db.select().from(distributionRuns).where(eq(distributionRuns.taskId, taskId)).orderBy(desc(distributionRuns.id)).get();

  return {
    task: { id: task.id, title: task.title, courseId, archived: task.courseStatus === "archived", removed: task.removedAt !== null, dueAt: task.dueAt },
    graders: people.map((p, i) => ({
      id: p.id,
      name: p.name,
      role: p.role,
      load: planGraders[i].load,
      graded: allocs.filter((a) => a.graderId === p.id && done(a.studentId)).length,
      target: targets.get(p.id) ?? 0,
      courseTotal: planGraders[i].courseTotal,
    })),
    rows: allocs
      .map((a) => ({
        studentId: a.studentId,
        name: name(a.studentId),
        code: studentRows.get(a.studentId)?.code ?? null,
        graderId: a.graderId,
        state: done(a.studentId)
          ? ("graded" as const)
          : drafts.has(`${a.studentId}:${a.graderId}`) || a.openedAt
            ? ("in-progress" as const)
            : ("to-do" as const),
        late: late(a.studentId),
        overrideConfirmed: a.overrideConfirmed,
        gradedOnSheet: onSheet(a.studentId),
        nothingSubmitted: !done(a.studentId) && state.get(a.studentId) === "not_submitted",
        prior: prior.get(a.studentId) ?? [],
      }))
      .sort((x, y) => x.name.localeCompare(y.name, "en", { numeric: true })),
    pool: poolEntries.sort((x, y) => Number(x.kind === "new") - Number(y.kind === "new") || x.name.localeCompare(y.name, "en", { numeric: true })),
    waiting: waiting.sort((a, b) => a.until.getTime() - b.until.getTime()),
    counts,
    distributed: allAllocs.length > 0 || lastRun !== undefined,
    lastRun: lastRun ? { kind: lastRun.kind, at: lastRun.createdAt, by: names.get(lastRun.createdBy) ?? "Unknown", automatic: lastRun.automatic } : null,
    autoDistribute: db.select({ on: courses.autoDistribute }).from(courses).where(eq(courses.id, courseId)).get()?.on ?? false,
  };
}

/** The student must be enrolled in the task's course. */
export function assertEnrolled(db: Reader, courseId: number, studentId: number): void {
  const row = db
    .select({ id: courseStudents.id })
    .from(courseStudents)
    .where(and(eq(courseStudents.courseId, courseId), eq(courseStudents.studentId, studentId)))
    .get();
  if (!row) throw new DomainError("student_not_enrolled", "This student is not in this course");
}

export interface Preview {
  kind: DistributionKind;
  plan: Plan;
  /** Students considered, in order. */
  studentIds: number[];
  /** Hash of the inputs; apply refuses when the board changed since the preview. */
  fingerprint: string;
}

/**
 * Automatic distribution before the task's deadline (S37/S38): `busy` graders get nothing; everyone else fills up to
 * their share of `expected` students (the course's usual number; the task's own count when that is higher), and the
 * rest waits.
 */
export interface HoldBack {
  busy: ReadonlySet<number>;
  expected: number;
}

/** Build the plan for a Distribute / Distribute new / Rebalance dropped click (no writes). */
export function previewDistribution(db: Reader, actor: Actor, taskId: number, kind: DistributionKind, now = new Date(), hold?: HoldBack): Preview {
  if (kind === "even_out") throw new DomainError("invalid_kind", "Unknown distribution");
  const board = loadBoard(db, actor, taskId, now);
  if (board.task.removed) throw new DomainError("task_removed", "This assignment was removed from Moodle");
  if (kind === "distribute" && board.distributed) {
    throw new DomainError("already_distributed", "This task was already distributed — use “Distribute new” for later arrivals");
  }
  const entries = board.pool.filter((p) => (kind === "rebalance" ? p.kind !== "new" : p.kind === "new"));
  const counts = new Map(board.graders.map((g) => [g.id, g.courseTotal]));
  const extras = extrasOfPreviousTask(db, taskId, board.task.courseId);
  const base: PlanGrader[] = board.graders.map((g) => ({ id: g.id, load: g.load, courseTotal: counts.get(g.id) ?? 0, gotExtraLast: extras.has(g.id) }));
  // the expected share: 51 expected over 8 graders → 6 each and 7 for three (the usual +1 rotation)
  const caps = hold ? fairTargets(Math.max(hold.expected, base.reduce((n, g) => n + g.load, 0) + entries.length), base).targets : null;
  const graders: PlanGrader[] = base.map((g) => (hold && caps ? { ...g, cap: caps.get(g.id) ?? 0, ...(hold.busy.has(g.id) ? { busy: true } : {}) } : g));
  const pairs = pairDistances(new Map(entries.map((e) => [e.studentId, e.prior])));
  const planStudents: PlanStudent[] = entries.map((e) => ({
    id: e.studentId,
    prior: pairs.get(e.studentId) ?? new Map(),
    // a dropped student never goes back to the grader who dropped them
    forbidden: e.drop ? [e.drop.graderId] : undefined,
  }));
  // S46: before the deadline a student only the previous task's grader could take waits; afterwards that is the last resort
  const plan = planDistribution(planStudents, graders, { strongRepeats: hold ? "wait" : "last_resort" });
  const fingerprint = createHash("sha256")
    .update(JSON.stringify([kind, graders, planStudents.map((s) => [s.id, [...s.prior], s.forbidden ?? []]), plan.assignments]))
    .digest("hex")
    .slice(0, 20);
  return { kind, plan, studentIds: planStudents.map((s) => s.id), fingerprint };
}

/** Apply a previewed plan in one transaction; refuses if anything changed since the preview. */
export function applyDistribution(db: Db, actor: Actor, taskId: number, kind: DistributionKind, fingerprint: string, now = new Date()) {
  return db.transaction((tx) => {
    const admin = assertAdmin(tx, actor);
    assertTaskAssignable(tx, taskId);
    const preview = previewDistribution(tx, actor, taskId, kind, now);
    if (preview.fingerprint !== fingerprint) {
      throw new DomainError("preview_stale", "The allocation changed since the preview — review the new preview and apply again");
    }
    if (preview.plan.assignments.length === 0) throw new DomainError("nothing_to_assign", "Nobody to assign");
    commitPlan(tx, admin.id, taskId, kind, preview.plan, false, now);
    return preview.plan;
  });
}

/**
 * Write a plan: allocations, the run record (who holds the +1), audit and the graders' "assigned" notifications. Runs
 * inside the caller's transaction, after its checks. S37: `automatic` runs are made by automatic distribution on the
 * senior admin's authority (`adminId`).
 */
export function commitPlan(tx: Pick<Db, "select" | "insert" | "update">, adminId: number, taskId: number, kind: DistributionKind, plan: Plan, automatic: boolean, now: Date): void {
  for (const a of plan.assignments) {
    const held = tx.select().from(allocations).where(and(eq(allocations.taskId, taskId), eq(allocations.studentId, a.studentId))).get();
    if (held) {
      // a deactivated grader's student (Rebalance): move it
      tx.update(allocations)
        .set({ graderId: a.graderId, assignedBy: adminId, assignedAt: now, overrideConfirmed: false, openedAt: null, automatic })
        .where(eq(allocations.id, held.id))
        .run();
    } else {
      tx.insert(allocations).values({ taskId, studentId: a.studentId, graderId: a.graderId, assignedBy: adminId, assignedAt: now, automatic }).run();
    }
    if (kind === "rebalance") {
      tx.update(allocationDrops)
        .set({ resolvedAt: now, resolvedBy: adminId, resolvedTo: a.graderId })
        .where(and(eq(allocationDrops.taskId, taskId), eq(allocationDrops.studentId, a.studentId), isNull(allocationDrops.resolvedAt)))
        .run();
    }
  }
  const counts: Record<string, number> = {};
  for (const a of plan.assignments) counts[a.graderId] = (counts[a.graderId] ?? 0) + 1;
  // who now holds the +1 on this task (the next task's split rotates on it)
  const run = tx
    .insert(distributionRuns)
    .values({ taskId, kind, counts, extraGraderIds: plan.extras, createdBy: adminId, createdAt: now, automatic })
    .returning({ id: distributionRuns.id })
    .get();
  audit(
    tx,
    {
      actorId: adminId,
      action: `allocation.${kind}`,
      target: `task:${taskId}`,
      meta: {
        assigned: plan.assignments.length,
        repeats: plan.repeats,
        counts,
        unassigned: plan.unassigned,
        ...(automatic ? { automatic: true } : {}),
        ...(plan.deferred.length > 0 ? { deferred: plan.deferred } : {}),
      },
    },
    now,
  );
  const perGrader = new Map(Object.entries(counts).map(([g, n]) => [Number(g), n]));
  notify(
    tx,
    automatic
      ? { kind: "assigned", taskId, actionKey: `auto:${taskId}:run:${run.id}`, actorId: null, counts: perGrader }
      : { kind: "assigned", taskId, actionKey: `run:${run.id}`, actorId: adminId, counts: perGrader },
    now,
  );
}

/**
 * Admin moves one student to a grader (or to themselves). Refuses a grader who graded (or held, S46) the student before unless
 * the admin confirmed the rotation warning; resolves an open drop; audited.
 */
export function reassignStudent(
  db: Db,
  actor: Actor,
  taskId: number,
  studentId: number,
  graderId: number,
  opts: { confirmRotation?: boolean } = {},
  now = new Date(),
) {
  return db.transaction((tx) => {
    const admin = assertAdmin(tx, actor);
    const task = assertTaskAssignable(tx, taskId);
    assertEnrolled(tx, task.courseId, studentId);
    const grader = tx.select().from(users).where(eq(users.id, graderId)).get();
    if (!grader || !grader.active) throw new DomainError("grader_inactive", "Choose an active grader");
    const graded = tx
      .select({ id: grades.id })
      .from(grades)
      .where(and(eq(grades.taskId, taskId), eq(grades.studentId, studentId), eq(grades.isCurrent, true)))
      .get();
    if (graded) throw new DomainError("already_graded", "This student is already graded");
    // S27: only a strong or medium repeat (the previous task or two back) asks to confirm; three back is a note
    const pairs = (priorGradings(tx, taskId, [studentId]).get(studentId) ?? []).filter((p) => gradedBy(p, graderId));
    const distance = closestDistance(pairs);
    const repeat = needsRotationConfirm(distance);
    if (repeat && !opts.confirmRotation) {
      const said = rotationSentence("this student", grader.fullName, rotationPhrase(distance!), onlyAssigned(pairs));
      throw new DomainError("rotation_confirm_required", `${said} — confirm to assign anyway`);
    }
    const existing = tx.select().from(allocations).where(and(eq(allocations.taskId, taskId), eq(allocations.studentId, studentId))).get();
    if (existing?.graderId === graderId) return existing;
    // an admin's placement is never evened out after the deadline (S38)
    const values = { graderId, assignedBy: admin.id, assignedAt: now, overrideConfirmed: repeat, openedAt: null, automatic: false };
    const row = existing
      ? tx.update(allocations).set(values).where(eq(allocations.id, existing.id)).returning().get()
      : tx.insert(allocations).values({ taskId, studentId, ...values }).returning().get();
    tx.update(allocationDrops)
      .set({ resolvedAt: now, resolvedBy: admin.id, resolvedTo: graderId })
      .where(and(eq(allocationDrops.taskId, taskId), eq(allocationDrops.studentId, studentId), isNull(allocationDrops.resolvedAt)))
      .run();
    audit(
      tx,
      {
        actorId: admin.id,
        action: "allocation.reassign",
        target: `task:${taskId}/student:${studentId}`,
        meta: { from: existing?.graderId ?? null, to: graderId, rotationConfirmed: repeat },
      },
      now,
    );
    const actionKey = `move:${row.id}:${now.getTime()}`;
    notify(tx, { kind: "assigned", taskId, actionKey, actorId: admin.id, counts: new Map([[graderId, 1]]) }, now);
    if (existing) notify(tx, { kind: "unassigned", taskId, studentId, fromGraderId: existing.graderId, actionKey, actorId: admin.id }, now);
    return row;
  });
}
