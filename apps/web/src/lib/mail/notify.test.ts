import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { makeAllocation, makeCourse, makeGrade, makeStudents, makeTask } from "@/lib/allocation/testing/synthetic";
import { PROPOSAL_TTL_MS, proposeAdminRemoval, voteOnProposal } from "@/lib/auth/governance";
import { AccessDeniedError, type Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { auditLog, courses, mailOutbox, users } from "@/lib/db/schema";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { notifyGovernance, remindGraders, setRemindersOptOut } from "./notify";
import { emailEnabled } from "@/lib/notify/prefs";
import { renderQueued } from "./outbox";

let db: Db;
const T0 = new Date("2026-10-01T10:00:00Z");
const later = (ms: number) => new Date(T0.getTime() + ms);
const DAY = 86_400_000;

function admins(n: number) {
  return Array.from({ length: n }, (_, i) => {
    const u = insertUser(db, "admin", { adminSince: new Date(T0.getTime() - (n - i) * DAY), createdAt: T0 });
    return { user: u, actor: { id: u.id, role: "admin" as const } };
  });
}
const mails = (template?: string) =>
  db.select().from(mailOutbox).all().filter((m) => !template || m.template === template);
const recipients = (template: string) => mails(template).map((m) => m.toAddress).sort();

beforeEach(() => {
  testEnv();
  db = memoryDb();
});

describe("governance notifications", () => {
  it("mails every eligible admin when a proposal opens — not the proposer and not the target", () => {
    const [a, b, c, d] = admins(4);
    proposeAdminRemoval(db, a.actor, d.user.id, "remove", T0);
    expect(notifyGovernance(db, T0)).toBe(2);
    expect(recipients("governance_opened")).toEqual([b.user.email, c.user.email].sort());
    const text = renderQueued(mails("governance_opened")[0]).text;
    expect(text).toContain(d.user.fullName);
    expect(text).toContain(a.user.fullName);
    expect(text).toContain("/admin/users#governance");
  });

  it("announces the decision to all eligible admins once the proposal passes", () => {
    const [a, b, c, d] = admins(4);
    const p = proposeAdminRemoval(db, a.actor, d.user.id, "demote", T0);
    notifyGovernance(db, T0);
    expect(voteOnProposal(db, b.actor, p.id, "yes", later(1000))).toBe("passed");
    notifyGovernance(db, later(2000));
    expect(recipients("governance_decided")).toEqual([a.user.email, b.user.email, c.user.email].sort());
    expect(renderQueued(mails("governance_decided")[0]).text).toContain("passed");
    // the target hears nothing through this channel
    expect(mails().some((m) => m.toAddress === d.user.email)).toBe(false);
  });

  it("is idempotent: running again queues nothing new", () => {
    const [a, , , d] = admins(4);
    proposeAdminRemoval(db, a.actor, d.user.id, "remove", T0);
    notifyGovernance(db, T0);
    const before = mails().length;
    expect(notifyGovernance(db, later(1000))).toBe(0);
    expect(mails()).toHaveLength(before);
  });

  it("announces a rejection and an expiry", () => {
    const [a, b, c, d] = admins(4);
    const p = proposeAdminRemoval(db, a.actor, d.user.id, "remove", T0);
    voteOnProposal(db, b.actor, p.id, "no", later(1000));
    voteOnProposal(db, c.actor, p.id, "no", later(2000));
    notifyGovernance(db, later(3000));
    expect(mails("governance_decided").map((m) => renderQueued(m).text).join()).toContain("rejected");

    const e = admins(3); // a second electorate, new proposal that nobody votes on
    const p2 = proposeAdminRemoval(db, e[0].actor, e[2].user.id, "remove", later(DAY));
    expect(p2.status).toBe("open");
    // expiry is settled and announced by the sender tick alone
    notifyGovernance(db, new Date(later(DAY).getTime() + PROPOSAL_TTL_MS + 1000));
    expect(mails("governance_decided").map((m) => renderQueued(m).text).join()).toContain("expired");
  });

  it("is not affected by the reminder opt-out", () => {
    const [a, b, , d] = admins(4);
    setRemindersOptOut(db, b.user.id, true, T0);
    proposeAdminRemoval(db, a.actor, d.user.id, "remove", T0);
    notifyGovernance(db, T0);
    expect(recipients("governance_opened")).toContain(b.user.email);
  });
});

describe("grading reminders", () => {
  let admin: Actor;
  let g1: ReturnType<typeof insertUser>;
  let g2: ReturnType<typeof insertUser>;
  let g3: ReturnType<typeof insertUser>;
  let taskId: number;
  let courseId: number;

  beforeEach(() => {
    const a = insertUser(db, "admin", { adminSince: T0 });
    admin = { id: a.id, role: "admin" };
    g1 = insertUser(db, "grader");
    g2 = insertUser(db, "grader");
    g3 = insertUser(db, "grader");
    const course = makeCourse(db, 777, "IAS0220_EN_2026_sügis");
    courseId = course.id;
    const task = makeTask(db, course.id, "Task 2", 2, null, T0);
    taskId = task.id;
    const studs = makeStudents(db, course.id, 6, 100, T0);
    // g1: 3 students, 1 graded → 2 left; g2: 2 students, both graded → nothing left; g3: 1 student left; admin: none
    makeAllocation(db, taskId, studs[0].id, g1.id, T0);
    makeAllocation(db, taskId, studs[1].id, g1.id, T0);
    makeAllocation(db, taskId, studs[2].id, g1.id, T0);
    makeGrade(db, taskId, studs[0].id, g1.id, 5);
    makeAllocation(db, taskId, studs[3].id, g2.id, T0);
    makeAllocation(db, taskId, studs[4].id, g2.id, T0);
    makeGrade(db, taskId, studs[3].id, g2.id, 5);
    makeGrade(db, taskId, studs[4].id, g2.id, 5);
    makeAllocation(db, taskId, studs[5].id, g3.id, T0);
  });

  it("tells each grader how many students are left and skips those with nothing to do", () => {
    const r = remindGraders(db, admin, taskId, T0);
    expect(r).toMatchObject({ queued: 2, optedOut: 0, alreadyToday: 0 });
    const byTo = new Map(mails("grading_reminder").map((m) => [m.toAddress, renderQueued(m)]));
    expect(byTo.get(g1.email)?.subject).toBe("2 students left to grade for Task 2");
    expect(byTo.get(g3.email)?.subject).toBe("1 student left to grade for Task 2");
    expect(byTo.has(g2.email)).toBe(false);
    expect(byTo.get(g1.email)?.text).toContain(`/queue/${taskId}`);
    expect(db.select().from(auditLog).all().map((x) => x.action)).toContain("mail.remind");
  });

  it("respects the per-user opt-out", () => {
    setRemindersOptOut(db, g1.id, true, T0);
    const r = remindGraders(db, admin, taskId, T0);
    expect(r).toMatchObject({ queued: 1, optedOut: 1 });
    expect(recipients("grading_reminder")).toEqual([g3.email]);
    setRemindersOptOut(db, g1.id, false, T0);
    expect(remindGraders(db, admin, taskId, later(60_000))).toMatchObject({ queued: 1, alreadyToday: 1 });
  });

  it("doesn't mail the same grader twice in a day", () => {
    remindGraders(db, admin, taskId, T0);
    expect(remindGraders(db, admin, taskId, later(3_600_000))).toMatchObject({ queued: 0, alreadyToday: 2 });
    expect(remindGraders(db, admin, taskId, later(DAY))).toMatchObject({ queued: 2 });
  });

  it("skips deactivated graders", () => {
    db.update(users).set({ active: false }).where(eq(users.id, g1.id)).run();
    expect(remindGraders(db, admin, taskId, T0).queued).toBe(1);
  });

  it("is admin-only and refuses archived courses", () => {
    expect(() => remindGraders(db, { id: g1.id, role: "grader" }, taskId, T0)).toThrow(AccessDeniedError);
    db.update(courses).set({ status: "archived" }).where(eq(courses.id, courseId)).run();
    expect(() => remindGraders(db, admin, taskId, T0)).toThrow(/archived/);
    expect(mails()).toHaveLength(0);
  });
});

describe("reminder opt-out", () => {
  it("is stored per user (as the grade_due email preference, legacy column kept in step) and audited", () => {
    const u = insertUser(db, "grader");
    setRemindersOptOut(db, u.id, true, T0);
    expect(db.select().from(users).where(eq(users.id, u.id)).get()?.remindersOptOut).toBe(true);
    expect(emailEnabled(db, u.id, "grade_due")).toBe(false);
    expect(db.select().from(auditLog).all().map((x) => x.action)).toContain("user.notify_prefs");
  });
});
