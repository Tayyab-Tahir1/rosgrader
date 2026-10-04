import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db/db";
import { allocations, courses, tasks, users } from "@/lib/db/schema";
import { memoryDb, testEnv } from "@/test/helpers";
import { parseResponsesSheet } from "./parse";
import { applyResponses, planResponses, responsesFingerprint, UPLOAD_REF } from "./plan";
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
    const source = { kind: "upload" as const, ref: UPLOAD_REF };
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

  it("another grader's allocation of the student shows nothing to me (alpha holds s1, charlie sees [])", () => {
    allocate(w.t2.id, w.s1.id, w.alpha.id);
    expect(pastGradingsOfStudent(db, asGrader(w.charlie.id), w.s1.id)).toEqual([]);
    expect(pastGradingsOfStudent(db, asGrader(w.alpha.id), w.s1.id)).toHaveLength(2);
  });

  it("an allocation in an archived course shows nothing", () => {
    allocate(w.t2.id, w.s1.id, w.charlie.id);
    db.update(courses).set({ status: "archived" }).where(eq(courses.id, w.courseId)).run();
    expect(pastGradingsOfStudent(db, asGrader(w.charlie.id), w.s1.id)).toEqual([]);
  });

  it("graders never see the raw email of a grader who is not in the app; admins do", () => {
    const parsed = parseResponsesSheet(syntheticResponsesSheet([{ ...SYNTHETIC_SUBMISSIONS[1], at: "20/03/2026 10:00:00", email: "unknown.peer@example.test", graderCode: "" }]));
    const source = { kind: "sheet" as const, ref: "1SyntheticResponsesSheetTask1abc" };
    applyResponses(db, w.admin, w.t1.id, parsed, source, { fingerprint: responsesFingerprint(planResponses(db, w.admin, w.t1.id, parsed, source)) });
    allocate(w.t2.id, w.s2.id, w.charlie.id);
    const seen = pastGradingsOfStudent(db, asGrader(w.charlie.id), w.s2.id);
    expect(seen.map((g) => g.graderName)).toEqual(["Another grader (not in the app)", "Grader Bravo"]);
    expect(JSON.stringify(seen)).not.toContain("unknown.peer");
    expect(pastGradingsOfStudent(db, w.admin, w.s2.id).map((g) => g.graderName)).toContain("unknown.peer@example.test");
  });
});
