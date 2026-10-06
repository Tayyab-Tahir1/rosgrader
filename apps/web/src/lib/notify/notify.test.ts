import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db/db";
import { mailOutbox, notifications, users } from "@/lib/db/schema";
import { makeCourse, makeStudents, makeTask, makeUser } from "@/lib/allocation/testing/synthetic";
import { renderQueued } from "@/lib/mail/outbox";
import { memoryDb, testEnv } from "@/test/helpers";
import { listNotifications, markAllRead, openNotification, unreadCount } from "./inbox";
import { EMAIL_KINDS } from "./kinds";
import { notify } from "./notify";
import { emailEnabled, emailPrefsOf, setEmailPref } from "./prefs";

/** The `notify` entry point: in-app rows, email per kind and prefs, dedupe, safe mode, student privacy. */
const T0 = new Date("2026-10-05T09:00:00Z");
let db: Db;

const mails = (to?: string) => db.select().from(mailOutbox).all().filter((m) => !to || m.toAddress === to);
const inApp = (userId: number) => db.select().from(notifications).where(eq(notifications.userId, userId)).all();

function world(opts: { safe?: boolean } = {}) {
  db = memoryDb(opts);
  const admin = makeUser(db, "admin", "Admin One", "admin1@example.test");
  const grader = makeUser(db, "grader", "Grader A", "ga@example.test");
  const course = makeCourse(db, 37892);
  const task = makeTask(db, course.id, "Task 4.1: Robot visualization", 1, new Date("2026-10-01T20:59:00Z"));
  const [student] = makeStudents(db, course.id, 1, 0);
  return { admin, grader, course, task, student };
}

beforeEach(() => {
  testEnv();
});

describe("notify — email kinds and prefs", () => {
  it("assigned: one in-app row and one email per grader for the action, with the count and the task", () => {
    const w = world();
    notify(db, { kind: "assigned", taskId: w.task.id, actionKey: "run:1", actorId: w.admin.id, counts: new Map([[w.grader.id, 7]]) }, T0);
    expect(inApp(w.grader.id)).toHaveLength(1);
    const [mail] = mails(w.grader.email);
    expect(mail.template).toBe("students_assigned");
    expect(mail.dedupeKey).toBe(`assigned:run:1:${w.grader.id}`);
    const text = renderQueued(mail).text;
    expect(text).toContain("7 new students");
    expect(text).toContain("Task 4.1");
    expect(text).toContain(`https://rosgrader.example.test/queue/${w.task.id}`);
  });

  it("the same event twice writes nothing new (in-app and outbox dedupe)", () => {
    const w = world();
    const event = { kind: "assigned", taskId: w.task.id, actionKey: "run:1", actorId: w.admin.id, counts: new Map([[w.grader.id, 2]]) } as const;
    notify(db, event, T0);
    notify(db, event, T0);
    expect(inApp(w.grader.id)).toHaveLength(1);
    expect(mails(w.grader.email)).toHaveLength(1);
  });

  it("a kind switched off in the profile: the in-app row stays, no email", () => {
    const w = world();
    setEmailPref(db, w.grader.id, "assigned", false, T0);
    notify(db, { kind: "assigned", taskId: w.task.id, actionKey: "run:2", actorId: w.admin.id, counts: new Map([[w.grader.id, 1]]) }, T0);
    expect(inApp(w.grader.id)).toHaveLength(1);
    expect(mails(w.grader.email)).toHaveLength(0);
  });

  it("every email kind is on by default and can be switched off and on again", () => {
    const w = world();
    for (const kind of EMAIL_KINDS) expect(emailEnabled(db, w.grader.id, kind)).toBe(true);
    setEmailPref(db, w.grader.id, "grade_due", false, T0);
    expect(emailPrefsOf(db, w.grader.id).grade_due).toBe(false);
    setEmailPref(db, w.grader.id, "grade_due", true, T0);
    expect(emailEnabled(db, w.grader.id, "grade_due")).toBe(true);
  });

  it("grade_due off also keeps the legacy reminders_opt_out column in step (rollback safety)", () => {
    const w = world();
    setEmailPref(db, w.grader.id, "grade_due", false, T0);
    expect(db.select().from(users).where(eq(users.id, w.grader.id)).get()!.remindersOptOut).toBe(true);
  });

  it("app-only kinds (unassigned) never queue mail", () => {
    const w = world();
    notify(db, { kind: "unassigned", taskId: w.task.id, studentId: w.student.id, fromGraderId: w.grader.id, actionKey: "move:9", actorId: w.admin.id }, T0);
    expect(inApp(w.grader.id)).toHaveLength(1);
    expect(mails()).toHaveLength(0);
  });

  it("deactivated users get neither an in-app row nor a mail", () => {
    const w = world();
    db.update(users).set({ active: false }).where(eq(users.id, w.grader.id)).run();
    notify(db, { kind: "assigned", taskId: w.task.id, actionKey: "run:3", actorId: w.admin.id, counts: new Map([[w.grader.id, 1]]) }, T0);
    expect(inApp(w.grader.id)).toHaveLength(0);
    expect(mails()).toHaveLength(0);
  });

  it("a recipient whose stored address cannot be mailed keeps the in-app row and does not fail the action", () => {
    const w = world();
    db.update(users).set({ email: "not-an-address" }).where(eq(users.id, w.grader.id)).run();
    expect(() => notify(db, { kind: "assigned", taskId: w.task.id, actionKey: "run:8", actorId: w.admin.id, counts: new Map([[w.grader.id, 1]]) }, T0)).not.toThrow();
    expect(inApp(w.grader.id)).toHaveLength(1);
    expect(mails()).toHaveLength(0);
  });
});

