import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db/db";
import { allocations, tasks, users } from "@/lib/db/schema";
import { memoryDb, testEnv } from "@/test/helpers";
import { parseResponsesSheet } from "./parse";
import { applyResponses, planResponses, responsesFingerprint } from "./plan";
import { SYNTHETIC_SUBMISSIONS, syntheticResponsesSheet } from "./testing/fixture";
import { responsesWorld } from "./testing/world";
import { myPastGradings, pastGradingsOfStudent } from "./visible";

describe("who sees imported past gradings", () => {
  let db: Db;
  let w: ReturnType<typeof responsesWorld>;

  beforeEach(() => {
    testEnv();
    db = memoryDb();
    w = responsesWorld(db);
    const parsed = parseResponsesSheet(syntheticResponsesSheet(SYNTHETIC_SUBMISSIONS));
    const source = { kind: "upload" as const, ref: "d".repeat(64) };
    applyResponses(db, w.admin, w.t1.id, parsed, source, { fingerprint: responsesFingerprint(planResponses(db, w.admin, w.t1.id, parsed, source)) });
  });

  const allocate = (taskId: number, studentId: number, graderId: number) =>
    db.insert(allocations).values({ taskId, studentId, graderId, assignedBy: w.admin.id, assignedAt: w.now }).run();
  const asGrader = (id: number) => ({ id, role: "grader" as const });

  it("admins see every grading of the student, with the comment to the teachers, latest and earlier", () => {
    const list = pastGradingsOfStudent(db, w.admin, w.s1.id);
    expect(list.map((g) => [g.graderName, g.grade, g.latest, g.label])).toEqual([
      ["Outside Helper", 90, true, "Imported (responses sheet)"],
      ["Grader Alpha", 72.5, false, "Imported (responses sheet)"],
    ]);
    expect(list[1]).toMatchObject({ taskTitle: "Task 1", commentTeachers: "Borderline on criterion 4.", answers: expect.objectContaining({}) });
  });

  it("a grader sees them only for a student allocated to them now (any task), and never the teachers' comment", () => {
    expect(pastGradingsOfStudent(db, asGrader(w.charlie.id), w.s1.id)).toEqual([]);
    allocate(w.t2.id, w.s1.id, w.charlie.id);
    const list = pastGradingsOfStudent(db, asGrader(w.charlie.id), w.s1.id);
    expect(list).toHaveLength(2);
    expect(list[1]).toMatchObject({ grade: 72.5, commentStudent: "Good structure; check the wheel spacing.", graderName: "Grader Alpha" });
    expect(list.every((g) => !("commentTeachers" in g))).toBe(true);
    expect(pastGradingsOfStudent(db, asGrader(w.charlie.id), w.s2.id)).toEqual([]);
  });

  it("an allocation on a removed task or an inactive account shows nothing", () => {
    allocate(w.t2.id, w.s1.id, w.charlie.id);
    db.update(tasks).set({ removedAt: w.now }).where(eq(tasks.id, w.t2.id)).run();
    expect(pastGradingsOfStudent(db, asGrader(w.charlie.id), w.s1.id)).toEqual([]);
    db.update(tasks).set({ removedAt: null }).where(eq(tasks.id, w.t2.id)).run();
    db.update(users).set({ active: false }).where(eq(users.id, w.charlie.id)).run();
    expect(pastGradingsOfStudent(db, asGrader(w.charlie.id), w.s1.id)).toEqual([]);
  });

  it("“My past grading”: a grader's own imported gradings, without the teachers' comment", () => {
    const mine = myPastGradings(db, asGrader(w.alpha.id));
    expect(mine.map((g) => [g.studentName, g.taskTitle, g.grade, g.latest])).toEqual([
      ["Synthetic Student 03", "Task 1", null, true],
      ["Synthetic Student 01", "Task 1", 72.5, false],
    ]);
    expect(mine.every((g) => !("commentTeachers" in g))).toBe(true);
    expect(myPastGradings(db, asGrader(w.charlie.id))).toEqual([]);
  });
});
