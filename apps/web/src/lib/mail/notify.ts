import { and, asc, eq, gte, or } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { activeAdmins } from "@/lib/auth/admin-rules";
import { assertAdmin } from "@/lib/auth/authorize";
import { resolveOpenProposals } from "@/lib/auth/governance";
import { baseUrl } from "@/lib/auth/invites";
import { type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { adminRemovalProposals, allocations, grades, tasks, users } from "@/lib/db/schema";
import { assertTaskWritable } from "@/lib/moodle/course-guard";
import { emailEnabled, setEmailPref } from "@/lib/notify/prefs";
import { enqueueMail } from "./outbox";
import { importedDoneKeys, importedKey } from "@/lib/history/responses/imported-done";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Proposals live 7 days; look a little beyond that so an expiry is still announced. */
const LOOKBACK_MS = 9 * DAY_MS;

/**
 * Queue governance mails for proposals that were opened or closed and haven't been announced yet.
 * Idempotent (one mail per proposal × recipient × event), so it can run after every admin action and on every
 * sender tick — the tick also settles expired proposals, so an expiry is announced even if nobody votes.
 * Governance mails are mandatory for admins: no opt-out applies.
 */
export function notifyGovernance(db: Db, now: Date = new Date()): number {
  db.transaction((tx) => resolveOpenProposals(tx, now), { behavior: "immediate" });
  const link = `${baseUrl()}/admin/users#governance`;
  let queued = 0;
  const since = new Date(now.getTime() - LOOKBACK_MS);
  const proposals = db
    .select()
    .from(adminRemovalProposals)
    .where(or(gte(adminRemovalProposals.createdAt, since), gte(adminRemovalProposals.closedAt, since)))
    .orderBy(asc(adminRemovalProposals.id))
    .all();
  const names = new Map(db.select({ id: users.id, name: users.fullName }).from(users).all().map((u) => [u.id, u.name]));
  const emailOf = new Map(db.select({ id: users.id, email: users.email }).from(users).all().map((u) => [u.id, u.email]));
  for (const p of proposals) {
    // the electorate: admins who were already admins when it opened (the target is never part of it)
    const electorate = activeAdmins(db, p.createdAt).filter((a) => a.id !== p.targetId);
    const targetName = names.get(p.targetId) ?? "an admin";
    for (const voter of electorate) {
      const to = emailOf.get(voter.id);
      if (!to) continue;
      if (voter.id !== p.proposerId) {
        const id = enqueueMail(
          db,
          to,
          "governance_opened",
          { proposalId: p.id, proposerName: names.get(p.proposerId) ?? "An admin", targetName, action: p.action, expiresAt: p.expiresAt.toISOString(), link },
          { dedupeKey: `governance.opened:${p.id}:${voter.id}` },
          now,
        );
        if (id) queued += 1;
      }
      if (p.status !== "open") {
        const id = enqueueMail(
          db,
          to,
          "governance_decided",
          { proposalId: p.id, targetName, action: p.action, outcome: p.status, link },
          { dedupeKey: `governance.decided:${p.id}:${voter.id}` },
          now,
        );
        if (id) queued += 1;
      }
    }
  }
  return queued;
}

export interface ReminderResult {
  /** Reminder mails queued now. */
  queued: number;
  /** Graders with students left who switched reminders off. */
  optedOut: number;
  /** Graders with students left who were already reminded today (nothing new queued). */
  alreadyToday: number;
  /** Graders with nothing left to grade. */
  nothingLeft: number;
}

/**
 * Admin-triggered "Remind graders" for one task: every active grader with ungraded allocated students gets
 * "N students left for Task X", unless they switched reminders off. One mail per grader per task per day.
 */
export function remindGraders(db: Db, actor: Actor, taskId: number, now: Date = new Date()): ReminderResult {
  return db.transaction(
    (tx) => {
      assertAdmin(tx, actor);
      const course = assertTaskWritable(tx, taskId);
      const task = tx.select().from(tasks).where(eq(tasks.id, taskId)).get()!;
      if (task.removedAt) throw new DomainError("task_removed", "This assignment was removed from Moodle.");
      const link = `${baseUrl()}/queue/${taskId}`;
      const day = now.toISOString().slice(0, 10);
      const result: ReminderResult = { queued: 0, optedOut: 0, alreadyToday: 0, nothingLeft: 0 };
      const graders = tx.select().from(users).where(eq(users.active, true)).orderBy(asc(users.id)).all();
      const done = new Set(
        tx
          .select({ studentId: grades.studentId })
          .from(grades)
          .where(and(eq(grades.taskId, taskId), eq(grades.isCurrent, true)))
          .all()
          .map((g) => g.studentId),
      );
      // S27: graded on the responses sheet (not resubmitted since) is done too
      const imported = importedDoneKeys(tx, [taskId]);
      const left = new Map<number, number>();
      for (const a of tx.select().from(allocations).where(eq(allocations.taskId, taskId)).all()) {
        if (!done.has(a.studentId) && !imported.has(importedKey(taskId, a.studentId))) left.set(a.graderId, (left.get(a.graderId) ?? 0) + 1);
      }
      for (const g of graders) {
        const remaining = left.get(g.id) ?? 0;
        if (remaining === 0) {
          result.nothingLeft += 1;
          continue;
        }
        if (!emailEnabled(tx, g.id, "grade_due")) {
          result.optedOut += 1;
          continue;
        }
        const id = enqueueMail(
          tx,
          g.email,
          "grading_reminder",
          { taskTitle: task.title, courseName: course.name, remaining, link },
          { createdBy: actor.id, dedupeKey: `reminder:${taskId}:${g.id}:${day}` },
          now,
        );
        if (id) result.queued += 1;
        else result.alreadyToday += 1;
      }
      audit(tx, { actorId: actor.id, action: "mail.remind", target: `task:${taskId}`, meta: { ...result } }, now);
      return result;
    },
    { behavior: "immediate" },
  );
}

/** Switch grading reminders on or off for yourself (the `grade_due` email preference since S20). */
export function setRemindersOptOut(db: Db, userId: number, optOut: boolean, now: Date = new Date()): void {
  setEmailPref(db, userId, "grade_due", !optOut, now);
}