describe("notify — failures and dedupe", () => {
  it("without the secret key the mail is skipped, the in-app row stays and the action is not aborted", () => {
    const w = world();
    const key = process.env.ROSGRADER_SECRET_KEY;
    delete process.env.ROSGRADER_SECRET_KEY;
    try {
      expect(() => notify(db, { kind: "assigned", taskId: w.task.id, actionKey: "run:9", actorId: w.admin.id, counts: new Map([[w.grader.id, 1]]) }, T0)).not.toThrow();
    } finally {
      process.env.ROSGRADER_SECRET_KEY = key;
    }
    expect(inApp(w.grader.id)).toHaveLength(1);
    expect(mails()).toHaveLength(0);
  });

  it("a pruned outbox row never lets the same event mail twice (notifications are the dedupe source)", () => {
    const w = world();
    const event = { kind: "assigned", taskId: w.task.id, actionKey: "run:10", actorId: w.admin.id, counts: new Map([[w.grader.id, 2]]) } as const;
    notify(db, event, T0);
    db.delete(mailOutbox).run();
    notify(db, event, T0);
    expect(mails()).toHaveLength(0);
  });

  it("an event first seen with email off is not mailed later when email is switched back on", () => {
    const w = world();
    const event = { kind: "assigned", taskId: w.task.id, actionKey: "run:11", actorId: w.admin.id, counts: new Map([[w.grader.id, 2]]) } as const;
    setEmailPref(db, w.grader.id, "assigned", false, T0);
    notify(db, event, T0);
    setEmailPref(db, w.grader.id, "assigned", true, T0);
    notify(db, event, T0);
    expect(mails()).toHaveLength(0);
  });
});

describe("notify — safe mode", () => {
  it("in-app always works; the mail is stored suppressed", () => {
    const w = world({ safe: true });
    notify(db, { kind: "assigned", taskId: w.task.id, actionKey: "run:4", actorId: w.admin.id, counts: new Map([[w.grader.id, 3]]) }, T0);
    expect(inApp(w.grader.id)).toHaveLength(1);
    expect(mails(w.grader.email).map((m) => m.status)).toEqual(["suppressed"]);
  });

  it("an allowlisted address is queued for delivery", () => {
    const w = world({ safe: true });
    process.env.ROSGRADER_SAFE_MAIL_TO = w.grader.email;
    try {
      notify(db, { kind: "assigned", taskId: w.task.id, actionKey: "run:5", actorId: w.admin.id, counts: new Map([[w.grader.id, 3]]) }, T0);
      expect(mails(w.grader.email).map((m) => m.status)).toEqual(["queued"]);
    } finally {
      delete process.env.ROSGRADER_SAFE_MAIL_TO;
    }
  });
});

describe("notify — privacy", () => {
  it("emails identify students by code only: never the name or the email (HTML and text)", () => {
    const w = world();
    const grade = { kind: "resubmitted", taskId: w.task.id, studentId: w.student.id, graderId: w.grader.id, submissionKey: "sub:1:abc:submitted", status: "submitted" } as const;
    notify(db, grade, T0);
    const [mail] = mails(w.grader.email);
    const rendered = renderQueued(mail);
    for (const part of [rendered.subject, rendered.text, rendered.html]) {
      expect(part).not.toContain(w.student.fullName);
      expect(part).not.toContain(w.student.email!);
    }
    expect(rendered.text).toContain(w.student.code!);
  });
});

