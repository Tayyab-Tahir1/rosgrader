import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { makeAllocation, makeCourse, makeGrade, makeStudents, makeSubmission, makeTask, makeUser } from "@/lib/allocation/testing/synthetic";
import type { Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { auditLog, gradeAdjustments, grades, scoreOverrides, tasks } from "@/lib/db/schema";
import { addAdjustment, setOverride } from "@/lib/grades/adjustments";
import { loadScores, scoreKey } from "@/lib/grades/repo";
import { buildPublishPreview } from "@/lib/publish/preview";
import type { AssignmentInfo } from "@/lib/publish/types";
import { markApproved } from "@/lib/review/testing";
import { memoryDb, testEnv } from "@/test/helpers";
import { countTestAdjustments, goLive } from "./mode";

const ENV = { ROSGRADER_SAFE_MODE: "0" };
const T0 = new Date("2026-10-01T10:00:00Z");
const POINTS: AssignmentInfo = { assignId: 502, maxGrade: 10, kind: "points", markingWorkflow: false };

let db: Db;
let admin: Actor;
let taskId: number;
let studentIds: number[];
let graderId: number;

beforeEach(() => {
  testEnv();
  db = memoryDb({ safe: true });
  const a = makeUser(db, "admin", "Admin", "a@example.test");
  admin = { id: a.id, role: "admin" };
  const g = makeUser(db, "grader", "Grader Alpha", "g@example.test");
  graderId = g.id;
  const course = makeCourse(db, 37892);
  taskId = makeTask(db, course.id, "Task 2", 2, null, T0).id;
  db.update(tasks).set({ assignId: 502 }).where(eq(tasks.id, taskId)).run();
  const studs = makeStudents(db, course.id, 3, 1000, T0);
  studentIds = studs.map((s) => s.id);
  studs.forEach((s) => {
    makeSubmission(db, taskId, s.id, { at: T0, late: false });
    makeAllocation(db, taskId, s.id, g.id, T0);
  });
});

/** What the reviewer's approval leaves behind: publishing needs approved current grades. */
const approveCurrent = () => db.select().from(grades).where(and(eq(grades.isCurrent, true), eq(grades.isTest, false))).all().forEach((g) => markApproved(db, g.id, admin.id));
const preview = () => {
  approveCurrent();
  return buildPublishPreview(db, admin, taskId, POINTS).rows;
};
const live = (discard: boolean) => goLive(db, admin, { confirm: "LIVE", discardTestGrades: discard }, ENV, T0);

describe("fix 1: overrides and adjustments entered in safe mode never leak into live", () => {
  it("the reviewer's scenario: override 3 in safe mode, go live → the preview shows no grade", () => {
    setOverride(db, admin, taskId, studentIds[0], 3, "test: appeal decision", T0);
    expect(db.select().from(scoreOverrides).get()?.isTest).toBe(true);
    live(true);
    const row = preview().find((r) => r.studentId === studentIds[0])!;
    expect(row).toMatchObject({ status: "no_grade", score: null });
    expect(db.select().from(scoreOverrides).get()?.clearedAt).not.toBeNull();
  });

  it("without discarding, a test override/adjustment is still ignored by every final score once live", () => {
    makeGrade(db, taskId, studentIds[1], graderId, 8);
    setOverride(db, admin, taskId, studentIds[0], 3, "test override", T0);
    addAdjustment(db, admin, taskId, studentIds[1], 1.5, "test bonus", T0);
    expect(loadScores(db, [taskId], ENV).get(scoreKey(taskId, studentIds[1]))?.final).toBe(9.5); // safe: visible while testing
    live(false);
    expect(preview().find((r) => r.studentId === studentIds[0])).toMatchObject({ status: "no_grade", score: null });
    const second = preview().find((r) => r.studentId === studentIds[1])!;
    expect(second).toMatchObject({ status: "ready", score: 8 });
    expect(second.feedback).not.toContain("test bonus");
    expect(loadScores(db, [taskId]).get(scoreKey(taskId, studentIds[1]))).toMatchObject({ final: 8, adjustments: [] });
    expect(loadScores(db, [taskId]).has(scoreKey(taskId, studentIds[0]))).toBe(false);
  });

  it("discarding soft-deletes them (history kept) and the Go-live counts include them", () => {
    setOverride(db, admin, taskId, studentIds[0], 3, "test override", T0);
    addAdjustment(db, admin, taskId, studentIds[1], 1, "test bonus", T0);
    addAdjustment(db, admin, taskId, studentIds[2], -1, "test penalty", T0);
    expect(countTestAdjustments(db)).toBe(3);
    const r = live(true);
    expect(r).toMatchObject({ discardedAdjustments: 3 });
    expect(db.select().from(gradeAdjustments).all().every((a) => a.removedAt !== null)).toBe(true);
    expect(db.select().from(gradeAdjustments).all()).toHaveLength(2);
    expect(countTestAdjustments(db)).toBe(0);
    expect(db.select().from(auditLog).all().map((a) => a.action)).toContain("safety.discard_test_adjustments");
  });

  it("things entered once live are real and count", () => {
    makeGrade(db, taskId, studentIds[1], graderId, 8);
    live(true);
    addAdjustment(db, admin, taskId, studentIds[1], 1, "real bonus", T0);
    expect(db.select().from(gradeAdjustments).get()?.isTest).toBe(false);
    expect(loadScores(db, [taskId]).get(scoreKey(taskId, studentIds[1]))?.final).toBe(9);
  });

  it("system late penalties are not test data", () => {
    const row = db.insert(gradeAdjustments).values({ taskId, studentId: studentIds[0], kind: "late_penalty", points: -1, reason: "late", createdBy: null, createdAt: T0 }).returning().get();
    expect(row.isTest).toBe(false);
  });
});

describe("fix 5: discarding a test grade restores the real grade it superseded", () => {
  it("brings back the most recent non-test grade as current", () => {
    const real = makeGrade(db, taskId, studentIds[0], graderId, 7);
    // a test resubmission replaces it, and a second one replaces that
    db.update(grades).set({ isCurrent: false }).where(eq(grades.id, real.id)).run();
    const t1 = makeGrade(db, taskId, studentIds[0], graderId, 4);
    db.update(grades).set({ isTest: true, isCurrent: false, supersededGradeId: real.id }).where(eq(grades.id, t1.id)).run();
    const t2 = makeGrade(db, taskId, studentIds[0], graderId, 5);
    db.update(grades).set({ isTest: true, supersededGradeId: t1.id }).where(eq(grades.id, t2.id)).run();

    const r = live(true);
    expect(r).toMatchObject({ discarded: 1, restored: 1 });
    const current = db.select().from(grades).where(and(eq(grades.studentId, studentIds[0]), eq(grades.isCurrent, true))).all();
    expect(current.map((g) => g.id)).toEqual([real.id]);
    expect(db.select().from(grades).where(eq(grades.id, t2.id)).get()?.discardedAt).not.toBeNull();
    expect(db.select().from(auditLog).all().map((a) => a.action)).toContain("safety.restore_grade");
    expect(preview().find((x) => x.studentId === studentIds[0])).toMatchObject({ status: "ready", score: 7 });
  });

  it("a student whose only grade was a test grade is simply ungraded again", () => {
    const t = makeGrade(db, taskId, studentIds[1], graderId, 4);
    db.update(grades).set({ isTest: true }).where(eq(grades.id, t.id)).run();
    expect(live(true)).toMatchObject({ discarded: 1, restored: 0 });
    expect(db.select().from(grades).where(eq(grades.isCurrent, true)).all()).toHaveLength(0);
  });

  it("never restores a discarded grade or leaves two current grades", () => {
    const t = makeGrade(db, taskId, studentIds[2], graderId, 4);
    db.update(grades).set({ isTest: true }).where(eq(grades.id, t.id)).run();
    live(true);
    expect(db.select().from(grades).where(and(eq(grades.studentId, studentIds[2]), eq(grades.isCurrent, true))).all()).toHaveLength(0);
  });
});

describe("S9 N1: Go live restores exactly the grade the test grade superseded", () => {
  it("not a re-score history copy that happens to have a newer id", () => {
    // real grade R was re-scored in place; the re-score inserted its old version as a non-current copy H (newer id)
    const r = makeGrade(db, taskId, studentIds[0], graderId, 7);
    const h = db.insert(grades).values({ ...r, id: undefined, isCurrent: false, points: 5 }).returning().get();
    expect(h.id).toBeGreaterThan(r.id);
    // back to safe, then a test resubmission replaces R
    db.update(grades).set({ isCurrent: false }).where(eq(grades.id, r.id)).run();
    const t = makeGrade(db, taskId, studentIds[0], graderId, 4);
    db.update(grades).set({ isTest: true, supersededGradeId: r.id }).where(eq(grades.id, t.id)).run();

    expect(live(true)).toMatchObject({ discarded: 1, restored: 1 });
    const current = db.select().from(grades).where(and(eq(grades.studentId, studentIds[0]), eq(grades.isCurrent, true))).all();
    expect(current.map((g) => g.id)).toEqual([r.id]);
    expect(db.select().from(grades).where(eq(grades.id, h.id)).get()?.isCurrent).toBe(false);
    expect(preview().find((x) => x.studentId === studentIds[0])).toMatchObject({ status: "ready", score: 7 });
  });

  it("follows the chain back through several test grades", () => {
    const r = makeGrade(db, taskId, studentIds[1], graderId, 6);
    const h = db.insert(grades).values({ ...r, id: undefined, isCurrent: false }).returning().get();
    db.update(grades).set({ isCurrent: false }).where(eq(grades.id, r.id)).run();
    const t1 = makeGrade(db, taskId, studentIds[1], graderId, 3);
    db.update(grades).set({ isTest: true, isCurrent: false, supersededGradeId: r.id }).where(eq(grades.id, t1.id)).run();
    const t2 = makeGrade(db, taskId, studentIds[1], graderId, 2);
    db.update(grades).set({ isTest: true, supersededGradeId: t1.id }).where(eq(grades.id, t2.id)).run();
    live(true);
    expect(db.select().from(grades).where(and(eq(grades.studentId, studentIds[1]), eq(grades.isCurrent, true))).all().map((g) => g.id)).toEqual([r.id]);
    expect(h.id).not.toBe(r.id);
  });

  it("a chain that ends in a test grade with no predecessor leaves the student ungraded", () => {
    const t1 = makeGrade(db, taskId, studentIds[2], graderId, 3);
    db.update(grades).set({ isTest: true, isCurrent: false }).where(eq(grades.id, t1.id)).run();
    const t2 = makeGrade(db, taskId, studentIds[2], graderId, 2);
    db.update(grades).set({ isTest: true, supersededGradeId: t1.id }).where(eq(grades.id, t2.id)).run();
    expect(live(true)).toMatchObject({ restored: 0 });
    expect(db.select().from(grades).where(and(eq(grades.studentId, studentIds[2]), eq(grades.isCurrent, true))).all()).toHaveLength(0);
  });
});

describe("fix round 1, item 3: test grades saved before supersededGradeId existed", () => {
  it("fall back to the latest real grade created before them — not a re-score history copy with a newer id", () => {
    const r = makeGrade(db, taskId, studentIds[0], graderId, 7, { at: new Date("2026-10-01T09:00:00Z") });
    const h = db.insert(grades).values({ ...r, id: undefined, isCurrent: false, points: 5 }).returning().get(); // same created_at, newer id
    db.update(grades).set({ isCurrent: false }).where(eq(grades.id, r.id)).run();
    const t = makeGrade(db, taskId, studentIds[0], graderId, 4, { at: new Date("2026-10-01T09:30:00Z") });
    db.update(grades).set({ isTest: true }).where(eq(grades.id, t.id)).run(); // supersededGradeId stays NULL: a legacy row
    expect(h.id).toBeGreaterThan(r.id);
    expect(live(true)).toMatchObject({ discarded: 1, restored: 1 });
    expect(db.select().from(grades).where(and(eq(grades.studentId, studentIds[0]), eq(grades.isCurrent, true))).all().map((g) => g.id)).toEqual([r.id]);
  });

  it("a chain of legacy test grades still ends at the real grade; a real grade created after the test grade is never picked", () => {
    const r = makeGrade(db, taskId, studentIds[1], graderId, 6, { at: new Date("2026-10-01T08:00:00Z") });
    db.update(grades).set({ isCurrent: false }).where(eq(grades.id, r.id)).run();
    const t1 = makeGrade(db, taskId, studentIds[1], graderId, 3, { at: new Date("2026-10-01T09:00:00Z") });
    db.update(grades).set({ isTest: true, isCurrent: false }).where(eq(grades.id, t1.id)).run();
    const t2 = makeGrade(db, taskId, studentIds[1], graderId, 2, { at: new Date("2026-10-01T10:00:00Z") });
    db.update(grades).set({ isTest: true }).where(eq(grades.id, t2.id)).run();
    db.insert(grades).values({ ...r, id: undefined, isCurrent: false, points: 9, createdAt: new Date("2026-10-02T10:00:00Z") }).run(); // a real grade created after the test grades
    live(true);
    expect(db.select().from(grades).where(and(eq(grades.studentId, studentIds[1]), eq(grades.isCurrent, true))).all().map((g) => g.id)).toEqual([r.id]);
  });
});

