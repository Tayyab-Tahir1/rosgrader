import { SqliteError } from "better-sqlite3";
import { and, eq, TransactionRollbackError } from "drizzle-orm";
import { ZodError } from "zod";
import { baseUrl } from "@/lib/auth/invites";
import { DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { courses, type NotificationPayload, notifications, students, tasks, users } from "@/lib/db/schema";
import { enqueueMail } from "@/lib/mail/outbox";
import type { TemplateData, TemplateName } from "@/lib/mail/templates";
import { effectiveGradeBy, tallinnDay } from "./grade-by";
import { isEmailKind, isMandatoryMailKind, type NotifyKind } from "./kinds";
import { emailEnabled } from "./prefs";

export type Writer = Pick<Db, "select" | "insert" | "update">;

type MailSpec = { [T in TemplateName]: { template: T; data: TemplateData<T> } }[TemplateName];

/*
 * DEDUPE SOURCE OF TRUTH: the `notifications` row (unique per user + dedupe key) — never `mail_outbox.dedupe_key`.
 * A mail is queued only right after that row is written for the first time, so a pruned outbox row (S13 retention), a
 * switched-off kind or a skipped mail can never let the same event mail again. Retention of `notifications` must keep
 * the rows of live tasks (the tick re-derives review_waiting / grade_due from them every 30 s).
 */

/** What one person receives for one event. */
interface Delivery {
  userId: number;
  /** Unique per person (the notifications row decides); also stored as the outbox dedupe key. */
  dedupeKey: string;
  payload: NotificationPayload;
  /** Built only when an email is due (the link needs the absolute base URL). */
  mail?: () => MailSpec;
}

/**
 * Events, already resolved by the emitter. Students appear by code only — in the app as in the mail.
 * `actorId`: the person whose action caused it; they get the in-app row but never an email about their own action.
 */
export type NotifyEvent =
  | { kind: "assigned"; taskId: number; actionKey: string; actorId: number; counts: ReadonlyMap<number, number> }
  | { kind: "unassigned"; taskId: number; studentId: number; fromGraderId: number; actionKey: string; actorId: number }
  | { kind: "resubmitted"; taskId: number; studentId: number; graderId: number; submissionKey: string; status: "submitted" | "reopened" }
  | { kind: "review_returned"; taskId: number; graderId: number; actorId: number; dedupeKey: string; mail: Extract<MailSpec, { template: "review_returned" | "review_edited" }> }
  | {
      kind: "review_waiting";
      taskId: number;
      reviewerId: number;
      dedupeKey: string;
      data: Omit<TemplateData<"review_waiting">, "taskTitle" | "courseName" | "link">;
    }
  | { kind: "grade_due"; taskId: number; graderId: number; stage: "soon" | "today"; remaining: number; gradeBy: Date; daysLeft: number }
  | { kind: "drop_needs_reassign"; taskId: number; studentId: number; dropId: number; actorId: number }
  | { kind: "invite_accepted"; userId: number; inviteId: number }
  /** S33: Moodle access alerts (mandatory mail); `dedupeKey` gives each person's key. */
  | { kind: "moodle_access"; userIds: readonly number[]; dedupeKey: (userId: number) => string; title: string; body: string; mail: TemplateData<"moodle_access"> };

interface TaskInfo {
  title: string;
  courseName: string;
  gradeBy: Date | null;
}

function taskInfo(db: Writer, taskId: number): TaskInfo {
  const row = db
    .select({ title: tasks.title, courseName: courses.name, gradeByAt: tasks.gradeByAt, dueAt: tasks.dueAt })
    .from(tasks)
    .innerJoin(courses, eq(courses.id, tasks.courseId))
    .where(eq(tasks.id, taskId))
    .get();
  return { title: row?.title ?? "a task", courseName: row?.courseName ?? "", gradeBy: row ? effectiveGradeBy(row) : null };
}

const codeOf = (db: Writer, studentId: number) =>
  db.select({ code: students.code }).from(students).where(eq(students.id, studentId)).get()?.code ?? "(no code)";
const nameOf = (db: Writer, userId: number) => db.select({ name: users.fullName }).from(users).where(eq(users.id, userId)).get()?.name ?? "Someone";
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const activeAdminIds = (db: Writer) =>
  db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, "admin"), eq(users.active, true)))
    .all()
    .map((u) => u.id);

