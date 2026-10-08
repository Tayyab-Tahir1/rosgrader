import { beforeEach, describe, expect, it } from "vitest";
import { makeAllocation, makeCourse, makeStudents, makeSubmission, makeTask, makeUser, TEST_EPOCH } from "@/lib/allocation/testing/synthetic";
import type { Db } from "@/lib/db/db";
import { externalGrades, gradingMarks, pendingGraders, sheetGradings } from "@/lib/db/schema";
import { memoryDb, testEnv } from "@/test/helpers";
import { importedDoneKeys, importedGradings, importedKey, WORKBOOK_GRADER } from "./imported-done";
import { UNKNOWN_GRADER } from "./visible";

const HOUR = 3600_000;

describe("importedGradings: the latest imported grading per task and student", () => {
  let db: Db;
  let taskId: number;
  let other: number;
  let s: { id: number }[];
  let grader: number;

  const row = (studentId: number, at: Date, grade: number | null, who: { user?: number; pending?: number; label?: string } = { user: grader }, t = taskId) =>
    db
      .insert(sheetGradings)
      .values({
        taskId: t,
        studentId,
        graderUserId: who.user ?? null,
        pendingGraderId: who.pending ?? null,
        graderLabel: who.label ?? "Grader One",
        gradedAt: at,
        grade,
        answers: {},
        source: "upload",
        sourceRef: "upload",
        rowKey: `${t}|${studentId}|${at.getTime()}`,
        importedAt: at,
        updatedAt: at,
      })
      .run();

  beforeEach(() => {
    testEnv();
    db = memoryDb();
    const course = makeCourse(db, 801);
    taskId = makeTask(db, course.id, "Task 1", 1, null).id;
    other = makeTask(db, course.id, "Task 2", 2, null).id;
    s = makeStudents(db, course.id, 4, 8100);
    grader = makeUser(db, "grader", "Grader One", "grader.one@example.test").id;
  });

  it("keeps the latest row, names the grader safely, and flags a submission newer than the grading", () => {
    const t0 = new Date(TEST_EPOCH.getTime() + 10 * HOUR);
    row(s[0].id, new Date(t0.getTime() - HOUR), 40);
    row(s[0].id, t0, 93.33);
    makeSubmission(db, taskId, s[0].id, { at: new Date(t0.getTime() - 2 * HOUR) });
    row(s[1].id, t0, 70);
    makeSubmission(db, taskId, s[1].id, { at: new Date(t0.getTime() + HOUR) });
    const helper = db.insert(pendingGraders).values({ courseId: 1, excelName: "Laura", nameKey: "laura", createdAt: TEST_EPOCH }).returning().get().id;
    row(s[2].id, t0, 55, { pending: helper });
    row(s[3].id, t0, null, { label: "peer.alias@example.test" });
    row(s[3].id, t0, 88, { user: grader }, other);

    const map = importedGradings(db, [taskId]);
    expect(map.get(importedKey(taskId, s[0].id))).toEqual({ taskId, studentId: s[0].id, source: "sheet", grade: 93.33, gradedAt: t0, graderName: "Grader One", resubmitted: false });
    expect(map.get(importedKey(taskId, s[1].id))).toMatchObject({ grade: 70, resubmitted: true });
    expect(map.get(importedKey(taskId, s[2].id))).toMatchObject({ graderName: "Laura", resubmitted: false });
    // a grader with no account: never the sheet's email
    expect(map.get(importedKey(taskId, s[3].id))).toMatchObject({ grade: null, graderName: UNKNOWN_GRADER });
    expect(map.has(importedKey(other, s[3].id))).toBe(false);
    expect(map.size).toBe(4);
  });

  it("a grading dated after its import counts from the import: a later resubmission still makes it to do again", () => {
    const importedAt = new Date(TEST_EPOCH.getTime() + 10 * HOUR);
    db.insert(sheetGradings)
      .values({ taskId, studentId: s[0].id, graderUserId: grader, graderLabel: "x", gradedAt: new Date(importedAt.getTime() + 1000 * HOUR), grade: 90, answers: {}, source: "sheet", sourceRef: "r", rowKey: "future", importedAt, updatedAt: importedAt })
      .run();
    makeSubmission(db, taskId, s[0].id, { at: new Date(importedAt.getTime() + HOUR) });
    expect(importedGradings(db, [taskId]).get(importedKey(taskId, s[0].id))).toMatchObject({ resubmitted: true, gradedAt: importedAt });
  });

  it("no tasks, no rows", () => {
    expect(importedGradings(db, []).size).toBe(0);
    expect(importedGradings(db, [taskId]).size).toBe(0);
  });

  describe("S39: Done marks from the grading workbook", () => {
    const mark = (studentId: number, done: boolean, at: Date, t = taskId) =>
      db.insert(gradingMarks).values({ taskId: t, studentId, done, source: "excel", updatedAt: at }).run();

    it("count as graded by the student's holder, with the points from Moodle once it has them", () => {
      const imported = new Date(TEST_EPOCH.getTime() + 10 * HOUR);
      makeSubmission(db, taskId, s[0].id, { at: TEST_EPOCH });
      makeAllocation(db, taskId, s[0].id, grader);
      mark(s[0].id, true, imported);
      makeSubmission(db, taskId, s[1].id, { at: TEST_EPOCH });
      mark(s[1].id, true, imported);
      mark(s[2].id, false, imported);
      expect(importedGradings(db, [taskId]).get(importedKey(taskId, s[0].id))).toEqual({
        taskId,
        studentId: s[0].id,
        source: "excel",
        grade: null,
        gradedAt: imported,
        graderName: "Grader One",
        resubmitted: false,
      });
      expect(importedGradings(db, [taskId]).get(importedKey(taskId, s[1].id))?.graderName).toBe(WORKBOOK_GRADER);
      expect(importedGradings(db, [taskId]).has(importedKey(taskId, s[2].id))).toBe(false);
      db.insert(externalGrades).values({ taskId, studentId: s[0].id, source: "moodle", grade: 8.5, importedAt: imported }).run();
      expect(importedGradings(db, [taskId]).get(importedKey(taskId, s[0].id))?.grade).toBe(8.5);
      expect([...importedDoneKeys(db, [taskId])].sort()).toEqual([importedKey(taskId, s[0].id), importedKey(taskId, s[1].id)].sort());
    });

    it("stay graded after a later submission (as distribution and the reminders read them); a responses-sheet grading wins", () => {
      const imported = new Date(TEST_EPOCH.getTime() + 10 * HOUR);
      makeSubmission(db, taskId, s[0].id, { at: new Date(imported.getTime() + HOUR) });
      mark(s[0].id, true, imported);
      expect(importedGradings(db, [taskId]).get(importedKey(taskId, s[0].id))?.resubmitted).toBe(false);
      expect(importedDoneKeys(db, [taskId])).toEqual(new Set([importedKey(taskId, s[0].id)]));
      mark(s[1].id, true, imported);
      row(s[1].id, imported, 77);
      expect(importedGradings(db, [taskId]).get(importedKey(taskId, s[1].id))).toMatchObject({ source: "sheet", grade: 77 });
    });
  });
});
