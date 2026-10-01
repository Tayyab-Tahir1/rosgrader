import { and, eq, isNull } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { assertAdmin } from "@/lib/auth/authorize";
import { type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { gradeAdjustments, grades, type LatePenaltyConfig, scoreOverrides, submissions, tasks } from "@/lib/db/schema";
import { assertEnrolled } from "@/lib/allocation/board";
import { assertTaskWritable } from "@/lib/moodle/course-guard";
import { getSafetyMode } from "@/lib/safety/mode";
import { round2 } from "./score";
import { taskSettingsOf } from "./settings";

type Tx = Pick<Db, "select" | "insert" | "update">;

export const REASON_MAX = 200;
const DAY_MS = 86_400_000;

function reasonOf(text: string): string {
  const r = text.trim().replace(/\s+/g, " ").slice(0, REASON_MAX);
  if (!r) throw new DomainError("reason_required", "A reason is required");
  return r;
}

function pointsOf(value: number, what: string): number {
  if (!Number.isFinite(value) || Math.abs(value) > 1000) throw new DomainError("invalid_points", `${what} must be a number between −1000 and 1000`);
  return round2(value);
}

/**
 * Automatic late penalty in points (≥ 0) for one submission: whole started days after the effective deadline
 * (the later of due date and extension) and the grace period, times points per day, capped. 0 when off.
 */
export function latePenaltyPoints(
  config: LatePenaltyConfig,
  input: { submittedAt: Date | null; dueAt: Date | null; extensionUntil: Date | null },
): { points: number; daysLate: number } {
  if (!config.enabled || !input.submittedAt || !input.dueAt) return { points: 0, daysLate: 0 };
  const deadline = Math.max(input.dueAt.getTime(), input.extensionUntil?.getTime() ?? 0);
  const lateMs = input.submittedAt.getTime() - deadline - config.graceMinutes * 60_000;
  if (lateMs <= 0) return { points: 0, daysLate: 0 };
  const daysLate = Math.ceil(lateMs / DAY_MS);
  const raw = daysLate * config.pointsPerDay;
  return { points: round2(config.cap === null ? raw : Math.min(raw, config.cap)), daysLate };
}

function assertCanAdjust(tx: Tx, actor: Actor, taskId: number, studentId?: number): void {
  assertAdmin(tx, actor);
  const course = assertTaskWritable(tx, taskId);
  if (studentId !== undefined) assertEnrolled(tx, course.id, studentId);
}

/** Admin: ± points with a required reason (e.g. "bonus: extra feature"). */
export function addAdjustment(db: Db, actor: Actor, taskId: number, studentId: number, points: number, reason: string, now = new Date()) {
  const p = pointsOf(points, "Points");
  if (p === 0) throw new DomainError("invalid_points", "An adjustment of 0 points changes nothing");
  const r = reasonOf(reason);
  return db.transaction((tx) => {
    assertCanAdjust(tx, actor, taskId, studentId);
    const row = tx.insert(gradeAdjustments).values({ taskId, studentId, kind: "manual", points: p, reason: r, createdBy: actor.id, isTest: getSafetyMode(tx).mode === "safe", createdAt: now }).returning().get();
    audit(tx, { actorId: actor.id, action: "grade.adjustment_add", target: `task:${taskId}/student:${studentId}`, meta: { id: row.id, points: p, reason: r } }, now);
    return row;
  });
}

/**
 * Admin: remove an adjustment (kept for history with removedAt). System late penalties are recomputed, not removed.
 * In safe mode a **real** adjustment is not touched: a test tombstone hides it for as long as safe mode lasts, and Go
 * live leaves the real adjustment exactly as it was. A test adjustment is simply removed.
 */
export function removeAdjustment(db: Db, actor: Actor, adjustmentId: number, now = new Date()): void {
  db.transaction((tx) => {
    const row = tx.select().from(gradeAdjustments).where(eq(gradeAdjustments.id, adjustmentId)).get();
    const safe = getSafetyMode(tx).mode === "safe";
    // tombstones, and test rows once the app is live, are not visible anywhere: there is nothing to remove
    if (!row || row.removedAt || row.tombstoneOf !== null || (row.isTest && !safe)) throw new DomainError("adjustment_not_found", "Adjustment not found");
    assertCanAdjust(tx, actor, row.taskId);
    if (row.kind === "late_penalty") throw new DomainError("system_adjustment", "Late penalties follow the task's late-penalty settings");
    const meta = { id: row.id, points: row.points, reason: row.reason };
    const target = `task:${row.taskId}/student:${row.studentId}`;
    if (safe && !row.isTest) {
      const hidden = tx
        .select({ id: gradeAdjustments.id })
        .from(gradeAdjustments)
        .where(and(eq(gradeAdjustments.tombstoneOf, row.id), isNull(gradeAdjustments.removedAt)))
        .get();
      if (hidden) throw new DomainError("adjustment_not_found", "Adjustment not found");
      tx.insert(gradeAdjustments)
        .values({ taskId: row.taskId, studentId: row.studentId, kind: "manual", points: 0, reason: "removed (test)", createdBy: actor.id, isTest: true, tombstoneOf: row.id, createdAt: now })
        .run();
      audit(tx, { actorId: actor.id, action: "grade.adjustment_remove", target, meta: { ...meta, test: true } }, now);
      return;
    }
    tx.update(gradeAdjustments).set({ removedAt: now, removedBy: actor.id }).where(eq(gradeAdjustments.id, adjustmentId)).run();
    audit(tx, { actorId: actor.id, action: "grade.adjustment_remove", target, meta }, now);
  });
}

function activeOverride(tx: Tx, taskId: number, studentId: number, isTest: boolean) {
  return tx
    .select()
    .from(scoreOverrides)
    .where(and(eq(scoreOverrides.taskId, taskId), eq(scoreOverrides.studentId, studentId), eq(scoreOverrides.isTest, isTest), isNull(scoreOverrides.clearedAt)))
    .get();
}

/**
 * The override a person sees right now: live mode only knows real overrides; safe mode shows the test override
 * when there is one (it shadows the real one; a tombstone shadows it with "no override"), else the real one.
 */
function visibleOverride(tx: Tx, taskId: number, studentId: number, safe: boolean) {
  const real = activeOverride(tx, taskId, studentId, false);
  if (!safe) return real;
  const test = activeOverride(tx, taskId, studentId, true);
  if (test) return test.isTombstone ? undefined : test;
  return real;
}

/**
 * Admin, exceptional: the final score becomes `value` (replacing rubric score + adjustments), with a reason. In safe
 * mode the new override is a test row that shadows the real one; the real override is never cleared.
 */
export function setOverride(db: Db, actor: Actor, taskId: number, studentId: number, value: number, reason: string, now = new Date()) {
  const v = pointsOf(value, "The final score");
  const r = reasonOf(reason);
  return db.transaction((tx) => {
    assertCanAdjust(tx, actor, taskId, studentId);
    const safe = getSafetyMode(tx).mode === "safe";
    const shown = visibleOverride(tx, taskId, studentId, safe);
    const own = activeOverride(tx, taskId, studentId, safe);
    if (own) tx.update(scoreOverrides).set({ clearedAt: now, clearedBy: actor.id }).where(eq(scoreOverrides.id, own.id)).run();
    const row = tx.insert(scoreOverrides).values({ taskId, studentId, value: v, reason: r, createdBy: actor.id, isTest: safe, createdAt: now }).returning().get();
    audit(
      tx,
      { actorId: actor.id, action: "grade.override_set", target: `task:${taskId}/student:${studentId}`, meta: { value: v, reason: r, previous: shown?.value ?? null } },
      now,
    );
    return row;
  });
}

/** Clear the override that is shown. In safe mode a real override is hidden by a tombstone, not cleared. */
export function clearOverride(db: Db, actor: Actor, taskId: number, studentId: number, now = new Date()): void {
  db.transaction((tx) => {
    assertCanAdjust(tx, actor, taskId);
    const safe = getSafetyMode(tx).mode === "safe";
    const shown = visibleOverride(tx, taskId, studentId, safe);
    if (!shown) throw new DomainError("override_not_found", "There is no override to clear");
    if (shown.isTest === safe) {
      tx.update(scoreOverrides).set({ clearedAt: now, clearedBy: actor.id }).where(eq(scoreOverrides.id, shown.id)).run();
    } else {
      // safe mode, and what is shown is the real override
      tx.insert(scoreOverrides)
        .values({ taskId, studentId, value: 0, reason: "cleared (test)", createdBy: actor.id, isTest: true, isTombstone: true, createdAt: now })
        .run();
    }
    audit(tx, { actorId: actor.id, action: "grade.override_clear", target: `task:${taskId}/student:${studentId}`, meta: { value: shown.value, ...(safe ? { test: true } : {}) } }, now);
  });
}

/**
 * Bring the system late-penalty adjustment of one task × student in line with the task's settings (inside the
 * caller's transaction — grade save and "Recompute" use it). Returns the penalty now in force (≥ 0).
 */
export function syncLatePenalty(tx: Tx, taskId: number, studentId: number, now = new Date()): number {
  const task = tx.select().from(tasks).where(eq(tasks.id, taskId)).get();
  const sub = tx.select().from(submissions).where(and(eq(submissions.taskId, taskId), eq(submissions.studentId, studentId))).get();
  const config = taskSettingsOf(tx, taskId).latePenalty;
  const { points, daysLate } = latePenaltyPoints(config, {
    submittedAt: sub?.timemodified ?? null,
    dueAt: task?.dueAt ?? null,
    extensionUntil: sub?.extensionUntil ?? null,
  });
  const current = tx
    .select()
    .from(gradeAdjustments)
    .where(and(eq(gradeAdjustments.taskId, taskId), eq(gradeAdjustments.studentId, studentId), eq(gradeAdjustments.kind, "late_penalty"), isNull(gradeAdjustments.removedAt)))
    .all();
  if (current.length === 1 && current[0].points === -points && points > 0) return points;
  for (const c of current) tx.update(gradeAdjustments).set({ removedAt: now }).where(eq(gradeAdjustments.id, c.id)).run();
  if (points > 0) {
    const reason = `late penalty: ${daysLate} day${daysLate > 1 ? "s" : ""} late × ${config.pointsPerDay}${config.cap !== null && points === config.cap ? ` (cap ${config.cap})` : ""}`;
    tx.insert(gradeAdjustments).values({ taskId, studentId, kind: "late_penalty", points: -points, reason, createdBy: null, createdAt: now }).run();
  }
  if (current.length > 0 || points > 0) {
    audit(tx, { actorId: null, action: "grade.late_penalty", target: `task:${taskId}/student:${studentId}`, meta: { points: -points, daysLate } }, now);
  }
  return points;
}

/** Admin: re-apply the late-penalty rule to every graded student of a task (after changing the settings). */
export function recomputeLatePenalties(db: Db, actor: Actor, taskId: number, now = new Date()): { changed: number; penalised: number } {
  return db.transaction((tx) => {
    assertCanAdjust(tx, actor, taskId);
    const graded = tx
      .select({ studentId: grades.studentId })
      .from(grades)
      .where(and(eq(grades.taskId, taskId), eq(grades.isCurrent, true)))
      .all();
    let changed = 0;
    let penalised = 0;
    for (const g of graded) {
      const before = tx
        .select({ p: gradeAdjustments.points })
        .from(gradeAdjustments)
        .where(and(eq(gradeAdjustments.taskId, taskId), eq(gradeAdjustments.studentId, g.studentId), eq(gradeAdjustments.kind, "late_penalty"), isNull(gradeAdjustments.removedAt)))
        .get()?.p ?? 0;
      const now_ = syncLatePenalty(tx, taskId, g.studentId, now);
      if (-now_ !== before) changed += 1;
      if (now_ > 0) penalised += 1;
    }
    audit(tx, { actorId: actor.id, action: "grade.late_penalty_recompute", target: `task:${taskId}`, meta: { changed, penalised } }, now);
    return { changed, penalised };
  });
}

/**
 * System refresh after a Moodle sync (submission times / extensions may have changed): re-applies the rule to
 * every graded student of the course's tasks that have the penalty on, or still carry one. Returns the number of
 * task × student results whose penalty changed.
 */
export function refreshLatePenalties(db: Db, courseId: number, now = new Date()): number {
  return db.transaction((tx) => {
    let changed = 0;
    const list = tx.select({ id: tasks.id }).from(tasks).where(eq(tasks.courseId, courseId)).all();
    for (const t of list) {
      const enabled = taskSettingsOf(tx, t.id).latePenalty.enabled;
      const carried = tx
        .select({ s: gradeAdjustments.studentId, p: gradeAdjustments.points })
        .from(gradeAdjustments)
        .where(and(eq(gradeAdjustments.taskId, t.id), eq(gradeAdjustments.kind, "late_penalty"), isNull(gradeAdjustments.removedAt)))
        .all();
      if (!enabled && carried.length === 0) continue;
      const before = new Map(carried.map((c) => [c.s, c.p]));
      const graded = tx.select({ s: grades.studentId }).from(grades).where(and(eq(grades.taskId, t.id), eq(grades.isCurrent, true))).all();
      for (const g of graded) {
        const p = syncLatePenalty(tx, t.id, g.s, now);
        if (-p !== (before.get(g.s) ?? 0)) changed += 1;
      }
    }
    return changed;
  });
}
