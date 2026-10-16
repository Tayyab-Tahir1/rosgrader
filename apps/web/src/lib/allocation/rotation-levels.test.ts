import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { allocations, gradingMarks, pendingAllocations, pendingGraders, sheetGradings, tasks } from "@/lib/db/schema";
import { memoryDb, testEnv } from "@/test/helpers";
import { reassignStudent } from "./board";
import { type PlanGrader, type PlanStudent, planDistribution, suggestGraders } from "./distribute";
import { rotationUnconfirmed } from "./drops";
import { needsRotationConfirm, pairDistances, priorGradings, rotationLevel, rotationPhrase } from "./rotation";
import { onlyAssigned, repeatSummary, rotationChip, rotationSentence } from "./rotation-level";
import { makeAllocation, makeCourse, makeGrade, makeStudents, makeTask, makeUser, TEST_EPOCH } from "./testing/synthetic";

/**
 * S27 rotation is gradual: graded on the previous task (d=1) is a strong warning, two back medium (both confirm first),
 * three back a light note, four or more back counts as never graded. Removed tasks are skipped when counting.
 */
describe("rotation distance and levels", () => {
  it("levels, phrases and which levels ask for confirmation", () => {
    expect([1, 2, 3, 4, 7].map(rotationLevel)).toEqual(["strong", "medium", "light", null, null]);
    expect([1, 2, 3].map(rotationPhrase)).toEqual(["in the previous task", "2 tasks ago", "3 tasks ago"]);
    expect([1, 2, 3, null].map(needsRotationConfirm)).toEqual([true, true, false, false]);
  });

  it("S46: an allocation not graded yet reads 'assigned', a grading 'graded'", () => {
    expect(rotationSentence("Student 01", null, "in the previous task", false)).toBe("You graded Student 01 in the previous task");
    expect(rotationSentence("Student 01", null, "in the previous task", true)).toBe("Student 01 was assigned to you in the previous task (not graded yet)");
    expect(rotationSentence("Student 01", "Grader Alpha", "2 tasks ago", false)).toBe("Grader Alpha graded Student 01 2 tasks ago");
    expect(rotationSentence("Student 01", "Grader Alpha", "before", true)).toBe("Student 01 was assigned to Grader Alpha before (not graded yet)");
    expect(rotationSentence("this student", "Grader Alpha", "before", true)).toBe("This student was assigned to Grader Alpha before (not graded yet)");
    expect(rotationChip("in the previous task", false)).toBe("You graded them in the previous task");
    expect(rotationChip("2 tasks ago", true)).toBe("Assigned to you 2 tasks ago");
    // the closest distance decides; a grading there wins over an allocation at the same distance
    expect(onlyAssigned([{ distance: 1, assigned: true }, { distance: 2 }])).toBe(true);
    expect(onlyAssigned([{ distance: 1, assigned: true }, { distance: 1 }])).toBe(false);
    expect(onlyAssigned([{ distance: 2 }])).toBe(false);
    expect(onlyAssigned([])).toBe(false);
  });

  it("the preview's repeat summary by level", () => {
    expect(repeatSummary({ strong: 2, medium: 0, light: 1 })).toBe("2 strong, 1 light repeats could not be avoided (marked below).");
    expect(repeatSummary({ strong: 0, medium: 1, light: 0 })).toBe("1 medium repeat could not be avoided (marked below).");
    expect(repeatSummary({ strong: 0, medium: 0, light: 0 })).toBe("No repeat grader–student pairs in the last three tasks.");
  });
});

