import { and, eq, isNull } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { makeCourse, makeGrade, makeStudents, makeSubmission, makeTask, makeUser } from "@/lib/allocation/testing/synthetic";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { auditLog, courses, gradeAdjustments, tasks } from "@/lib/db/schema";
import { memoryDb, testEnv } from "@/test/helpers";
import { addAdjustment, clearOverride, latePenaltyPoints, recomputeLatePenalties, refreshLatePenalties, removeAdjustment, setOverride, syncLatePenalty } from "./adjustments";
import { loadScores, scoreKey } from "./repo";
import { updateTaskSettings } from "./settings";

const H = 3_600_000;
const due = new Date("2026-09-18T10:00:00Z");
const on = { enabled: true, pointsPerDay: 1, cap: null, graceMinutes: 0 };

describe("late penalty rule", () => {
  it("is off by default and zero on time", () => {
    expect(latePenaltyPoints({ ...on, enabled: false }, { submittedAt: new Date(due.getTime() + 50 * H), dueAt: due, extensionUntil: null }).points).toBe(0);
    expect(latePenaltyPoints(on, { submittedAt: due, dueAt: due, extensionUntil: null }).points).toBe(0);
  });

  it("counts started days after the deadline, with grace and cap", () => {
    expect(latePenaltyPoints(on, { submittedAt: new Date(due.getTime() + 1), dueAt: due, extensionUntil: null })).toEqual({ points: 1, daysLate: 1 });
    expect(latePenaltyPoints(on, { submittedAt: new Date(due.getTime() + 25 * H), dueAt: due, extensionUntil: null })).toEqual({ points: 2, daysLate: 2 });
    expect(latePenaltyPoints({ ...on, graceMinutes: 30 }, { submittedAt: new Date(due.getTime() + 20 * 60_000), dueAt: due, extensionUntil: null }).points).toBe(0);
    expect(latePenaltyPoints({ ...on, pointsPerDay: 1.5, cap: 3 }, { submittedAt: new Date(due.getTime() + 100 * H), dueAt: due, extensionUntil: null })).toEqual({ points: 3, daysLate: 5 });
  });

  it("respects extensions: late only after the extended deadline", () => {
    const ext = new Date(due.getTime() + 48 * H);
    expect(latePenaltyPoints(on, { submittedAt: new Date(due.getTime() + 30 * H), dueAt: due, extensionUntil: ext }).points).toBe(0);
    expect(latePenaltyPoints(on, { submittedAt: new Date(ext.getTime() + H), dueAt: due, extensionUntil: ext }).points).toBe(1);
  });
});

describe("adjustments and overrides", () => {
  let db: Db;
  let admin: ReturnType<typeof makeUser>;
  let grader: ReturnType<typeof makeUser>;
  let taskId: number;
  let studentId: number;
  const A = () => ({ id: admin.id, role: "admin" as const });

  beforeEach(() => {
    testEnv();
    db = memoryDb();
    admin = makeUser(db, "admin", "Admin", "a@example.test");
    grader = makeUser(db, "grader", "Grader", "g@example.test");
    const course = makeCourse(db, 1);
    taskId = makeTask(db, course.id, "Task 2", 2, due).id;
    studentId = makeStudents(db, course.id, 1, 0)[0].id;
    makeSubmission(db, taskId, studentId, { at: new Date(due.getTime() + 30 * H), late: true });
    makeGrade(db, taskId, studentId, grader.id, 8);
  });

  const final = () => loadScores(db, [taskId]).get(scoreKey(taskId, studentId));

  it("adjustments add up; removal is kept for history; everything is audited", () => {
    const bonus = addAdjustment(db, A(), taskId, studentId, 1.5, "bonus: extra feature");
    addAdjustment(db, A(), taskId, studentId, -0.5, "  missing   screenshot ");
    expect(final()).toMatchObject({ final: 9, adjustmentTotal: 1 });
    expect(final()?.adjustments.map((a) => a.reason)).toEqual(["bonus: extra feature", "missing screenshot"]);
    removeAdjustment(db, A(), bonus.id);
    expect(final()?.final).toBe(7.5);
    expect(db.select().from(gradeAdjustments).all()).toHaveLength(2);
    const actions = db.select().from(auditLog).all().map((a) => a.action);
    expect(actions.filter((a) => a === "grade.adjustment_add")).toHaveLength(2);
    expect(actions).toContain("grade.adjustment_remove");
  });

  it("an override wins over rubric + adjustments until cleared", () => {
    addAdjustment(db, A(), taskId, studentId, 1, "bonus");
    setOverride(db, A(), taskId, studentId, 6, "appeal decision");
    expect(final()).toMatchObject({ computed: 9, final: 6, overridden: true });
    setOverride(db, A(), taskId, studentId, 7, "appeal revised");
    expect(final()?.final).toBe(7);
    clearOverride(db, A(), taskId, studentId);
    expect(final()).toMatchObject({ final: 9, overridden: false });
    expect(() => clearOverride(db, A(), taskId, studentId)).toThrow(DomainError);
  });

  it("requires a reason and sane points", () => {
    expect(() => addAdjustment(db, A(), taskId, studentId, 1, "   ")).toThrow(/reason/);
    expect(() => addAdjustment(db, A(), taskId, studentId, 0, "x")).toThrow(DomainError);
    expect(() => addAdjustment(db, A(), taskId, studentId, Number.NaN, "x")).toThrow(DomainError);
    expect(() => setOverride(db, A(), taskId, studentId, 5, "")).toThrow(/reason/);
  });

  it("graders cannot adjust or override; archived courses refuse", () => {
    const G = { id: grader.id, role: "grader" as const };
    expect(() => addAdjustment(db, G, taskId, studentId, 1, "x")).toThrow(AccessDeniedError);
    expect(() => setOverride(db, G, taskId, studentId, 1, "x")).toThrow(AccessDeniedError);
    expect(() => recomputeLatePenalties(db, G, taskId)).toThrow(AccessDeniedError);
    db.update(courses).set({ status: "archived" }).run();
    expect(() => addAdjustment(db, A(), taskId, studentId, 1, "x")).toThrow(/archived/);
  });

  it("the automatic late penalty is a visible system adjustment, recomputed when settings change", () => {
    expect(db.transaction((tx) => syncLatePenalty(tx, taskId, studentId))).toBe(0);
    updateTaskSettings(db, A(), taskId, { latePenalty: { ...on, pointsPerDay: 1 } });
    expect(recomputeLatePenalties(db, A(), taskId)).toEqual({ changed: 1, penalised: 1 });
    expect(final()).toMatchObject({ final: 6 });
    expect(final()?.adjustments[0]).toMatchObject({ kind: "late_penalty", points: -2, createdBy: null, reason: "late penalty: 2 days late × 1" });
    // idempotent
    expect(recomputeLatePenalties(db, A(), taskId)).toEqual({ changed: 0, penalised: 1 });
    // it cannot be removed by hand
    expect(() => removeAdjustment(db, A(), final()!.adjustments[0].id)).toThrow(/late-penalty settings/);
    // switching the rule off removes it
    updateTaskSettings(db, A(), taskId, { latePenalty: { ...on, enabled: false } });
    recomputeLatePenalties(db, A(), taskId);
    expect(final()?.final).toBe(8);
    const active = db
      .select()
      .from(gradeAdjustments)
      .where(and(eq(gradeAdjustments.kind, "late_penalty"), isNull(gradeAdjustments.removedAt)))
      .all();
    expect(active).toEqual([]);
  });
});