function deliveries(db: Writer, e: NotifyEvent): Delivery[] {
  switch (e.kind) {
    case "assigned": {
      const t = taskInfo(db, e.taskId);
      const link = `/queue/${e.taskId}`;
      return [...e.counts].map(([userId, count]) => ({
        userId,
        dedupeKey: `assigned:${e.actionKey}:${userId}`,
        payload: { title: `${plural(count, "new student")} in ${t.title}`, body: `${nameOf(db, e.actorId)} assigned ${plural(count, "student")} to you.`, link },
        mail: () => ({ template: "students_assigned", data: { taskTitle: t.title, courseName: t.courseName, count, gradeBy: t.gradeBy?.toISOString() ?? null, link: baseUrl() + link } }),
      }));
    }
    case "unassigned": {
      const t = taskInfo(db, e.taskId);
      const code = codeOf(db, e.studentId);
      return [{ userId: e.fromGraderId, dedupeKey: `unassigned:${e.actionKey}:${e.fromGraderId}`, payload: { title: `Student ${code} moved away`, body: `${nameOf(db, e.actorId)} moved student ${code} in ${t.title} to another grader.`, link: `/queue/${e.taskId}` } }];
    }
    case "resubmitted": {
      const t = taskInfo(db, e.taskId);
      const code = codeOf(db, e.studentId);
      const reopened = e.status === "reopened";
      const link = `/queue/${e.taskId}`;
      return [
        {
          userId: e.graderId,
          dedupeKey: `resubmitted:${e.submissionKey}:${e.graderId}`,
          payload: { title: reopened ? `Student ${code}: submission reopened` : `Student ${code} resubmitted`, body: `${t.title}: ${reopened ? "reopened in Moodle" : "a new version needs a re-check"}.`, link },
          mail: () => ({ template: "submission_resubmitted", data: { studentCode: code, taskTitle: t.title, reopened, link: baseUrl() + link } }),
        },
      ];
    }
    case "review_returned": {
      const d = e.mail.data;
      const returned = e.mail.template === "review_returned";
      return [
        {
          userId: e.graderId,
          dedupeKey: e.dedupeKey,
          payload: { title: returned ? `Grade returned: student ${d.studentCode}` : `Grade edited: student ${d.studentCode}`, body: `${d.taskTitle} — ${d.reviewerName} ${returned ? "returned your grade with a note" : "edited and approved your grade"}.`, link: `/queue/${e.taskId}` },
          mail: () => e.mail,
        },
      ];
    }
    case "review_waiting": {
      const t = taskInfo(db, e.taskId);
      const link = `/admin/review?task=${e.taskId}`;
      const title = e.data.reason === "complete" ? `${t.title} is fully graded` : `${t.title} is due today`;
      const body = `${plural(e.data.waiting, "grade")} waiting for your review${e.data.notGraded > 0 ? `, ${plural(e.data.notGraded, "student")} not graded yet` : ""}.`;
      return [{ userId: e.reviewerId, dedupeKey: e.dedupeKey, payload: { title, body, link }, mail: () => ({ template: "review_waiting", data: { ...e.data, taskTitle: t.title, courseName: t.courseName, link: baseUrl() + link } }) }];
    }
    case "grade_due": {
      const t = taskInfo(db, e.taskId);
      const link = `/queue/${e.taskId}`;
      return [
        {
          userId: e.graderId,
          // the date is part of the key: moving the grade-by date arms the reminders again
          dedupeKey: `grade_due:${e.taskId}:${tallinnDay(e.gradeBy)}:${e.stage}:${e.graderId}`,
          payload: { title: `${plural(e.remaining, "student")} left in ${t.title}`, body: `Grading is due ${e.daysLeft <= 0 ? "today" : e.daysLeft === 1 ? "tomorrow" : `in ${e.daysLeft} days`}.`, link },
          mail: () => ({ template: "grade_due", data: { taskTitle: t.title, courseName: t.courseName, remaining: e.remaining, gradeBy: e.gradeBy.toISOString(), stage: e.stage, link: baseUrl() + link } }),
        },
      ];
    }
    case "drop_needs_reassign": {
      const t = taskInfo(db, e.taskId);
      const code = codeOf(db, e.studentId);
      const payload = { title: `Student ${code} needs a new grader`, body: `${nameOf(db, e.actorId)} dropped student ${code} in ${t.title}.`, link: `/admin/tasks/${e.taskId}/allocation` };
      return activeAdminIds(db)
        .filter((id) => id !== e.actorId)
        .map((userId) => ({ userId, dedupeKey: `drop:${e.dropId}:${userId}`, payload }));
    }
    case "invite_accepted": {
      const u = db.select({ name: users.fullName, role: users.role }).from(users).where(eq(users.id, e.userId)).get();
      const payload = { title: `${u?.name ?? "Someone"} joined`, body: `${u?.name ?? "Someone"} accepted an invitation and joined as ${u?.role === "admin" ? "an admin" : "a grader"}.`, link: "/admin/users" };
      return activeAdminIds(db)
        .filter((id) => id !== e.userId)
        .map((userId) => ({ userId, dedupeKey: `invite_accepted:${e.inviteId}:${userId}`, payload }));
    }
    case "moodle_access": {
      const payload = { title: e.title, body: e.body, link: "/admin/moodle" };
      return e.userIds.map((userId) => ({ userId, dedupeKey: e.dedupeKey(userId), payload, mail: () => ({ template: "moodle_access", data: e.mail }) }));
    }
  }
}

