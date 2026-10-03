import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { makeAllocation, makeCourse, makeGrade, makeStudents, makeSubmission, makeTask, makeUser } from "@/lib/allocation/testing/synthetic";
import type { Db } from "@/lib/db/db";
import { courses, grades, mailOutbox, notifications, submissions, tasks } from "@/lib/db/schema";
import { renderQueued } from "@/lib/mail/outbox";
import { memoryDb, testEnv } from "@/test/helpers";
import { effectiveGradeBy, gradeByEndOfDay, setGradeBy } from "./grade-by";
import { setEmailPref } from "./prefs";
import { runNotifyChecks } from "./tick";

/**
 * The mail-worker tick: `review_waiting` once per task completion (or once on the grade-by date) and `grade_due`
 * 2 days before and on the grade-by date. Dates are Europe/Tallinn (EEST, UTC+3, in October 2026).
 */
const GRADE_BY = "2026-10-15";
const at = (iso: string) => new Date(iso);
const BEFORE = at("2026-10-10T09:00:00Z");
const SOON = at("2026-10-13T06:00:00Z"); // 09:00 Tallinn, two days before
const DAY_OF = at("2026-10-15T06:00:00Z"); // 09:00 Tallinn on the day
let db: Db;

const mails = (template: string) => db.select().from(mailOutbox).all().filter((m) => m.template === template);

function world(students = 2) {
  const admin = makeUser(db, "admin", "Admin One", "admin1@example.test");
  const grader = makeUser(db, "grader", "Grader A", "ga@example.test");
  const course = makeCourse(db, 37892);
  const task = makeTask(db, course.id, "Task 4.1: Robot visualization", 1, at("2026-10-01T20:59:00Z"));
  db.update(tasks).set({ gradeByAt: gradeByEndOfDay(GRADE_BY) }).where(eq(tasks.id, task.id)).run();
  const s = makeStudents(db, course.id, students, 0);
  for (const st of s) {
    makeSubmission(db, task.id, st.id);
    makeAllocation(db, task.id, st.id, grader.id);
  }
  return { admin, grader, course, task, s };
}

/** The grader resubmits: the current grade is superseded by a new one (as `saveGradeIn` does). */
function resubmit(taskId: number, studentId: number, graderId: number, when: Date) {
  const old = db.select().from(grades).where(and(eq(grades.taskId, taskId), eq(grades.studentId, studentId), eq(grades.isCurrent, true))).get()!;
  db.update(grades).set({ isCurrent: false }).where(eq(grades.id, old.id)).run();
  const g = makeGrade(db, taskId, studentId, graderId, 9, { at: when });
  db.update(grades).set({ supersededGradeId: old.id }).where(eq(grades.id, g.id)).run();
}

beforeEach(() => {
  testEnv();
  db = memoryDb();
});

describe("grade-by date", () => {
  it("defaults to the end of the Tallinn day 7 days after the due date; an explicit date wins and is the end of that day", () => {
    const w = world(0);
    db.update(tasks).set({ gradeByAt: null }).where(eq(tasks.id, w.task.id)).run();
    const task = db.select().from(tasks).where(eq(tasks.id, w.task.id)).get()!;
    expect(effectiveGradeBy(task)?.toISOString()).toBe("2026-10-08T20:59:59.999Z");
    setGradeBy(db, { id: w.admin.id, role: "admin" }, w.task.id, "2026-10-20", BEFORE);
    expect(effectiveGradeBy(db.select().from(tasks).where(eq(tasks.id, w.task.id)).get()!)?.toISOString()).toBe("2026-10-20T20:59:59.999Z");
  });

  it("a due time of 00:00 Tallinn still gets its 'on the day' reminder (the default is a whole day)", () => {
    const w = world(2);
    // due 2 Oct 00:00 Tallinn → grade by the end of 9 Oct
    db.update(tasks).set({ dueAt: at("2026-10-01T21:00:00Z"), gradeByAt: null }).where(eq(tasks.id, w.task.id)).run();
    expect(effectiveGradeBy(db.select().from(tasks).where(eq(tasks.id, w.task.id)).get()!)?.toISOString()).toBe("2026-10-09T20:59:59.999Z");
    runNotifyChecks(db, at("2026-10-09T06:00:00Z"));
    expect(mails("grade_due").map((m) => renderQueued(m).subject)).toEqual([expect.stringMatching(/today/i)]);
  });

  it("the default crosses the end of summer time correctly (EEST → EET)", () => {
    const w = world(0);
    // due 18 Oct 23:30 EEST → grade by the end of 25 Oct, which is EET (UTC+2)
    db.update(tasks).set({ dueAt: at("2026-10-18T20:30:00Z"), gradeByAt: null }).where(eq(tasks.id, w.task.id)).run();
    expect(effectiveGradeBy(db.select().from(tasks).where(eq(tasks.id, w.task.id)).get()!)?.toISOString()).toBe("2026-10-25T21:59:59.999Z");
  });

  it("only admins set it, and a malformed or impossible date is refused", () => {
    const w = world(0);
    expect(() => setGradeBy(db, { id: w.grader.id, role: "grader" }, w.task.id, "2026-10-20", BEFORE)).toThrow();
    for (const bad of ["20.10.2026", "2026-02-31", "2026-13-01", "0001-01-01", "9999-12-31"]) {
      expect(() => setGradeBy(db, { id: w.admin.id, role: "admin" }, w.task.id, bad, BEFORE)).toThrow(/date/i);
    }
  });
});

