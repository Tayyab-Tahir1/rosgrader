import { SqliteError } from "better-sqlite3";
import { and, eq, gte, TransactionRollbackError } from "drizzle-orm";
import { ZodError } from "zod";
import { baseUrl } from "@/lib/auth/invites";
import { DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { courses, distributionRuns, type NotificationPayload, notifications, students, tasks, users } from "@/lib/db/schema";
import { enqueueMail } from "@/lib/mail/outbox";
import type { TemplateData, TemplateName } from "@/lib/mail/templates";
import { DAY_MS, effectiveGradeBy, tallinnDay } from "./grade-by";
import { isEmailKind, isMandatoryMailKind, type NotifyKind } from "./kinds";
import { emailEnabled } from "./prefs";

export type Writer = Pick<Db, "select" | "insert" | "update">;

type MailSpec = { [T in TemplateName]: { template: T; data: TemplateData<T> } }[TemplateName];
type DistributionData = Omit<TemplateData<"distribution_status">, "taskTitle" | "courseName" | "link">;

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
  /**
   * S37: a repeat of the key updates the row (new text, unread again, moved to now) instead of being ignored; the mail
   * goes only with the first row.
   */
  refresh?: boolean;
}

/**
 * Events, already resolved by the emitter. Students appear by code only — in the app as in the mail.
 * `actorId`: the person whose action caused it; they get the in-app row but never an email about their own action.
 */
export type NotifyEvent =
  /** `actorId` null: S37 automatic distribution (no person acted; everyone may get the mail, at most once a day per task). */
  | { kind: "assigned"; taskId: number; actionKey: string; actorId: number | null; counts: ReadonlyMap<number, number> }
  | { kind: "unassigned"; taskId: number; studentId: number; fromGraderId: number; actionKey: string; actorId: number }
  /** S38: automatic distribution evened the split out after the deadline and moved `count` unopened students away. */
  | { kind: "unassigned"; taskId: number; fromGraderId: number; count: number; actionKey: string; actorId: null }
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
  | { kind: "moodle_access"; userIds: readonly number[]; dedupeKey: (userId: number) => string; title: string; body: string; mail: TemplateData<"moodle_access"> }
  /** S37: to every admin after a task's deadline — the automatic summary, or the manual "ready to distribute" reminder. */
  | { kind: "distribution"; taskId: number; dedupeKey: (userId: number) => string; data: Omit<TemplateData<"distribution_status">, "taskTitle" | "courseName" | "link"> };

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

/** Students each grader got from automatic runs on this task during Tallinn `day` (the current run included). */
function automaticToday(db: Writer, taskId: number, day: string, now: Date): Map<number, number> {
  const out = new Map<number, number>();
  const runs = db
    .select({ counts: distributionRuns.counts, createdAt: distributionRuns.createdAt })
    .from(distributionRuns)
    .where(and(eq(distributionRuns.taskId, taskId), eq(distributionRuns.automatic, true), gte(distributionRuns.createdAt, new Date(now.getTime() - 2 * DAY_MS))))
    .all();
  for (const run of runs) {
    if (tallinnDay(run.createdAt) !== day) continue;
    for (const [g, n] of Object.entries(run.counts)) out.set(Number(g), (out.get(Number(g)) ?? 0) + n);
  }
  return out;
}

function distributionPayload(title: string, d: DistributionData, link: string): NotificationPayload {
  const extra = [
    d.waiting > 0 ? `${plural(d.waiting, "student")} still on an extension` : null,
    d.needsAdmin > 0 ? `${plural(d.needsAdmin, "student")} need${d.needsAdmin === 1 ? "s" : ""} a grader chosen by an admin (dropped or held by a deactivated user)` : null,
  ].filter(Boolean);
  const tail = extra.length > 0 ? ` ${extra.join("; ")}.` : "";
  if (d.mode === "automatic") {
    return { title: `${title}: deadline passed`, body: `${plural(d.allocated, "student")} handed out (automatic distribution); late work is assigned as it arrives.${tail}`, link };
  }
  return { title: `${title}: ${plural(d.ready, "submission")} to distribute`, body: `The deadline passed and automatic distribution is off — distribute them on the allocation page.${tail}`, link };
}

function deliveries(db: Writer, e: NotifyEvent, now: Date): Delivery[] {
  switch (e.kind) {
    case "assigned": {
      const t = taskInfo(db, e.taskId);
      const link = `/queue/${e.taskId}`;
      const mail = (count: number, automatic: boolean) => (): MailSpec => ({
        template: "students_assigned",
        data: { taskTitle: t.title, courseName: t.courseName, count, gradeBy: t.gradeBy?.toISOString() ?? null, link: baseUrl() + link, automatic },
      });
      if (e.actorId === null) {
        // automatic runs follow submissions as they arrive: one row per grader, task and day that keeps the day's
        // total, and one email (with the first row)
        const day = tallinnDay(now);
        const today = automaticToday(db, e.taskId, day, now);
        return [...e.counts].map(([userId, count]) => {
          const total = today.get(userId) ?? count;
          return {
            userId,
            dedupeKey: `assigned:auto:${e.taskId}:${day}:${userId}`,
            payload: { title: `${plural(total, "new student")} in ${t.title}`, body: `${plural(total, "student")} assigned to you automatically today.`, link },
            mail: mail(count, true),
            refresh: true,
          };
        });
      }
      const actorName = nameOf(db, e.actorId);
      return [...e.counts].map(([userId, count]) => ({
        userId,
        dedupeKey: `assigned:${e.actionKey}:${userId}`,
        payload: { title: `${plural(count, "new student")} in ${t.title}`, body: `${actorName} assigned ${plural(count, "student")} to you.`, link },
        mail: mail(count, false),
      }));
    }
    case "unassigned": {
      const t = taskInfo(db, e.taskId);
      if ("count" in e) {
        return [
          {
            userId: e.fromGraderId,
            dedupeKey: `unassigned:${e.actionKey}:${e.fromGraderId}`,
            payload: {
              title: `${plural(e.count, "student")} moved to other graders`,
              body: `${t.title}: the split was evened out after the deadline. Only students you had not opened were moved.`,
              link: `/queue/${e.taskId}`,
            },
          },
        ];
      }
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
    case "distribution": {
      const t = taskInfo(db, e.taskId);
      const link = `/admin/tasks/${e.taskId}/allocation`;
      const payload = distributionPayload(t.title, e.data, link);
      return activeAdminIds(db).map((userId) => ({
        userId,
        dedupeKey: e.dedupeKey(userId),
        payload,
        mail: () => ({ template: "distribution_status", data: { ...e.data, taskTitle: t.title, courseName: t.courseName, link: baseUrl() + link } }),
      }));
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
  for (const d of deliveries(db, event, now)) {
    const user = db.select({ email: users.email, active: users.active }).from(users).where(eq(users.id, d.userId)).get();
    if (!user?.active) continue;
    if (d.refresh) {
      const updated = db
        .update(notifications)
        .set({ payload: d.payload, readAt: null, createdAt: now })
        .where(and(eq(notifications.userId, d.userId), eq(notifications.dedupeKey, d.dedupeKey)))
        .returning({ id: notifications.id })
        .all();
      if (updated.length > 0) {
        written += 1;
        continue;
      }
    }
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