describe("inbox", () => {
  it("never renders a stored link that is not a plain app path", () => {
    const w = world();
    for (const [i, link] of ["/queue/1", "//evil.example", "/\\evil.example", "javascript:alert(1)", "https://evil.example", "/a b"].entries()) {
      db.insert(notifications).values({ userId: w.grader.id, kind: "assigned", payload: { title: "t", body: "b", link }, dedupeKey: `l${i}`, createdAt: T0 }).run();
    }
    expect(listNotifications(db, w.grader.id).map((n) => n.link).sort()).toEqual(["/notifications", "/notifications", "/notifications", "/notifications", "/notifications", "/queue/1"]);
  });

  it("admin-only kinds are hidden from a user who is no longer an admin", () => {
    const w = world();
    const other = makeUser(db, "admin", "Admin Two", "admin2@example.test");
    notify(db, { kind: "invite_accepted", userId: w.grader.id, inviteId: 1 }, T0);
    expect(unreadCount(db, other.id)).toBe(1);
    db.update(users).set({ role: "grader" }).where(eq(users.id, other.id)).run();
    expect(unreadCount(db, other.id)).toBe(0);
    expect(listNotifications(db, other.id)).toEqual([]);
  });

  it("lists newest first, counts unread, and mark-all-read clears the count for that user only", () => {
    const w = world();
    const other = makeUser(db, "grader", "Grader B", "gb@example.test");
    const counts = new Map([
      [w.grader.id, 1],
      [other.id, 1],
    ]);
    notify(db, { kind: "assigned", taskId: w.task.id, actionKey: "run:6", actorId: w.admin.id, counts }, T0);
    notify(db, { kind: "assigned", taskId: w.task.id, actionKey: "run:7", actorId: w.admin.id, counts }, new Date(T0.getTime() + 1000));
    expect(unreadCount(db, w.grader.id)).toBe(2);
    const list = listNotifications(db, w.grader.id);
    expect(list[0].createdAt.getTime()).toBeGreaterThan(list[1].createdAt.getTime());
    expect(list[0].link).toBe(`/queue/${w.task.id}`);
    markAllRead(db, w.grader.id, T0);
    expect(unreadCount(db, w.grader.id)).toBe(0);
    expect(unreadCount(db, other.id)).toBe(2);
  });

  it("S34: opening one notification marks only that one read and leads to its page", () => {
    const w = world();
    const other = makeUser(db, "grader", "Grader B", "gb@example.test");
    notify(db, { kind: "assigned", taskId: w.task.id, actionKey: "run:8", actorId: w.admin.id, counts: new Map([[w.grader.id, 1]]) }, T0);
    notify(db, { kind: "assigned", taskId: w.task.id, actionKey: "run:9", actorId: w.admin.id, counts: new Map([[w.grader.id, 1]]) }, new Date(T0.getTime() + 1000));
    const [newest, older] = listNotifications(db, w.grader.id);
    const later = new Date(T0.getTime() + 5000);
    // someone else's id, an unknown one and a malformed one change nothing
    expect(openNotification(db, other.id, newest.id, later)).toBe("/notifications");
    expect(openNotification(db, w.grader.id, 99_999, later)).toBe("/notifications");
    expect(openNotification(db, w.grader.id, Number.NaN, later)).toBe("/notifications");
    expect(unreadCount(db, w.grader.id)).toBe(2);

    expect(openNotification(db, w.grader.id, newest.id, later)).toBe(`/queue/${w.task.id}`);
    const after = listNotifications(db, w.grader.id);
    expect(after.find((n) => n.id === newest.id)!.readAt).toEqual(later);
    expect(after.find((n) => n.id === older.id)!.readAt).toBeNull();
    expect(unreadCount(db, w.grader.id)).toBe(1);
    // opening it again keeps the first read time
    openNotification(db, w.grader.id, newest.id, new Date(T0.getTime() + 9000));
    expect(listNotifications(db, w.grader.id).find((n) => n.id === newest.id)!.readAt).toEqual(later);
  });

  it("S34: an unsafe stored link still leads only back to the list", () => {
    const w = world();
    db.insert(notifications).values({ userId: w.grader.id, kind: "assigned", payload: { title: "t", body: "b", link: "//evil.example" }, dedupeKey: "unsafe", createdAt: T0 }).run();
    const [n] = listNotifications(db, w.grader.id);
    expect(openNotification(db, w.grader.id, n.id, T0)).toBe("/notifications");
    expect(unreadCount(db, w.grader.id)).toBe(0);
  });
});
