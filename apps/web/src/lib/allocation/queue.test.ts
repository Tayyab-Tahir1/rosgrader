import { beforeEach, describe, expect, it } from "vitest";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { allocationDrops, allocations, auditLog, courses, externalGrades, gradeAdjustments, grades, gradingMarks, scoreOverrides, users } from "@/lib/db/schema";
import { feedbackHashOf } from "@/lib/review/state";
import { memoryDb, testEnv } from "@/test/helpers";
import { eq } from "drizzle-orm";
import { assertStudentAccess } from "./access";
import { assertRotationConfirmedToView, confirmRotation, dropStudent } from "./drops";
import { arrangeQueue, loadQueue } from "./queue";
import { priorGradings, taskListLabel } from "./rotation";
import {
  makeAllocation,
  makeAnalysis,
  makeCourse,
  makeDraft,
  makeGrade,
  makeStudents,
  makeSubmission,
  makeTask,
  makeUser,
} from "./testing/synthetic";

const DAY = 86_400_000;
const due = new Date("2026-09-18T10:00:00Z");

function world(db: Db) {
  const admin = makeUser(db, "admin", "Admin Bootstrap", "admin@example.test");
  const alpha = makeUser(db, "grader", "Grader Alpha", "alpha@example.test");
  const bravo = makeUser(db, "grader", "Grader Bravo", "bravo@example.test");
  const course = makeCourse(db, 37892);
  const t1 = makeTask(db, course.id, "Task 1", 1, new Date(due.getTime() - 7 * DAY));
  const t2 = makeTask(db, course.id, "Task 2", 2, due);
  const t31 = makeTask(db, course.id, "Task 3.1", 3, new Date(due.getTime() + 7 * DAY));
  const s = makeStudents(db, course.id, 6, 1000);
  return { admin, alpha, bravo, course, t1, t2, t31, s };
}

const actor = (u: { id: number; role: "admin" | "grader" }) => ({ id: u.id, role: u.role });

describe("queue: review status of graded rows (S9)", () => {
  it("shows Submitted / Returned / Approved / Published with the return note; ungraded rows have none", () => {
    testEnv();
    const db = memoryDb();
    const w = world(db);
    const [a, b, c, d, e] = w.s;
    for (const st of [a, b, c, d, e]) makeAllocation(db, w.t2.id, st.id, w.alpha.id);
    makeGrade(db, w.t2.id, a.id, w.alpha.id, 7);
    const gb = makeGrade(db, w.t2.id, b.id, w.alpha.id, 7);
    const gc = makeGrade(db, w.t2.id, c.id, w.alpha.id, 7);
    const gd = makeGrade(db, w.t2.id, d.id, w.alpha.id, 7);
    db.update(grades).set({ reviewStatus: "returned", reviewNote: "Check the wheel rows", reviewedBy: w.admin.id }).where(eq(grades.id, gb.id)).run();
    const hash = feedbackHashOf("Good work overall.\nSee the notes on the timer period.", { adjustments: [], override: null });
    db.update(grades).set({ reviewStatus: "approved", approvedFinal: 7, approvedFeedbackHash: hash, reviewedBy: w.admin.id }).where(eq(grades.id, gc.id)).run();
    db.update(grades).set({ reviewStatus: "approved", approvedFinal: 7, approvedFeedbackHash: hash, publishedAt: new Date() }).where(eq(grades.id, gd.id)).run();
    const by = new Map(loadQueue(db, actor(w.alpha), w.t2.id).map((r) => [r.name, r.review]));
    expect(by.get("Student 01")).toMatchObject({ kind: "submitted", note: null });
    expect(by.get("Student 02")).toMatchObject({ kind: "returned", note: "Check the wheel rows" });
    expect(by.get("Student 03")).toMatchObject({ kind: "approved" });
    expect(by.get("Student 04")).toMatchObject({ kind: "published" });
    expect(by.get("Student 05")).toBeNull();
  });

  it("an approved grade whose score changed since is shown as Submitted again; edited-by is reported", () => {
    testEnv();
    const db = memoryDb();
    const w = world(db);
    makeAllocation(db, w.t2.id, w.s[0].id, w.alpha.id);
    const g = makeGrade(db, w.t2.id, w.s[0].id, w.alpha.id, 7);
    db.update(grades).set({ reviewStatus: "approved", approvedFinal: 6, approvedFeedbackHash: feedbackHashOf(g.commentStudent, { adjustments: [], override: null }), editedBy: w.admin.id }).where(eq(grades.id, g.id)).run();
    expect(loadQueue(db, actor(w.alpha), w.t2.id)[0].review).toMatchObject({ kind: "submitted", changedAfterApproval: true, editedBy: "Admin Bootstrap" });
  });
});