const actorOfEvent = (e: NotifyEvent): number | null => ("actorId" in e ? e.actorId : null);

/**
 * The one entry point (PLAN §3 Notifications, S20). Runs inside the caller's transaction: writes the in-app rows and,
 * for email kinds the person kept on, queues the mail through `enqueueMail` (so safe mode applies unchanged).
 * Inactive users get nothing; a repeated event changes nothing. Returns the number of in-app rows written.
 */
export function notify(db: Writer, event: NotifyEvent, now: Date = new Date()): number {
  const actorId = actorOfEvent(event);
  let written = 0;
  for (const d of deliveries(db, event)) {
    const user = db.select({ email: users.email, active: users.active }).from(users).where(eq(users.id, d.userId)).get();
    if (!user?.active) continue;
    const inserted = db
      .insert(notifications)
      .values({ userId: d.userId, kind: event.kind, payload: d.payload, dedupeKey: d.dedupeKey, createdAt: now })
      .onConflictDoNothing()
      .returning({ id: notifications.id })
      .all();
    if (inserted.length === 0) continue;
    written += 1;
    if (!d.mail || d.userId === actorId) continue;
    if (!isMandatoryMailKind(event.kind) && (!isEmailKind(event.kind) || !emailEnabled(db, d.userId, event.kind))) continue;
    try {
      const spec = d.mail();
      enqueueMail(db, user.email, spec.template as TemplateName, spec.data as TemplateData<TemplateName>, { createdBy: actorId, dedupeKey: d.dedupeKey }, now);
    } catch (error) {
      // A mail that cannot be queued (refused address or payload, missing secret key, …) never undoes the action that
      // caused the event: the in-app row stays and the mail is skipped. A rollback request and any SQLite engine error
      // (disk full, I/O) propagate: the action must not commit with its mail silently lost (the row is the dedupe source).
      if (error instanceof TransactionRollbackError || error instanceof SqliteError) throw error;
      const reason = error instanceof DomainError ? error.code : error instanceof ZodError ? "invalid payload" : error instanceof Error ? error.message : "unknown error";
      console.error(`[notify] ${event.kind} mail to user ${d.userId} not queued: ${reason}`);
    }
  }
  return written;
}

export type { NotifyKind };