describe("priorGradings with distance", () => {
  let db: Db;
  let w: ReturnType<typeof world>;

  function world() {
    const admin = makeUser(db, "admin", "Admin Boss", "boss@example.test");
    const alpha = makeUser(db, "grader", "Grader Alpha", "alpha@example.test");
    const bravo = makeUser(db, "grader", "Grader Bravo", "bravo@example.test");
    const course = makeCourse(db, 905);
    const t = [1, 2, 3, 4, 5, 6].map((n) => makeTask(db, course.id, `Task ${n}`, n, null));
    const [s] = makeStudents(db, course.id, 1, 9500);
    return { admin, alpha, bravo, course, t, s };
  }

  beforeEach(() => {
    testEnv();
    db = memoryDb();
    w = world();
  });

  const distances = (taskIndex: number) => (priorGradings(db, w.t[taskIndex].id, [w.s.id]).get(w.s.id) ?? []).map((p) => [p.taskTitle, p.distance]);

  it("counts back from the task (previous = 1) and drops four or more back", () => {
    for (const i of [0, 1, 2, 3, 4]) makeGrade(db, w.t[i].id, w.s.id, w.alpha.id, 5);
    expect(distances(5)).toEqual([
      ["Task 3", 3],
      ["Task 4", 2],
      ["Task 5", 1],
    ]);
  });

  it("skips removed tasks when counting", () => {
    makeGrade(db, w.t[1].id, w.s.id, w.alpha.id, 5);
    db.update(tasks).set({ removedAt: TEST_EPOCH }).where(eq(tasks.id, w.t[3].id)).run();
    makeGrade(db, w.t[3].id, w.s.id, w.bravo.id, 5);
    // Task 6 ← Task 5 (1), Task 3 (2), Task 2 (3); Task 4 is removed and does not count
    expect(distances(5)).toEqual([["Task 2", 3]]);
    makeGrade(db, w.t[4].id, w.s.id, w.alpha.id, 5);
    expect(distances(5)).toEqual([
      ["Task 2", 3],
      ["Task 5", 1],
    ]);
  });

  it("imported history (workbook, responses sheet) and pending graders count the same way", () => {
    const helper = db.insert(pendingGraders).values({ courseId: w.course.id, excelName: "Laura", nameKey: "laura", createdAt: TEST_EPOCH }).returning().get();
    db.insert(pendingAllocations).values({ taskId: w.t[4].id, studentId: w.s.id, pendingGraderId: helper.id }).run();
    db.insert(gradingMarks).values({ taskId: w.t[4].id, studentId: w.s.id, done: true, source: "excel", updatedAt: TEST_EPOCH }).run();
    db.insert(sheetGradings)
      .values({ taskId: w.t[3].id, studentId: w.s.id, graderUserId: w.bravo.id, graderLabel: "Grader Bravo", gradedAt: TEST_EPOCH, grade: 80, answers: {}, source: "upload", sourceRef: "u", rowKey: "k", importedAt: TEST_EPOCH, updatedAt: TEST_EPOCH })
      .run();
    const list = priorGradings(db, w.t[5].id, [w.s.id]).get(w.s.id)!;
    expect(list.map((p) => [p.by, p.graderName, p.distance, p.imported])).toEqual([
      ["user", "Grader Bravo", 2, "responses_sheet"],
      ["pending", "Laura", 1, "excel"],
    ]);
    expect(pairDistances(new Map([[w.s.id, list]])).get(w.s.id)).toEqual(new Map([[w.bravo.id, 2]]));
  });

  it("confirmation: required for the previous task and two back, not for three back", () => {
    makeAllocation(db, w.t[5].id, w.s.id, w.alpha.id);
    makeGrade(db, w.t[2].id, w.s.id, w.alpha.id, 5);
    expect(rotationUnconfirmed(db, w.alpha.id, w.t[5].id, w.s.id)).toBe(false);
    makeGrade(db, w.t[3].id, w.s.id, w.alpha.id, 5);
    expect(rotationUnconfirmed(db, w.alpha.id, w.t[5].id, w.s.id)).toBe(true);
  });

  it("S46: an allocation not graded yet counts at its distance, once per task and grader (a grade wins)", () => {
    makeAllocation(db, w.t[4].id, w.s.id, w.alpha.id);
    makeAllocation(db, w.t[3].id, w.s.id, w.bravo.id);
    makeGrade(db, w.t[3].id, w.s.id, w.bravo.id, 5);
    const list = priorGradings(db, w.t[5].id, [w.s.id]).get(w.s.id)!;
    expect(list.map((p) => [p.taskTitle, p.graderName, p.distance, p.assigned ?? false, p.points])).toEqual([
      ["Task 4", "Grader Bravo", 2, false, 5],
      ["Task 5", "Grader Alpha", 1, true, null],
    ]);
    expect(pairDistances(new Map([[w.s.id, list]])).get(w.s.id)).toEqual(new Map([[w.bravo.id, 2], [w.alpha.id, 1]]));
  });

  it("S46: whoever now holds a student someone else already graded on that task is not counted as assigned", () => {
    makeGrade(db, w.t[4].id, w.s.id, w.alpha.id, 5);
    makeAllocation(db, w.t[4].id, w.s.id, w.bravo.id);
    const list = priorGradings(db, w.t[5].id, [w.s.id]).get(w.s.id)!;
    expect(list.map((p) => [p.graderName, p.assigned ?? false])).toEqual([["Grader Alpha", false]]);
    makeAllocation(db, w.t[5].id, w.s.id, w.bravo.id);
    expect(rotationUnconfirmed(db, w.bravo.id, w.t[5].id, w.s.id)).toBe(false);
  });

  it("S46: holding the student on the previous task (not graded yet) asks to confirm, like a grade", () => {
    makeAllocation(db, w.t[5].id, w.s.id, w.alpha.id);
    makeAllocation(db, w.t[4].id, w.s.id, w.alpha.id);
    expect(rotationUnconfirmed(db, w.alpha.id, w.t[5].id, w.s.id)).toBe(true);
    expect(rotationUnconfirmed(db, w.bravo.id, w.t[5].id, w.s.id)).toBe(false);
  });

  it("S46: reassigning to the grader who holds the student on the previous task says so", () => {
    const admin = { id: w.admin.id, role: "admin" as const };
    makeAllocation(db, w.t[4].id, w.s.id, w.alpha.id);
    expect(() => reassignStudent(db, admin, w.t[5].id, w.s.id, w.alpha.id)).toThrow(
      "This student was assigned to Grader Alpha in the previous task (not graded yet) — confirm to assign anyway",
    );
  });

  it("reassign asks to confirm only for a strong or medium repeat", () => {
    const admin = { id: w.admin.id, role: "admin" as const };
    makeGrade(db, w.t[2].id, w.s.id, w.alpha.id, 5);
    makeGrade(db, w.t[4].id, w.s.id, w.bravo.id, 5);
    reassignStudent(db, admin, w.t[5].id, w.s.id, w.alpha.id);
    expect(db.select().from(allocations).where(eq(allocations.taskId, w.t[5].id)).get()).toMatchObject({ graderId: w.alpha.id, overrideConfirmed: false });
    expect(() => reassignStudent(db, admin, w.t[5].id, w.s.id, w.bravo.id)).toThrow(DomainError);
    reassignStudent(db, admin, w.t[5].id, w.s.id, w.bravo.id, { confirmRotation: true });
    expect(db.select().from(allocations).where(eq(allocations.taskId, w.t[5].id)).get()).toMatchObject({ graderId: w.bravo.id, overrideConfirmed: true });
  });
});