describe("grader queue", () => {
  let db: Db;
  let w: ReturnType<typeof world>;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
    w = world(db);
  });

  it("lists only the viewer's own allocations with state, lateness, extension and points", () => {
    const [a, b, c, d] = w.s;
    makeSubmission(db, w.t2.id, a.id, { at: new Date(due.getTime() - DAY) });
    makeSubmission(db, w.t2.id, b.id, { at: new Date(due.getTime() + 2 * 3_600_000), late: true });
    makeSubmission(db, w.t2.id, c.id, { at: new Date(due.getTime() + DAY), late: true, extensionUntil: new Date(due.getTime() + 2 * DAY) });
    makeSubmission(db, w.t2.id, d.id);
    for (const st of [a, b, c]) makeAllocation(db, w.t2.id, st.id, w.alpha.id);
    makeAllocation(db, w.t2.id, d.id, w.bravo.id);
    makeGrade(db, w.t2.id, a.id, w.alpha.id, 8);
    db.insert(gradeAdjustments).values({ taskId: w.t2.id, studentId: a.id, kind: "manual", points: 1.5, reason: "bonus", createdAt: new Date() }).run();
    makeDraft(db, w.t2.id, b.id, w.alpha.id);

    const rows = loadQueue(db, actor(w.alpha), w.t2.id);
    expect(rows.map((r) => r.name)).toEqual(["Student 01", "Student 02", "Student 03"]);
    const [ra, rb, rc] = rows;
    expect(ra).toMatchObject({ state: "graded", points: 9.5, canDrop: false, lateByMs: null });
    expect(rb).toMatchObject({ state: "in-progress", canDrop: false, lateByMs: 2 * 3_600_000 });
    // late but within the extension → not effectively late
    expect(rc).toMatchObject({ state: "to-do", canDrop: true, lateByMs: null });
    expect(rc.extensionUntil).toEqual(new Date(due.getTime() + 2 * DAY));
    expect(loadQueue(db, actor(w.bravo), w.t2.id).map((r) => r.name)).toEqual(["Student 04"]);
  });

  it("shows auto-check results only for analysed students, for the current version only", () => {
    const [a, b] = w.s;
    const sa = makeSubmission(db, w.t2.id, a.id, { version: "v2" });
    const sb = makeSubmission(db, w.t2.id, b.id, { version: "new" });
    makeAllocation(db, w.t2.id, a.id, w.alpha.id);
    makeAllocation(db, w.t2.id, b.id, w.alpha.id);
    makeAnalysis(db, sa, { pass: 9, fail: 2, needsHuman: 3 });
    makeAnalysis(db, { id: sb.id, versionHash: "old" }, { pass: 1, fail: 0, needsHuman: 0 });
    const rows = loadQueue(db, actor(w.alpha), w.t2.id);
    expect(rows[0].checks).toEqual({ pass: 9, fail: 2, needsHuman: 3 });
    expect(rows[1].checks).toBeNull();
  });

  it("flags similarity at ≥ 0.5 and strong at ≥ 0.8", () => {
    const [a, b, c] = w.s;
    const sa = makeSubmission(db, w.t2.id, a.id);
    const sb = makeSubmission(db, w.t2.id, b.id);
    makeAllocation(db, w.t2.id, a.id, w.alpha.id);
    makeAllocation(db, w.t2.id, b.id, w.alpha.id);
    makeAnalysis(db, sa, { pass: 1, fail: 0, needsHuman: 0 }, [{ studentId: c.id, score: 0.83 }]);
    makeAnalysis(db, sb, { pass: 1, fail: 0, needsHuman: 0 }, [{ studentId: c.id, score: 0.3 }]);
    const [ra, rb] = loadQueue(db, actor(w.alpha), w.t2.id);
    expect(ra.similarity).toMatchObject({ studentId: c.id, name: "Student 03", level: "strong", score: 0.83 });
    expect(rb.similarity).toBeNull();
  });

  it("S39: a student marked Done in the imported grading workbook is graded, with Moodle's points once there", () => {
    const [a, b] = w.s;
    for (const st of [a, b]) {
      makeSubmission(db, w.t2.id, st.id, { at: new Date(due.getTime() - DAY) });
      makeAllocation(db, w.t2.id, st.id, w.alpha.id);
    }
    db.insert(gradingMarks).values({ taskId: w.t2.id, studentId: a.id, done: true, source: "excel", updatedAt: due }).run();
    const rows = loadQueue(db, actor(w.alpha), w.t2.id);
    expect(rows.map((r) => r.state)).toEqual(["graded", "to-do"]);
    expect(rows[0].imported).toMatchObject({ source: "excel", grade: null, graderName: "Grader Alpha", resubmitted: false });
    db.insert(externalGrades).values({ taskId: w.t2.id, studentId: a.id, source: "moodle", grade: 9, importedAt: due }).run();
    expect(loadQueue(db, actor(w.alpha), w.t2.id)[0].imported?.grade).toBe(9);
  });

  it("marks students this grader graded on earlier tasks (and who else did), ordered last by default", () => {
    const [a, b, c] = w.s;
    for (const st of [a, b, c]) {
      makeSubmission(db, w.t31.id, st.id);
      makeAllocation(db, w.t31.id, st.id, w.alpha.id);
    }
    makeGrade(db, w.t1.id, a.id, w.alpha.id, 9, { commentStudent: "\nNice package layout.\nMore text" });
    makeGrade(db, w.t2.id, a.id, w.alpha.id, 7);
    makeGrade(db, w.t1.id, b.id, w.bravo.id, 6);
    // Excel "done" mark on Task 2 for c by alpha, without an app grade
    makeAllocation(db, w.t2.id, c.id, w.alpha.id);
    db.insert(gradingMarks).values({ taskId: w.t2.id, studentId: c.id, done: true, source: "excel", updatedAt: new Date() }).run();

    const rows = loadQueue(db, actor(w.alpha), w.t31.id);
    const byName = Object.fromEntries(rows.map((r) => [r.name, r]));
    expect(byName["Student 01"].mine.map((p) => p.taskTitle)).toEqual(["Task 1", "Task 2"]);
    expect(byName["Student 01"].mine[0]).toMatchObject({ points: 9, commentFirstLine: "Nice package layout." });
    expect(byName["Student 02"].mine).toEqual([]);
    expect(byName["Student 02"].others[0]).toMatchObject({ taskTitle: "Task 1", graderName: "Grader Bravo" });
    expect(byName["Student 03"].mine[0]).toMatchObject({ taskTitle: "Task 2", points: null });
    expect(arrangeQueue(rows).map((r) => r.name)).toEqual(["Student 02", "Student 01", "Student 03"]);
    expect(arrangeQueue(rows, { hideGradedBefore: true }).map((r) => r.name)).toEqual(["Student 02"]);
    expect(taskListLabel(byName["Student 01"].mine.map((p) => p.taskTitle))).toBe("Task 1, 2");
  });

  it("only looks at earlier tasks of the same course", () => {
    const [a] = w.s;
    makeGrade(db, w.t31.id, a.id, w.alpha.id, 5);
    const other = makeCourse(db, 41000, "Other");
    const ot = makeTask(db, other.id, "Task 0", 0, null);
    makeGrade(db, ot.id, a.id, w.alpha.id, 5);
    expect(priorGradings(db, w.t2.id).get(a.id)).toBeUndefined();
  });

  it("a deactivated or unknown user gets nothing", () => {
    makeAllocation(db, w.t2.id, w.s[0].id, w.alpha.id);
    db.update(users).set({ active: false }).where(eq(users.id, w.alpha.id)).run();
    expect(() => loadQueue(db, actor(w.alpha), w.t2.id)).toThrow(AccessDeniedError);
    expect(() => loadQueue(db, { id: 9999, role: "grader" }, w.t2.id)).toThrow(AccessDeniedError);
  });
});