describe("review_waiting", () => {
  it("no mail while students remain", () => {
    const w = world(2);
    makeGrade(db, w.task.id, w.s[0].id, w.grader.id, 8);
    runNotifyChecks(db, BEFORE);
    expect(mails("review_waiting")).toHaveLength(0);
  });

  it("exactly one when the last grade is submitted, to the effective reviewer, however many ticks run", () => {
    const w = world(2);
    for (const st of w.s) makeGrade(db, w.task.id, st.id, w.grader.id, 8);
    runNotifyChecks(db, BEFORE);
    runNotifyChecks(db, new Date(BEFORE.getTime() + 30_000));
    const sent = mails("review_waiting");
    expect(sent).toHaveLength(1);
    expect(sent[0].toAddress).toBe(w.admin.email);
    expect(renderQueued(sent[0]).text).toContain("2 grades waiting for your review");
  });

  it("a returned grade makes the task incomplete again", () => {
    const w = world(1);
    const g = makeGrade(db, w.task.id, w.s[0].id, w.grader.id, 8);
    db.update(grades).set({ reviewStatus: "returned" }).where(eq(grades.id, g.id)).run();
    runNotifyChecks(db, BEFORE);
    expect(mails("review_waiting")).toHaveLength(0);
  });

  it("one on the grade-by date when incomplete, never twice", () => {
    const w = world(2);
    makeGrade(db, w.task.id, w.s[0].id, w.grader.id, 8);
    runNotifyChecks(db, DAY_OF);
    runNotifyChecks(db, new Date(DAY_OF.getTime() + 3_600_000));
    const sent = mails("review_waiting");
    expect(sent).toHaveLength(1);
    expect(renderQueued(sent[0]).text).toMatch(/1 student.* not graded yet/);
  });

  it("none on the grade-by date when the completion message already went", () => {
    const w = world(1);
    makeGrade(db, w.task.id, w.s[0].id, w.grader.id, 8);
    runNotifyChecks(db, BEFORE);
    runNotifyChecks(db, DAY_OF);
    expect(mails("review_waiting")).toHaveLength(1);
  });

  it("re-fires once after a new Moodle version makes the task incomplete and then complete again", () => {
    const w = world(1);
    makeGrade(db, w.task.id, w.s[0].id, w.grader.id, 8);
    runNotifyChecks(db, BEFORE);
    // the student submits a new version: until the grader re-grades it, the task is not complete
    db.update(submissions).set({ versionHash: "v2", timemodified: new Date(BEFORE.getTime() + 30_000) }).where(and(eq(submissions.taskId, w.task.id), eq(submissions.studentId, w.s[0].id))).run();
    runNotifyChecks(db, new Date(BEFORE.getTime() + 60_000));
    expect(mails("review_waiting")).toHaveLength(1);
    resubmit(w.task.id, w.s[0].id, w.grader.id, new Date(BEFORE.getTime() + 120_000));
    runNotifyChecks(db, new Date(BEFORE.getTime() + 180_000));
    runNotifyChecks(db, new Date(BEFORE.getTime() + 240_000));
    expect(mails("review_waiting")).toHaveLength(2);
  });

  it("an extension starting or ending on a graded student never re-fires it", () => {
    const w = world(2);
    for (const st of w.s) makeGrade(db, w.task.id, st.id, w.grader.id, 8);
    runNotifyChecks(db, BEFORE);
    db.update(submissions).set({ extensionUntil: at("2026-10-11T09:00:00Z") }).where(and(eq(submissions.taskId, w.task.id), eq(submissions.studentId, w.s[1].id))).run();
    runNotifyChecks(db, new Date(BEFORE.getTime() + 60_000));
    runNotifyChecks(db, at("2026-10-12T09:00:00Z"));
    expect(mails("review_waiting")).toHaveLength(1);
  });

  it("grade saves after completion never re-fire it (re-saving every grade: still one mail)", () => {
    const w = world(3);
    for (const st of w.s) makeGrade(db, w.task.id, st.id, w.grader.id, 8);
    runNotifyChecks(db, BEFORE);
    w.s.forEach((st, i) => resubmit(w.task.id, st.id, w.grader.id, new Date(BEFORE.getTime() + (i + 1) * 60_000)));
    runNotifyChecks(db, new Date(BEFORE.getTime() + 300_000));
    expect(mails("review_waiting")).toHaveLength(1);
  });

  it("a rescore, or a return that the grader fixes, never re-fires it", () => {
    const w = world(1);
    const g = makeGrade(db, w.task.id, w.s[0].id, w.grader.id, 8);
    runNotifyChecks(db, BEFORE);
    db.update(grades).set({ points: 6 }).where(eq(grades.id, g.id)).run();
    runNotifyChecks(db, new Date(BEFORE.getTime() + 60_000));
    db.update(grades).set({ reviewStatus: "returned" }).where(eq(grades.id, g.id)).run();
    runNotifyChecks(db, new Date(BEFORE.getTime() + 120_000));
    resubmit(w.task.id, w.s[0].id, w.grader.id, new Date(BEFORE.getTime() + 180_000));
    runNotifyChecks(db, new Date(BEFORE.getTime() + 240_000));
    expect(mails("review_waiting")).toHaveLength(1);
  });

  it("completion sent, then incomplete again, then the grade-by day: still one message", () => {
    const w = world(1);
    const g = makeGrade(db, w.task.id, w.s[0].id, w.grader.id, 8);
    runNotifyChecks(db, BEFORE);
    db.update(grades).set({ reviewStatus: "returned" }).where(eq(grades.id, g.id)).run();
    runNotifyChecks(db, DAY_OF);
    expect(mails("review_waiting")).toHaveLength(1);
  });

  it("the outbox is not the dedupe source: a pruned outbox row never lets the same message go twice", () => {
    const w = world(1);
    makeGrade(db, w.task.id, w.s[0].id, w.grader.id, 8);
    runNotifyChecks(db, BEFORE);
    db.delete(mailOutbox).run();
    runNotifyChecks(db, new Date(BEFORE.getTime() + 60_000));
    expect(mails("review_waiting")).toHaveLength(0);
  });

  it("a task with neither a due date nor a grade-by still gets its one completion message", () => {
    const w = world(2);
    db.update(tasks).set({ dueAt: null, gradeByAt: null }).where(eq(tasks.id, w.task.id)).run();
    for (const st of w.s) makeGrade(db, w.task.id, st.id, w.grader.id, 8);
    runNotifyChecks(db, BEFORE);
    runNotifyChecks(db, new Date(BEFORE.getTime() + 60_000));
    expect(mails("review_waiting")).toHaveLength(1);
    expect(mails("grade_due")).toHaveLength(0);
  });

  it("not before the task's due date, even when every submission is graded", () => {
    const w = world(1);
    db.update(tasks).set({ dueAt: at("2026-10-12T20:59:00Z") }).where(eq(tasks.id, w.task.id)).run();
    makeGrade(db, w.task.id, w.s[0].id, w.grader.id, 8);
    runNotifyChecks(db, BEFORE);
    expect(mails("review_waiting")).toHaveLength(0);
  });

  it("a student whose extension is still running keeps the task incomplete", () => {
    const w = world(1);
    const [late] = makeStudents(db, w.course.id, 1, 50);
    makeSubmission(db, w.task.id, late.id, { status: "new", extensionUntil: at("2026-10-12T20:59:00Z") });
    makeGrade(db, w.task.id, w.s[0].id, w.grader.id, 8);
    runNotifyChecks(db, BEFORE);
    expect(mails("review_waiting")).toHaveLength(0);
  });

  it("skips archived courses and tasks whose grade-by date passed more than 7 days ago", () => {
    const w = world(1);
    makeGrade(db, w.task.id, w.s[0].id, w.grader.id, 8);
    runNotifyChecks(db, at("2026-10-23T09:00:00Z"));
    expect(mails("review_waiting")).toHaveLength(0);
    db.update(courses).set({ status: "archived" }).where(eq(courses.id, w.course.id)).run();
    runNotifyChecks(db, BEFORE);
    expect(mails("review_waiting")).toHaveLength(0);
  });

  it("a reviewer who switched review_waiting off gets the in-app row only", () => {
    const w = world(1);
    setEmailPref(db, w.admin.id, "review_waiting", false, BEFORE);
    makeGrade(db, w.task.id, w.s[0].id, w.grader.id, 8);
    runNotifyChecks(db, BEFORE);
    expect(mails("review_waiting")).toHaveLength(0);
  });
});