describe("distribution with graded penalties", () => {
  const graders = (n: number): PlanGrader[] => Array.from({ length: n }, (_, i) => ({ id: i + 1, load: 0, courseTotal: 0, gotExtraLast: false }));
  const student = (id: number, prior: Record<number, number> = {}): PlanStudent => ({ id, prior: new Map(Object.entries(prior).map(([g, d]) => [Number(g), d])) });

  it("prefers an older repeat to a recent one", () => {
    // one slot each; 100 met grader 1 last task and grader 2 three tasks ago — a repeat is unavoidable for 100 and 101
    const plan = planDistribution([student(100, { 1: 1, 2: 3 }), student(101, { 1: 2, 2: 1 })], graders(2));
    expect(plan.assignments).toEqual([
      { studentId: 100, graderId: 2, repeat: true, level: "light" },
      { studentId: 101, graderId: 1, repeat: true, level: "medium" },
    ]);
    expect(plan.repeatsByLevel).toEqual({ strong: 0, medium: 1, light: 1 });
  });

  it("never a strong repeat when any alternative keeps the split fair — even two medium ones instead", () => {
    // without the strong surcharge 3 + 0 < 2 + 2 would pick the strong pair
    const plan = planDistribution([student(100, { 1: 1, 2: 2 }), student(101, { 2: 2 })], graders(2));
    expect(plan.assignments.map((a) => [a.studentId, a.graderId, a.level])).toEqual([
      [100, 2, "medium"],
      [101, 1, null],
    ]);
    const tight = planDistribution([student(100, { 1: 1, 2: 1 })], graders(2));
    expect(tight.repeatsByLevel).toEqual({ strong: 1, medium: 0, light: 0 });
  });

  it("four or more back is free (it never reaches the planner)", () => {
    const plan = planDistribution([student(100), student(101)], graders(2));
    expect(plan.repeats).toBe(0);
  });

  it("reassign suggestions: no repeat first, then older repeats; only strong and medium need confirming", () => {
    const g = [1, 2, 3, 4].map((id) => ({ id, load: 0, target: 1 }));
    const out = suggestGraders(g, { prior: new Map([[1, 1], [2, 3], [3, 2]]) });
    expect(out.map((x) => [x.graderId, x.level, x.confirm])).toEqual([
      [4, null, false],
      [2, "light", false],
      [3, "medium", true],
      [1, "strong", true],
    ]);
  });
});