describe("access control", () => {
  let db: Db;
  let w: ReturnType<typeof world>;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
    w = world(db);
  });

  it("graders reach only their allocated students; admins reach all; own earlier grades stay readable", () => {
    const [a, b] = w.s;
    makeAllocation(db, w.t2.id, a.id, w.alpha.id);
    makeAllocation(db, w.t2.id, b.id, w.bravo.id);
    expect(assertStudentAccess(db, actor(w.alpha), w.t2.id, a.id).via).toBe("allocated");
    expect(() => assertStudentAccess(db, actor(w.alpha), w.t2.id, b.id)).toThrow(AccessDeniedError);
    expect(assertStudentAccess(db, actor(w.admin), w.t2.id, b.id).via).toBe("admin");
    makeGrade(db, w.t1.id, b.id, w.alpha.id, 7);
    expect(assertStudentAccess(db, actor(w.alpha), w.t1.id, b.id).via).toBe("history");
  });
});

describe("drop and rotation confirmation", () => {
  let db: Db;
  let w: ReturnType<typeof world>;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
    w = world(db);
  });

  it("a grader drops their own student with a reason: allocation removed, pool entry + audit", () => {
    const [a] = w.s;
    makeAllocation(db, w.t2.id, a.id, w.alpha.id);
    dropStudent(db, actor(w.alpha), w.t2.id, a.id, "  graded before  ");
    expect(db.select().from(allocations).all()).toEqual([]);
    expect(db.select().from(allocationDrops).get()).toMatchObject({ studentId: a.id, graderId: w.alpha.id, reason: "graded before", resolvedAt: null });
    expect(db.select().from(auditLog).where(eq(auditLog.action, "allocation.drop")).all()).toHaveLength(1);
  });

  it("graders cannot drop someone else's student or after grading started; admins can after a draft, nobody once graded", () => {
    const [a, b, c] = w.s;
    makeAllocation(db, w.t2.id, a.id, w.bravo.id);
    expect(() => dropStudent(db, actor(w.alpha), w.t2.id, a.id, null)).toThrow(AccessDeniedError);
    makeAllocation(db, w.t2.id, b.id, w.alpha.id);
    makeDraft(db, w.t2.id, b.id, w.alpha.id);
    expect(() => dropStudent(db, actor(w.alpha), w.t2.id, b.id, null)).toThrow(DomainError);
    makeAllocation(db, w.t2.id, c.id, w.admin.id);
    makeDraft(db, w.t2.id, c.id, w.admin.id);
    expect(() => dropStudent(db, actor(w.admin), w.t2.id, c.id, null)).not.toThrow();
    makeAllocation(db, w.t2.id, c.id, w.admin.id);
    makeGrade(db, w.t2.id, c.id, w.admin.id, 5);
    expect(() => dropStudent(db, actor(w.admin), w.t2.id, c.id, null)).toThrow(/already graded/);
  });

  it("archived courses refuse drops", () => {
    const [a] = w.s;
    makeAllocation(db, w.t2.id, a.id, w.alpha.id);
    db.update(courses).set({ status: "archived" }).run();
    expect(() => dropStudent(db, actor(w.alpha), w.t2.id, a.id, null)).toThrow(/archived/);
  });

  it("confirming a rotation sets overrideConfirmed once and audits it", () => {
    const [a] = w.s;
    makeAllocation(db, w.t2.id, a.id, w.alpha.id);
    confirmRotation(db, actor(w.alpha), w.t2.id, a.id);
    confirmRotation(db, actor(w.alpha), w.t2.id, a.id);
    expect(db.select().from(allocations).get()?.overrideConfirmed).toBe(true);
    expect(db.select().from(auditLog).where(eq(auditLog.action, "allocation.rotation_confirmed")).all()).toHaveLength(1);
    expect(() => confirmRotation(db, actor(w.bravo), w.t2.id, a.id)).toThrow(AccessDeniedError);
  });

  it("viewing (files, original, ?view=1) also waits for the rotation confirmation — for the holder only", () => {
    const [a] = w.s;
    makeGrade(db, w.t1.id, a.id, w.alpha.id, 7); // Alpha graded Student 1 on Task 1
    makeAllocation(db, w.t2.id, a.id, w.alpha.id);
    const view = (u: { id: number; role: "admin" | "grader" }) => assertRotationConfirmedToView(db, assertStudentAccess(db, actor(u), w.t2.id, a.id), w.t2.id, a.id);
    expect(() => view(w.alpha)).toThrow(/graded this student before/);
    expect(() => view(w.admin)).not.toThrow(); // admins are unaffected
    confirmRotation(db, actor(w.alpha), w.t2.id, a.id);
    expect(() => view(w.alpha)).not.toThrow();
    // a grader's own earlier grade on this task stays readable after the student moved on
    const [, b] = w.s;
    makeGrade(db, w.t1.id, b.id, w.bravo.id, 6);
    makeGrade(db, w.t2.id, b.id, w.bravo.id, 6);
    expect(() => view({ ...w.bravo })).toThrow(AccessDeniedError); // Student 1 is not Bravo's
    expect(() => assertRotationConfirmedToView(db, assertStudentAccess(db, actor(w.bravo), w.t2.id, b.id), w.t2.id, b.id)).not.toThrow();
  });

  it("archived courses have nothing to confirm: viewing is not gated", () => {
    const [a] = w.s;
    makeGrade(db, w.t1.id, a.id, w.alpha.id, 7);
    makeAllocation(db, w.t2.id, a.id, w.alpha.id);
    db.update(courses).set({ status: "archived" }).run();
    expect(() => assertRotationConfirmedToView(db, assertStudentAccess(db, actor(w.alpha), w.t2.id, a.id), w.t2.id, a.id)).not.toThrow();
  });

  it("an override replaces the queue's points", () => {
    const [a] = w.s;
    makeAllocation(db, w.t2.id, a.id, w.alpha.id);
    makeGrade(db, w.t2.id, a.id, w.alpha.id, 8);
    db.insert(scoreOverrides).values({ taskId: w.t2.id, studentId: a.id, value: 4, reason: "x", createdBy: w.admin.id, createdAt: new Date() }).run();
    expect(loadQueue(db, actor(w.alpha), w.t2.id)[0].points).toBe(4);
  });
});

describe("review round 1 — queue", () => {
  let db: Db;
  let w: ReturnType<typeof world>;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
    w = world(db);
  });

  it("never shows a student as similar to themselves", () => {
    const [a, b] = w.s;
    const sa = makeSubmission(db, w.t2.id, a.id);
    makeAllocation(db, w.t2.id, a.id, w.alpha.id);
    makeAnalysis(db, sa, { pass: 1, fail: 0, needsHuman: 0 }, [{ studentId: a.id, score: 0.99 }, { studentId: b.id, score: 0.6 }]);
    expect(loadQueue(db, actor(w.alpha), w.t2.id)[0].similarity).toMatchObject({ studentId: b.id, score: 0.6 });
  });

  it("measures lateness from the extended deadline when an extension applies", () => {
    const [a] = w.s;
    const ext = new Date(due.getTime() + DAY);
    makeSubmission(db, w.t2.id, a.id, { at: new Date(ext.getTime() + 3_600_000), late: true, extensionUntil: ext });
    makeAllocation(db, w.t2.id, a.id, w.alpha.id);
    expect(loadQueue(db, actor(w.alpha), w.t2.id)[0].lateByMs).toBe(3_600_000);
  });
});