describe("grade_due", () => {
  it("nothing before the window", () => {
    world(2);
    runNotifyChecks(db, BEFORE);
    expect(mails("grade_due")).toHaveLength(0);
  });

  it("2 days before and on the day: one mail per stage to graders with students left, with the count", () => {
    const w = world(3);
    makeGrade(db, w.task.id, w.s[0].id, w.grader.id, 8);
    runNotifyChecks(db, SOON);
    runNotifyChecks(db, new Date(SOON.getTime() + 3_600_000));
    expect(mails("grade_due")).toHaveLength(1);
    expect(renderQueued(mails("grade_due")[0]).text).toContain("2 students left");
    runNotifyChecks(db, DAY_OF);
    runNotifyChecks(db, new Date(DAY_OF.getTime() + 3_600_000));
    expect(mails("grade_due")).toHaveLength(2);
    expect(renderQueued(mails("grade_due")[1]).subject).toMatch(/today/i);
  });

  it("skipped for a grader with nothing left", () => {
    const w = world(1);
    makeGrade(db, w.task.id, w.s[0].id, w.grader.id, 8);
    runNotifyChecks(db, SOON);
    expect(mails("grade_due")).toHaveLength(0);
  });

  it("respects the grade_due preference (migrated from reminders_opt_out)", () => {
    const w = world(2);
    setEmailPref(db, w.grader.id, "grade_due", false, BEFORE);
    runNotifyChecks(db, SOON);
    expect(mails("grade_due")).toHaveLength(0);
  });

  it("moving the grade-by date after the reminders went out arms them again for the new date", () => {
    const w = world(2);
    runNotifyChecks(db, SOON);
    runNotifyChecks(db, DAY_OF);
    expect(mails("grade_due")).toHaveLength(2);
    setGradeBy(db, { id: w.admin.id, role: "admin" }, w.task.id, "2026-10-25", DAY_OF);
    runNotifyChecks(db, at("2026-10-23T06:00:00Z"));
    runNotifyChecks(db, at("2026-10-25T06:30:00Z"));
    expect(mails("grade_due")).toHaveLength(4);
  });

  it("the in-app text gives the real number of days left", () => {
    const w = world(2);
    runNotifyChecks(db, at("2026-10-14T06:00:00Z"));
    const [row] = db.select().from(notifications).where(eq(notifications.userId, w.grader.id)).all();
    expect(row.payload.body).toMatch(/tomorrow/i);
  });

  it("a missed '2 days before' window is not sent late on the day itself", () => {
    world(2);
    runNotifyChecks(db, DAY_OF);
    expect(mails("grade_due").map((m) => renderQueued(m).subject)).toEqual([expect.stringMatching(/today/i)]);
  });
});
