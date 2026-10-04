import { beforeEach, describe, expect, it } from "vitest";
import { loadBoard } from "@/lib/allocation/board";
import { loadQueue } from "@/lib/allocation/queue";
import { makeAllocation, makeCourse, makeGrade, makeStudents, makeSubmission, makeTask, makeUser, TEST_EPOCH } from "@/lib/allocation/testing/synthetic";
import type { Db } from "@/lib/db/db";
import { sheetGradings } from "@/lib/db/schema";
import { courseOverview, graderStats } from "@/lib/grades/overview";
import { remindGraders } from "@/lib/mail/notify";
import { loadEligibility } from "@/lib/moodle/eligibility";
import { taskProgress } from "@/lib/notify/tick";
import { reviewCount } from "@/lib/review/review";
import { memoryDb, testEnv } from "@/test/helpers";

const HOUR = 3600_000;
const graded = new Date(TEST_EPOCH.getTime() + 48 * HOUR);
const now = new Date(TEST_EPOCH.getTime() + 30 * 24 * HOUR);

/**
 * S27: an imported responses-sheet grading completes the student on that task everywhere — unless they resubmitted
 * after it — and an app grade always wins. Students: a imported, b imported then resubmitted, c imported + app grade,
 * d nothing; e imported and not allocated; f held by Bravo and imported.
 */
describe("an imported grading counts as graded (imported)", () => {
  let db: Db;
  let w: ReturnType<typeof world>;

  function world() {
    const admin = makeUser(db, "admin", "Admin Boss", "boss@example.test");
    const alpha = makeUser(db, "grader", "Grader Alpha", "alpha@example.test");
    const bravo = makeUser(db, "grader", "Grader Bravo", "bravo@example.test");
    const course = makeCourse(db, 902);
    const t1 = makeTask(db, course.id, "Task 1", 1, new Date(TEST_EPOCH.getTime() + 24 * HOUR));
    const [a, b, c, d, e, f] = makeStudents(db, course.id, 6, 9200);
    for (const st of [a, c, d, e, f]) makeSubmission(db, t1.id, st.id, { at: TEST_EPOCH });
    // b resubmitted after the sheet grading
    makeSubmission(db, t1.id, b.id, { at: new Date(graded.getTime() + HOUR), version: "resubmitted" });
    for (const st of [a, b, c, d]) makeAllocation(db, t1.id, st.id, alpha.id);
    makeAllocation(db, t1.id, f.id, bravo.id);
    const imported = (studentId: number, grade: number) =>
      db
        .insert(sheetGradings)
        .values({ taskId: t1.id, studentId, graderUserId: alpha.id, graderLabel: "Grader Alpha", gradedAt: graded, grade, answers: {}, source: "upload", sourceRef: "upload", rowKey: `r${studentId}`, importedAt: graded, updatedAt: graded })
        .run();
    for (const st of [a, b, c, e, f]) imported(st.id, 93.33);
    makeGrade(db, t1.id, c.id, alpha.id, 7, { at: graded });
    return { admin, alpha, bravo, course, t1, a, b, c, d, e, f };
  }

  beforeEach(() => {
    testEnv();
    db = memoryDb();
    w = world();
  });

  it("my queue: imported → graded with the imported chip; resubmitted → to do again; app grade wins; nothing → to do", () => {
    const rows = new Map(loadQueue(db, { id: w.alpha.id, role: "grader" }, w.t1.id).map((r) => [r.studentId, r]));
    expect(rows.get(w.a.id)).toMatchObject({ state: "graded", imported: { grade: 93.33, gradedAt: graded, graderName: "Grader Alpha", resubmitted: false } });
    expect(rows.get(w.b.id)).toMatchObject({ state: "to-do", imported: { resubmitted: true } });
    expect(rows.get(w.c.id)).toMatchObject({ state: "graded", imported: null, points: 7 });
    expect(rows.get(w.d.id)).toMatchObject({ state: "to-do", imported: null });
  });

  it("overview: the cell is graded (imported) and counts in the task's progress; grader stats count it", () => {
    const o = courseOverview(db, { id: w.admin.id, role: "admin" }, w.course.id);
    const cell = (id: number) => o.rows.find((r) => r.student.id === id)!.cells[0];
    expect(cell(w.a.id)).toMatchObject({ status: "graded", imported: { grade: 93.33, graderName: "Grader Alpha" } });
    expect(cell(w.b.id)).toMatchObject({ status: "submitted", imported: { resubmitted: true } });
    expect(cell(w.c.id)).toMatchObject({ status: "graded", imported: null, points: 7 });
    expect(cell(w.d.id)).toMatchObject({ status: "submitted", imported: null });
    expect(o.tasks[0]).toMatchObject({ graded: 4 });
    const alpha = graderStats(db, { id: w.admin.id, role: "admin" }, w.course.id).find((g) => g.id === w.alpha.id)!;
    expect(alpha).toMatchObject({ assigned: 4, graded: 2, remaining: 2 });
  });

  it("distribution: an imported student is not offered as new; the board shows held ones as already graded on the sheet", () => {
    const state = new Map(loadEligibility(db, w.t1.id, now).map((e) => [e.studentId, e.result.state]));
    expect(state.get(w.e.id)).toBe("already_graded");
    expect(state.get(w.b.id)).toBe("eligible");
    const board = loadBoard(db, { id: w.admin.id, role: "admin" }, w.t1.id, now);
    expect(board.pool.map((p) => p.studentId)).not.toContain(w.e.id);
    const row = (id: number) => board.rows.find((r) => r.studentId === id)!;
    expect(row(w.a.id)).toMatchObject({ state: "graded", gradedOnSheet: true });
    expect(row(w.b.id)).toMatchObject({ gradedOnSheet: false });
    expect(row(w.c.id)).toMatchObject({ state: "graded", gradedOnSheet: false });
    expect(board.graders.find((g) => g.id === w.alpha.id)).toMatchObject({ load: 4, graded: 2 });
  });

  it("reminders and notifications: imported students are not waiting for a grade", () => {
    expect(taskProgress(db, w.t1, now).notGraded.get(w.alpha.id)).toBe(2);
    expect(taskProgress(db, w.t1, now).notGraded.get(w.bravo.id)).toBeUndefined();
    // Alpha still has b and d; Bravo's only student was graded on the sheet
    expect(remindGraders(db, { id: w.admin.id, role: "admin" }, w.t1.id, now)).toMatchObject({ queued: 1, nothingLeft: 2 });
  });

  it("the review queue only ever holds app grades", () => {
    expect(reviewCount(db, w.course.id)).toBe(1);
  });
});