describe("review round 1 — adjustments", () => {
  let db: Db;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
  });

  it("refuses students outside the task's course", () => {
    const admin = makeUser(db, "admin", "Admin", "a@example.test");
    const course = makeCourse(db, 1);
    const t = makeTask(db, course.id, "Task 1", 1, due);
    const [stranger] = makeStudents(db, makeCourse(db, 2, "Other").id, 1, 50);
    const A = { id: admin.id, role: "admin" as const };
    expect(() => addAdjustment(db, A, t.id, stranger.id, 1, "x")).toThrow(/not in this course/);
    expect(() => setOverride(db, A, t.id, stranger.id, 1, "x")).toThrow(/not in this course/);
  });

  it("late penalties refresh for a whole course after a Moodle sync (system action)", () => {
    const admin = makeUser(db, "admin", "Admin", "a@example.test");
    const course = makeCourse(db, 1);
    const t = makeTask(db, course.id, "Task 1", 1, due);
    const [s] = makeStudents(db, course.id, 1, 0);
    makeSubmission(db, t.id, s.id, { at: new Date(due.getTime() + 2 * H), late: true });
    makeGrade(db, t.id, s.id, admin.id, 8);
    updateTaskSettings(db, { id: admin.id, role: "admin" }, t.id, { latePenalty: on });
    expect(refreshLatePenalties(db, course.id)).toBe(1);
    expect(loadScores(db, [t.id]).get(scoreKey(t.id, s.id))?.final).toBe(7);
    expect(refreshLatePenalties(db, course.id)).toBe(0);
  });
});

describe("S52: loadScores caps at the task's Moodle maximum", () => {
  it("uses tasks.max_grade, and caps tasks without one at 100 (S53)", () => {
    testEnv();
    const db = memoryDb();
    const course = makeCourse(db, 37892);
    const capped = makeTask(db, course.id, "Task 1", 1, due);
    const open = makeTask(db, course.id, "Task 2", 2, due);
    const grader = makeUser(db, "grader", "Grader Alpha", "alpha@example.test");
    const [student] = makeStudents(db, course.id, 1, 1000);
    db.update(tasks).set({ maxGrade: 100 }).where(eq(tasks.id, capped.id)).run();
    makeGrade(db, capped.id, student.id, grader.id, 107.5);
    makeGrade(db, open.id, student.id, grader.id, 107.5);
    const scores = loadScores(db, [capped.id, open.id]);
    expect(scores.get(scoreKey(capped.id, student.id))).toMatchObject({ rubricScore: 107.5, final: 100, cappedAtMax: true });
    expect(scores.get(scoreKey(open.id, student.id))).toMatchObject({ rubricScore: 107.5, final: 100, cappedAtMax: true, maxScore: 100 });
  });
});
