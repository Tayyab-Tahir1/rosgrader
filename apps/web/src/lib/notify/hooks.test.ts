import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { applyDistribution, previewDistribution, reassignStudent } from "@/lib/allocation/board";
import { dropStudent } from "@/lib/allocation/drops";
import { makeAllocation, makeCourse, makeGrade, makeStudents, makeSubmission, makeTask, makeUser } from "@/lib/allocation/testing/synthetic";
import type { Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { mailOutbox, notifications, submissions } from "@/lib/db/schema";
import { renderQueued } from "@/lib/mail/outbox";
import { applySnapshot } from "@/lib/moodle/sync";
import type { CourseSnapshot } from "@/lib/moodle/snapshot";
import { returnGrade } from "@/lib/review/review";
import { memoryDb, testEnv } from "@/test/helpers";

/** The emit-only hooks: allocation actions, Moodle sync, review return — each fires once, for the right people. */
const NOW = new Date("2026-10-05T09:00:00Z");
const DAY = 86_400_000;
let db: Db;
const actor = (u: { id: number; role: "admin" | "grader" }): Actor => ({ id: u.id, role: u.role });
const mailsTo = (to: string, template?: string) =>
  db.select().from(mailOutbox).all().filter((m) => m.toAddress === to && (!template || m.template === template));
const inApp = (userId: number, kind?: string) =>
  db.select().from(notifications).where(eq(notifications.userId, userId)).all().filter((n) => !kind || n.kind === kind);

function world(graderCount = 2) {
  const admin = makeUser(db, "admin", "Admin One", "admin1@example.test");
  const graders = Array.from({ length: graderCount }, (_, i) => makeUser(db, "grader", `Grader ${i + 1}`, `g${i + 1}@example.test`));
  const course = makeCourse(db, 37892);
  const task = makeTask(db, course.id, "Task 2: ROS nodes", 2, new Date(NOW.getTime() - DAY));
  return { admin, graders, course, task };
}

function distribute(a: Actor, taskId: number, kind: "distribute" | "distribute_new" | "rebalance" = "distribute") {
  const p = previewDistribution(db, a, taskId, kind, NOW);
  return applyDistribution(db, a, taskId, kind, p.fingerprint, NOW);
}

beforeEach(() => {
  testEnv();
  db = memoryDb();
});

describe("allocation hooks", () => {
  it("Distribute: one email and one in-app row per grader who received students, with that grader's count", () => {
    const w = world(2);
    const s = makeStudents(db, w.course.id, 9, 0);
    for (const st of s) makeSubmission(db, w.task.id, st.id);
    const plan = distribute(actor(w.admin), w.task.id);
    for (const person of w.graders) {
      const n = plan.assignments.filter((a) => a.graderId === person.id).length;
      expect(n).toBeGreaterThan(0);
      expect(inApp(person.id, "assigned")).toHaveLength(1);
      const sent = mailsTo(person.email, "students_assigned");
      expect(sent).toHaveLength(1);
      expect(renderQueued(sent[0]).text).toContain(`${n} new student`);
    }
    // the admin who distributed (and is in the pool) sees it in the app, without an email about their own action
    expect(inApp(w.admin.id, "assigned")).toHaveLength(1);
    expect(mailsTo(w.admin.email)).toHaveLength(0);
  });

  it("Distribute new sends a second, separate email (a new action)", () => {
    const w = world(1);
    const s = makeStudents(db, w.course.id, 4, 0);
    for (const st of s.slice(0, 2)) makeSubmission(db, w.task.id, st.id);
    distribute(actor(w.admin), w.task.id);
    for (const st of s.slice(2)) makeSubmission(db, w.task.id, st.id);
    distribute(actor(w.admin), w.task.id, "distribute_new");
    expect(mailsTo(w.graders[0].email, "students_assigned")).toHaveLength(2);
  });

  it("a manual move notifies the new grader (assigned, email) and the old one (unassigned, in-app only)", () => {
    const w = world(2);
    const [st] = makeStudents(db, w.course.id, 1, 0);
    makeSubmission(db, w.task.id, st.id);
    makeAllocation(db, w.task.id, st.id, w.graders[0].id);
    reassignStudent(db, actor(w.admin), w.task.id, st.id, w.graders[1].id, {}, NOW);
    expect(mailsTo(w.graders[1].email, "students_assigned")).toHaveLength(1);
    expect(inApp(w.graders[1].id, "assigned")).toHaveLength(1);
    expect(inApp(w.graders[0].id, "unassigned")).toHaveLength(1);
    expect(mailsTo(w.graders[0].email)).toHaveLength(0);
  });

  it("a grader's drop tells every active admin in-app, nobody by email", () => {
    const w = world(1);
    const [st] = makeStudents(db, w.course.id, 1, 0);
    makeSubmission(db, w.task.id, st.id);
    makeAllocation(db, w.task.id, st.id, w.graders[0].id);
    dropStudent(db, actor(w.graders[0]), w.task.id, st.id, "conflict of interest", NOW);
    expect(inApp(w.admin.id, "drop_needs_reassign")).toHaveLength(1);
    expect(db.select().from(mailOutbox).all()).toHaveLength(0);
  });
});

describe("Moodle sync hook — resubmitted", () => {
  const MOODLE_COURSE = 37892;
  const ASSIGN = 801;

  function snapshot(at: Date, status: string, timemodified: number, filesize = 2048): CourseSnapshot {
    return {
      moodleCourseId: MOODLE_COURSE,
      fetchedAt: at,
      courseName: null,
      users: [{ id: 501, username: "s501", idnumber: undefined, fullname: "Student Synthetic", firstname: "Student", lastname: "Synthetic", email: "s501@students.example.test", roles: [{ shortname: "student" }] }],
      assignments: [{ id: ASSIGN, cmid: 9801, course: MOODLE_COURSE, name: "Task 2: ROS nodes", duedate: 1790000000, cutoffdate: 0, allowsubmissionsfromdate: 0 }],
      submissions: new Map([
        [ASSIGN, [{ id: 1, userid: 501, groupid: 0, attemptnumber: 0, timemodified, status, latest: undefined, plugins: [{ type: "file", fileareas: [{ area: "submission_files", files: [{ filename: "w.zip", filepath: "/", fileurl: "https://moodle.example.test/f", filesize, mimetype: "application/zip", timemodified }] }] }] }]],
      ]),
      extensions: new Map(),
    };
  }

  function syncedWorld() {
    const w = world(1);
    // first sync creates the student, task and submission; then the student is allocated
    db.transaction((tx) => applySnapshot(tx, w.course, snapshot(NOW, "submitted", 1_790_000_000)));
    const sub = db.select().from(submissions).get()!;
    makeAllocation(db, sub.taskId, sub.studentId, w.graders[0].id);
    return { ...w, sub };
  }

  it("a new submission version for an allocated student → one resubmitted email to that grader", () => {
    const w = syncedWorld();
    const later = new Date(NOW.getTime() + 60_000);
    db.transaction((tx) => applySnapshot(tx, w.course, snapshot(later, "submitted", 1_790_000_500, 4096)));
    expect(mailsTo(w.graders[0].email, "submission_resubmitted")).toHaveLength(1);
    expect(inApp(w.graders[0].id, "resubmitted")).toHaveLength(1);
    // the same version seen again by the next sync: nothing new
    db.transaction((tx) => applySnapshot(tx, w.course, snapshot(new Date(later.getTime() + 60_000), "submitted", 1_790_000_500, 4096)));
    expect(mailsTo(w.graders[0].email, "submission_resubmitted")).toHaveLength(1);
  });

  it("two successive new versions → two resubmitted emails", () => {
    const w = syncedWorld();
    db.transaction((tx) => applySnapshot(tx, w.course, snapshot(new Date(NOW.getTime() + 60_000), "submitted", 1_790_000_500, 4096)));
    db.transaction((tx) => applySnapshot(tx, w.course, snapshot(new Date(NOW.getTime() + 120_000), "submitted", 1_790_000_900, 8192)));
    expect(mailsTo(w.graders[0].email, "submission_resubmitted")).toHaveLength(2);
  });

  it("the status becoming reopened → resubmitted (reopened) to the grader", () => {
    const w = syncedWorld();
    db.transaction((tx) => applySnapshot(tx, w.course, snapshot(new Date(NOW.getTime() + 60_000), "reopened", 1_790_000_000)));
    const [mail] = mailsTo(w.graders[0].email, "submission_resubmitted");
    expect(renderQueued(mail).subject).toMatch(/reopened/i);
  });

  it("an unallocated student's new version notifies nobody", () => {
    const w = world(1);
    db.transaction((tx) => applySnapshot(tx, w.course, snapshot(NOW, "submitted", 1_790_000_000)));
    db.transaction((tx) => applySnapshot(tx, w.course, snapshot(new Date(NOW.getTime() + 60_000), "submitted", 1_790_000_500, 4096)));
    expect(db.select().from(mailOutbox).all()).toHaveLength(0);
    expect(db.select().from(notifications).all()).toHaveLength(0);
  });
});

describe("review hook — returned goes through notify", () => {
  it("returning a grade: in-app row + the existing review_returned mail, still once", () => {
    const w = world(1);
    const [st] = makeStudents(db, w.course.id, 1, 0);
    makeSubmission(db, w.task.id, st.id);
    makeAllocation(db, w.task.id, st.id, w.graders[0].id);
    const g = makeGrade(db, w.task.id, st.id, w.graders[0].id, 8);
    returnGrade(db, actor(w.admin), g.id, "Check the timer period.", NOW);
    expect(inApp(w.graders[0].id, "review_returned")).toHaveLength(1);
    expect(mailsTo(w.graders[0].email, "review_returned")).toHaveLength(1);
  });

  it("with review_returned emails switched off, only the in-app row", async () => {
    const { setEmailPref } = await import("./prefs");
    const w = world(1);
    const [st] = makeStudents(db, w.course.id, 1, 0);
    makeSubmission(db, w.task.id, st.id);
    makeAllocation(db, w.task.id, st.id, w.graders[0].id);
    const g = makeGrade(db, w.task.id, st.id, w.graders[0].id, 8);
    setEmailPref(db, w.graders[0].id, "review_returned", false, NOW);
    returnGrade(db, actor(w.admin), g.id, "Check the timer period.", NOW);
    expect(inApp(w.graders[0].id, "review_returned")).toHaveLength(1);
    expect(mailsTo(w.graders[0].email)).toHaveLength(0);
  });
});

describe("gate hook — invite_accepted", () => {
  it("redeeming an invite tells every active admin in-app (no mail), once", async () => {
    const { createInvite } = await import("@/lib/auth/invites");
    const { admitIdentity } = await import("@/lib/auth/gate");
    const { identity } = await import("@/test/helpers");
    const w = world(0);
    const second = makeUser(db, "admin", "Admin Two", "admin2@example.test");
    const { link } = createInvite(db, actor(w.admin), { role: "grader" }, NOW);
    const token = link.split("/invite/")[1];
    const result = admitIdentity(db, identity({ fullName: "Newcomer Synthetic" }), token, NOW);
    expect(result.ok).toBe(true);
    for (const a of [w.admin, second]) {
      const rows = inApp(a.id, "invite_accepted");
      expect(rows).toHaveLength(1);
      expect(rows[0].payload.title).toContain("Newcomer Synthetic");
    }
    expect(db.select().from(mailOutbox).all()).toHaveLength(0);
  });
});
