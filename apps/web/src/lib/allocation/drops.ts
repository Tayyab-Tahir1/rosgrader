import { and, eq, isNull } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { type Actor, AccessDeniedError, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { allocationDrops, allocations, gradeDrafts, grades } from "@/lib/db/schema";
import { assertTaskWritable } from "@/lib/moodle/course-guard";
import { notify } from "@/lib/notify/notify";
import { activeUser, assertTaskAssignable, type StudentAccess } from "./access";
import { closestDistance, gradedBy, needsRotationConfirm, onlyAssigned, type PriorGrading, priorGradings } from "./rotation";

export const DROP_REASON_MAX = 200;

/** Grading has started once the grader saved a draft or a grade for the student. */
export function gradingStarted(db: Pick<Db, "select">, taskId: number, studentId: number, graderId: number): boolean {
  const draft = db
    .select({ id: gradeDrafts.id })
    .from(gradeDrafts)
    .where(and(eq(gradeDrafts.taskId, taskId), eq(gradeDrafts.studentId, studentId), eq(gradeDrafts.graderId, graderId)))
    .get();
  const grade = db
    .select({ id: grades.id })
    .from(grades)
    .where(and(eq(grades.taskId, taskId), eq(grades.studentId, studentId), eq(grades.isCurrent, true)))
    .get();
  return Boolean(draft || grade);
}

/**
 * A grader drops a student from their own list (PLAN §3): the allocation is removed and the student waits in
 * the admin's Unassigned pool with the reason. Graders cannot drop once grading started; admins can.
 */
export function dropStudent(db: Db, actor: Actor, taskId: number, studentId: number, reason: string | null, now = new Date()) {
  const text = reason?.trim().slice(0, DROP_REASON_MAX) || null;
  return db.transaction((tx) => {
    const user = activeUser(tx, actor);
    assertTaskAssignable(tx, taskId);
    const alloc = tx
      .select()
      .from(allocations)
      .where(and(eq(allocations.taskId, taskId), eq(allocations.studentId, studentId)))
      .get();
    if (!alloc || alloc.graderId !== user.id) throw new AccessDeniedError("Only the grader this student is allocated to can drop them");
    const graded = tx
      .select({ id: grades.id })
      .from(grades)
      .where(and(eq(grades.taskId, taskId), eq(grades.studentId, studentId), eq(grades.isCurrent, true)))
      .get();
    if (graded) throw new DomainError("already_graded", "This student is already graded and cannot be dropped");
    if (user.role !== "admin" && gradingStarted(tx, taskId, studentId, user.id)) {
      throw new DomainError("grading_started", "Grading has started — ask an admin to reassign this student");
    }
    tx.delete(allocations).where(eq(allocations.id, alloc.id)).run();
    // An older drop can still be open when someone re-allocated the student outside the board (e.g. Excel import).
    tx.update(allocationDrops)
      .set({ resolvedAt: now, resolvedTo: user.id })
      .where(and(eq(allocationDrops.taskId, taskId), eq(allocationDrops.studentId, studentId), isNull(allocationDrops.resolvedAt)))
      .run();
    const drop = tx.insert(allocationDrops).values({ taskId, studentId, graderId: user.id, reason: text, droppedAt: now }).returning().get();
    audit(tx, { actorId: user.id, action: "allocation.drop", target: `task:${taskId}/student:${studentId}`, meta: { reason: text } }, now);
    notify(tx, { kind: "drop_needs_reassign", taskId, studentId, dropId: drop.id, actorId: user.id }, now);
    return drop;
  });
}

/** Open drops (Unassigned pool entries that still need reassignment) for a task. */
export function openDrops(db: Pick<Db, "select">, taskId: number) {
  return db
    .select()
    .from(allocationDrops)
    .where(and(eq(allocationDrops.taskId, taskId), isNull(allocationDrops.resolvedAt)))
    .all();
}

function isArchived(db: Pick<Db, "select">, taskId: number): boolean {
  try {
    assertTaskWritable(db, taskId);
    return false;
  } catch (err) {
    if (err instanceof DomainError && err.code === "course_archived") return true;
    throw err;
  }
}

/**
 * The grader confirmed opening a student they graded before: recorded on the allocation (`overrideConfirmed`)
 * before the review workspace loads or any analysis runs.
 */
export function confirmRotation(db: Db, actor: Actor, taskId: number, studentId: number, now = new Date()): void {
  db.transaction((tx) => {
    const user = activeUser(tx, actor);
    const alloc = tx
      .select()
      .from(allocations)
      .where(and(eq(allocations.taskId, taskId), eq(allocations.studentId, studentId)))
      .get();
    if (!alloc || alloc.graderId !== user.id) throw new AccessDeniedError("This student is not allocated to you");
    if (alloc.overrideConfirmed || isArchived(tx, taskId)) return;
    tx.update(allocations).set({ overrideConfirmed: true }).where(eq(allocations.id, alloc.id)).run();
    audit(tx, { actorId: user.id, action: "allocation.rotation_confirmed", target: `task:${taskId}/student:${studentId}` }, now);
  });
}

/**
 * PLAN §3 rotation: the holder graded (or held, S46) this student on an earlier task and has not confirmed opening them yet
 * (a current grade on this task means that already happened). The review page asks first; analysis, drafts and
 * saves refuse until then, since the page is not the only way to reach them.
 */
export function rotationUnconfirmed(db: Pick<Db, "select">, userId: number, taskId: number, studentId: number): boolean {
  return unconfirmedPairs(db, userId, taskId, studentId) !== null;
}

/** The holder's earlier pairs with the student while they still need confirming (null: nothing to confirm). */
function unconfirmedPairs(db: Pick<Db, "select">, userId: number, taskId: number, studentId: number): PriorGrading[] | null {
  const alloc = db.select().from(allocations).where(and(eq(allocations.taskId, taskId), eq(allocations.studentId, studentId))).get();
  if (!alloc || alloc.graderId !== userId || alloc.overrideConfirmed) return null;
  const graded = db
    .select({ id: grades.id })
    .from(grades)
    .where(and(eq(grades.taskId, taskId), eq(grades.studentId, studentId), eq(grades.isCurrent, true)))
    .get();
  if (graded) return null;
  // S27: a strong or medium repeat (the previous task, or two back) asks first; three back is only a note. S46: an
  // earlier allocation not graded yet counts the same
  const pairs = (priorGradings(db, taskId, [studentId]).get(studentId) ?? []).filter((g) => gradedBy(g, userId));
  return needsRotationConfirm(closestDistance(pairs)) ? pairs : null;
}

export function assertRotationConfirmed(db: Pick<Db, "select">, userId: number, taskId: number, studentId: number): void {
  const pairs = unconfirmedPairs(db, userId, taskId, studentId);
  if (pairs) {
    const said = onlyAssigned(pairs) ? "This student was assigned to you before (not graded yet)" : "You graded this student before";
    throw new DomainError("rotation_unconfirmed", `${said} — open them from your queue and confirm first`);
  }
}

/**
 * Viewing the student's work — the review page with `?view=1`, the file / original / peer routes — waits for the
 * rotation confirmation too, for the grader holding the student. Admins and a grader's read-only own grade are
 * unaffected; archived courses have nothing to confirm.
 */
export function assertRotationConfirmedToView(db: Pick<Db, "select">, access: StudentAccess, taskId: number, studentId: number): void {
  if (access.via !== "allocated" || isArchived(db, taskId)) return;
  assertRotationConfirmed(db, access.user.id, taskId, studentId);
}

/** First time the holder opens the review workspace (grading time starts; the queue shows "in progress"). */
export function markOpened(db: Db, actor: Actor, taskId: number, studentId: number, now = new Date()): void {
  const alloc = db.select().from(allocations).where(and(eq(allocations.taskId, taskId), eq(allocations.studentId, studentId))).get();
  if (!alloc || alloc.graderId !== actor.id || alloc.openedAt || isArchived(db, taskId)) return;
  // still theirs: the deadline's evening-out (S38) may have moved it since the read
  db.update(allocations)
    .set({ openedAt: now })
    .where(and(eq(allocations.id, alloc.id), eq(allocations.graderId, actor.id), isNull(allocations.openedAt)))
    .run();
}
