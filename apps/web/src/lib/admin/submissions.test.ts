import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { makeAllocation, makeAnalysis, makeCourse, makeDraft, makeGrade, makeStudents, makeSubmission, makeTask, makeUser } from "@/lib/allocation/testing/synthetic";
import { AccessDeniedError, type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { allocations, courses, grades, sheetGradings, tasks } from "@/lib/db/schema";
import { markApproved } from "@/lib/review/testing";
import { memoryDb, testEnv } from "@/test/helpers";
import { importedDoneStudents } from "./imported";
import { arrangeSubmissions, assertAssignable, filterCounts, loadTaskSubmissions, type SubmissionFilter, type SubmissionRow } from "./submissions";

const T0 = new Date("2026-10-01T10:00:00Z");
const DUE = new Date("2026-10-05T21:00:00Z");

let db: Db;
let admin: Actor;
let grader: Actor;
let courseId: number;
let taskId: number;
let ids: number[];

beforeEach(() => {
  testEnv();
  db = memoryDb();
  admin = { id: makeUser(db, "admin", "Admin A", "admin.a@example.test").id, role: "admin" };
  grader = { id: makeUser(db, "grader", "Grader G", "grader.g@example.test").id, role: "grader" };
  courseId = makeCourse(db, 37892).id;
  taskId = makeTask(db, courseId, "Task 4.1", 41, DUE).id;
  ids = makeStudents(db, courseId, 8, 1000).map((s) => s.id);
});

const row = (rows: SubmissionRow[], studentId: number) => rows.find((r) => r.studentId === studentId)!;

describe("loadTaskSubmissions", () => {
  it("lists one row per student with a submission, and the others under not submitted", () => {
    makeSubmission(db, taskId, ids[0], { at: T0 });
    makeSubmission(db, taskId, ids[1], { status: "draft", at: T0 });
    const { rows, notSubmitted, task } = loadTaskSubmissions(db, admin, taskId);
    expect(rows.map((r) => r.studentId).sort()).toEqual([ids[0], ids[1]].sort());
    expect(notSubmitted.map((s) => s.studentId).sort()).toEqual(ids.slice(2).sort());
    expect(task).toMatchObject({ id: taskId, title: "Task 4.1", courseId, archived: false });
    expect(row(rows, ids[0])).toMatchObject({ moodleStatus: "submitted", submittedAt: T0, fileCount: 1, grader: null, state: "to-do", late: false });
    expect(row(rows, ids[1]).moodleStatus).toBe("draft");
  });

  it("only students enrolled in the task's course: a submission row of another course's student is not listed", () => {
    const other = makeStudents(db, makeCourse(db, 1).id, 1, 5000)[0];
    makeSubmission(db, taskId, other.id, { at: T0 });
    makeSubmission(db, taskId, ids[0], { at: T0 });
    expect(loadTaskSubmissions(db, admin, taskId).rows.map((r) => r.studentId)).toEqual([ids[0]]);
  });

  it("derives the state: to do, in progress (draft, opened, returned), to review, approved, graded (imported)", () => {
    for (const id of ids.slice(0, 7)) makeSubmission(db, taskId, id, { at: T0 });
    makeAllocation(db, taskId, ids[0], grader.id); // to do
    makeAllocation(db, taskId, ids[1], grader.id);
    makeDraft(db, taskId, ids[1], grader.id); // in progress (draft)
    makeAllocation(db, taskId, ids[3], grader.id);
    makeGrade(db, taskId, ids[3], grader.id, 8); // to review
    makeAllocation(db, taskId, ids[4], grader.id);
    markApproved(db, makeGrade(db, taskId, ids[4], grader.id, 9).id, admin.id); // approved
    makeAllocation(db, taskId, ids[5], grader.id);
    const returned = makeGrade(db, taskId, ids[5], grader.id, 5);
    db.update(grades).set({ reviewStatus: "returned", reviewNote: "Check part 2" }).where(eq(grades.id, returned.id)).run(); // back to the grader
    const { rows } = loadTaskSubmissions(db, admin, taskId, { importedDone: () => new Set([ids[6]]) });
    expect(row(rows, ids[0]).state).toBe("to-do");
    expect(row(rows, ids[1]).state).toBe("in-progress");
    expect(row(rows, ids[3]).state).toBe("to-review");
    expect(row(rows, ids[4]).state).toBe("approved");
    expect(row(rows, ids[5]).state).toBe("in-progress");
    expect(row(rows, ids[6])).toMatchObject({ state: "graded-imported", grader: null });
  });

  it("an allocation the grader opened counts as in progress", () => {
    makeSubmission(db, taskId, ids[0], { at: T0 });
    const a = makeAllocation(db, taskId, ids[0], grader.id);
    db.update(allocations).set({ openedAt: T0 }).where(eq(allocations.id, a.id)).run();
    expect(row(loadTaskSubmissions(db, admin, taskId).rows, ids[0]).state).toBe("in-progress");
  });

  it("an app grade wins over an imported one", () => {
    makeSubmission(db, taskId, ids[0], { at: T0 });
    makeAllocation(db, taskId, ids[0], grader.id);
    makeGrade(db, taskId, ids[0], grader.id, 7);
    expect(row(loadTaskSubmissions(db, admin, taskId, { importedDone: () => new Set([ids[0]]) }).rows, ids[0]).state).toBe("to-review");
  });

  it("shows the assigned grader, lateness (extensions respected) and the similarity chip", () => {
    makeSubmission(db, taskId, ids[0], { at: new Date("2026-10-06T08:00:00Z"), late: true });
    makeSubmission(db, taskId, ids[1], { at: new Date("2026-10-06T08:00:00Z"), late: true, extensionUntil: new Date("2026-10-08T21:00:00Z") });
    const s2 = makeSubmission(db, taskId, ids[2], { at: T0 });
    const s3 = makeSubmission(db, taskId, ids[3], { at: T0 });
    makeAnalysis(db, s2, { pass: 3, fail: 0, needsHuman: 0 }, [{ studentId: ids[3], score: 0.97 }]);
    makeAnalysis(db, s3, { pass: 3, fail: 0, needsHuman: 0 }, [{ studentId: ids[2], score: 0.97 }]);
    makeAllocation(db, taskId, ids[0], grader.id);
    const { rows } = loadTaskSubmissions(db, admin, taskId);
    expect(row(rows, ids[0])).toMatchObject({ late: true, grader: { id: grader.id, name: "Grader G" } });
    expect(row(rows, ids[1])).toMatchObject({ late: false, extensionUntil: new Date("2026-10-08T21:00:00Z") });
    expect(row(rows, ids[2]).copy).toMatchObject({ size: 2 });
    expect(row(rows, ids[0]).copy).toBeNull();
  });

  it("is admin-only and marks an archived course read-only", () => {
    makeSubmission(db, taskId, ids[0], { at: T0 });
    expect(() => loadTaskSubmissions(db, grader, taskId)).toThrow(AccessDeniedError);
    db.update(courses).set({ status: "archived" }).where(eq(courses.id, courseId)).run();
    expect(loadTaskSubmissions(db, admin, taskId).task.archived).toBe(true);
  });
});

describe("assertAssignable", () => {
  it("refuses a task removed from Moodle or in an archived course, before any allocation change", () => {
    expect(() => assertAssignable(db, taskId)).not.toThrow();
    db.update(tasks).set({ removedAt: T0 }).where(eq(tasks.id, taskId)).run();
    expect(() => assertAssignable(db, taskId)).toThrow(DomainError);
    db.update(tasks).set({ removedAt: null }).where(eq(tasks.id, taskId)).run();
    db.update(courses).set({ status: "archived" }).where(eq(courses.id, courseId)).run();
    expect(() => assertAssignable(db, taskId)).toThrow(DomainError);
  });
});

describe("arrangeSubmissions and filterCounts", () => {
  function sample(): SubmissionRow[] {
    for (const [i, id] of ids.slice(0, 5).entries()) {
      makeSubmission(db, taskId, id, { at: new Date(T0.getTime() + i * 3600_000), status: i === 4 ? "draft" : "submitted", late: i === 1 });
    }
    makeAllocation(db, taskId, ids[0], grader.id);
    makeAllocation(db, taskId, ids[2], grader.id);
    makeGrade(db, taskId, ids[2], grader.id, 9);
    return loadTaskSubmissions(db, admin, taskId).rows;
  }

  it("filters All / Submitted / Unassigned / Not graded / Late, with counts for the chips", () => {
    const rows = sample();
    const pick = (filter: SubmissionFilter) => arrangeSubmissions(rows, { filter }).map((r) => r.studentId).sort();
    expect(pick("all")).toHaveLength(5);
    expect(pick("submitted")).toEqual(ids.slice(0, 4).sort());
    expect(pick("unassigned")).toEqual([ids[1], ids[3], ids[4]].sort());
    expect(pick("not-graded")).toEqual([ids[0], ids[1], ids[3], ids[4]].sort());
    expect(pick("late")).toEqual([ids[1]]);
    expect(filterCounts(rows)).toEqual({ all: 5, submitted: 4, unassigned: 3, "not-graded": 4, late: 1 });
  });

  it("searches name or code, case-insensitively, and sorts by name, submitted, state or grader in either direction", () => {
    const rows = sample();
    const name = row(rows, ids[3]).name;
    expect(arrangeSubmissions(rows, { q: name.toUpperCase() }).map((r) => r.studentId)).toEqual([ids[3]]);
    const code = row(rows, ids[2]).code!;
    expect(arrangeSubmissions(rows, { q: code.slice(-3) }).map((r) => r.studentId)).toContain(ids[2]);
    expect(arrangeSubmissions(rows, { sort: "submitted" }).map((r) => r.studentId)).toEqual(ids.slice(0, 5));
    expect(arrangeSubmissions(rows, { sort: "submitted", dir: "desc" }).map((r) => r.studentId)).toEqual(ids.slice(0, 5).reverse());
    expect(arrangeSubmissions(rows, { sort: "state" })[0].state).toBe("to-do");
    expect(arrangeSubmissions(rows, { sort: "grader" }).at(-1)?.grader).toBeNull();
  });
});

describe("importedDoneStudents (S27 rule until #35's helper is wired)", () => {
  const sheet = (studentId: number, gradedAt: Date, importedAt = gradedAt) =>
    db
      .insert(sheetGradings)
      .values({ taskId, studentId, graderLabel: "g@example.test", gradedAt, grade: 8, answers: {}, source: "upload", sourceRef: "x", rowKey: `${gradedAt.getTime()}|${studentId}`, importedAt, updatedAt: importedAt })
      .run();

  it("counts the latest imported grading, unless the submission changed after it (a resubmission)", () => {
    makeSubmission(db, taskId, ids[0], { at: T0 });
    makeSubmission(db, taskId, ids[1], { at: new Date(T0.getTime() + 86_400_000) });
    sheet(ids[0], new Date(T0.getTime() + 3600_000));
    sheet(ids[1], new Date(T0.getTime() + 3600_000));
    sheet(ids[2], new Date(T0.getTime() + 3600_000)); // no submission row: done as well
    expect([...importedDoneStudents(db, taskId)].sort()).toEqual([ids[0], ids[2]].sort());
  });

  it("a grading dated after its import counts from the import (a future date never hides a resubmission)", () => {
    makeSubmission(db, taskId, ids[0], { at: new Date(T0.getTime() + 7200_000) });
    sheet(ids[0], new Date(T0.getTime() + 86_400_000 * 30), new Date(T0.getTime() + 3600_000));
    expect(importedDoneStudents(db, taskId).has(ids[0])).toBe(false);
  });
});
