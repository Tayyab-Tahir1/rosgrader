import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db/db";
import { type Course, gradingMarks, pendingAllocations, pendingGraders, type Student, type Task, type User } from "@/lib/db/schema";
import { memoryDb } from "@/test/helpers";
import { gradedBy, pairDistances, priorGradings, unjoinedHistory } from "./rotation";
import { makeAllocation, makeCourse, makeGrade, makeStudents, makeTask, makeUser, TEST_EPOCH } from "./testing/synthetic";

describe("priorGradings with workbook history (pending graders)", () => {
  let db: Db;
  let course: Course;
  let t1: Task;
  let t2: Task;
  let t3: Task;
  let roster: Student[];
  let laura: User;

  const pending = (excelName: string, claimedBy: number | null = null) =>
    db
      .insert(pendingGraders)
      .values({ courseId: course.id, excelName, nameKey: excelName.toLowerCase(), createdAt: TEST_EPOCH, claimedBy, claimedAt: claimedBy ? TEST_EPOCH : null })
      .returning()
      .get();
  const history = (taskId: number, studentId: number, pendingGraderId: number, done: boolean | null, comments: string | null = null) => {
    db.insert(pendingAllocations).values({ taskId, studentId, pendingGraderId }).run();
    if (done !== null) db.insert(gradingMarks).values({ taskId, studentId, done, comments, source: "excel", updatedAt: TEST_EPOCH }).run();
  };

  beforeEach(() => {
    db = memoryDb();
    laura = makeUser(db, "grader", "Laura Testova", "laura@example.test");
    course = makeCourse(db, 501);
    t1 = makeTask(db, course.id, "Task 1", 1, null);
    t2 = makeTask(db, course.id, "Task 2", 2, null);
    t3 = makeTask(db, course.id, "Task 3", 3, null);
    roster = makeStudents(db, course.id, 3, 900100);
  });

  it("counts a done workbook row of a grader without an account, labelled with the Excel name", () => {
    const dimitris = pending("Dimitris");
    history(t1.id, roster[0].id, dimitris.id, true, "nice launch file");
    makeGrade(db, t2.id, roster[0].id, laura.id, 8);

    const list = priorGradings(db, t3.id).get(roster[0].id)!;
    expect(list.map((p) => [p.taskTitle, p.by, p.graderName, p.imported ?? null])).toEqual([
      ["Task 1", "pending", "Dimitris", "excel"],
      ["Task 2", "user", "Laura Testova", null],
    ]);
    expect(list[0]).toMatchObject({ by: "pending", pendingGraderId: dimitris.id, points: null, commentFirstLine: "nice launch file" });
  });

  it("does not count rows that are not marked done, or later tasks", () => {
    const dimitris = pending("Dimitris");
    history(t1.id, roster[1].id, dimitris.id, null);
    history(t3.id, roster[2].id, dimitris.id, true);
    expect(priorGradings(db, t3.id).get(roster[1].id)).toBeUndefined();
    expect(priorGradings(db, t2.id).get(roster[2].id)).toBeUndefined();
  });

  it("a pending entry never matches a user, not even one whose id equals the pending grader's id", () => {
    const dimitris = pending("Dimitris");
    expect(dimitris.id).toBe(laura.id); // both are the first row of their table
    history(t1.id, roster[0].id, dimitris.id, true);
    const [entry] = priorGradings(db, t2.id).get(roster[0].id)!;
    expect(entry.by).toBe("pending");
    expect(gradedBy(entry, laura.id)).toBe(false);
    expect(gradedBy(entry, dimitris.id)).toBe(false);
    expect(pairDistances(priorGradings(db, t2.id)).get(roster[0].id)).toEqual(new Map());
  });

  it("rows left behind after a claim (clashes) count for the user who claimed the name", () => {
    const dimitris = pending("Dimitris", laura.id);
    history(t1.id, roster[0].id, dimitris.id, true);
    const [entry] = priorGradings(db, t2.id).get(roster[0].id)!;
    expect(entry).toMatchObject({ by: "user", graderId: laura.id, graderName: "Laura Testova", imported: "excel" });
    expect(gradedBy(entry, laura.id)).toBe(true);
    expect(pairDistances(priorGradings(db, t2.id)).get(roster[0].id)).toEqual(new Map([[laura.id, 1]]));
  });

  it("does not list the same user twice for one task when the app already has their grade", () => {
    const dimitris = pending("Dimitris", laura.id);
    history(t1.id, roster[0].id, dimitris.id, true);
    makeGrade(db, t1.id, roster[0].id, laura.id, 9);
    expect(priorGradings(db, t2.id).get(roster[0].id)!.map((p) => p.by)).toEqual(["user"]);
  });

  it("counts each task and student once: an in-app grade wins over an unclaimed workbook row", () => {
    const dimitris = pending("Dimitris");
    history(t1.id, roster[0].id, dimitris.id, true);
    makeGrade(db, t1.id, roster[0].id, laura.id, 7);
    expect(priorGradings(db, t2.id).get(roster[0].id)!.map((p) => [p.by, p.graderName])).toEqual([["user", "Laura Testova"]]);
  });

  it("a clash row left after a claim does not count again next to the live holder", () => {
    const claimer = makeUser(db, "grader", "Dimitris Claimer", "dc@example.test");
    const dimitris = pending("Dimitris", claimer.id);
    history(t1.id, roster[0].id, dimitris.id, true);
    makeAllocation(db, t1.id, roster[0].id, laura.id); // the live holder of that cell
    const list = priorGradings(db, t2.id).get(roster[0].id)!;
    expect(list.map((p) => (p.by === "user" ? p.graderId : null))).toEqual([laura.id]);
  });

  it("names the graders not yet joined whose workbook history these students have (allocation board notice)", () => {
    const dimitris = pending("Dimitris");
    const juhan = pending("Juhan");
    const claimed = pending("Mari", laura.id);
    history(t1.id, roster[0].id, dimitris.id, null);
    history(t2.id, roster[1].id, juhan.id, true);
    history(t2.id, roster[2].id, claimed.id, true);
    expect(unjoinedHistory(db, course.id, roster.map((s) => s.id))).toEqual({ students: 2, names: ["Dimitris", "Juhan"] });
    expect(unjoinedHistory(db, course.id, [roster[2].id])).toEqual({ students: 0, names: [] });
    expect(unjoinedHistory(db, course.id, [])).toEqual({ students: 0, names: [] });
  });

  it("unjoinedHistory looks only at the given course", () => {
    const other = makeCourse(db, 502);
    const elsewhere = db.insert(pendingGraders).values({ courseId: other.id, excelName: "Elsewhere", nameKey: "elsewhere", createdAt: TEST_EPOCH }).returning().get();
    db.insert(pendingAllocations).values({ taskId: t1.id, studentId: roster[0].id, pendingGraderId: elsewhere.id }).run();
    expect(unjoinedHistory(db, course.id, roster.map((s) => s.id))).toEqual({ students: 0, names: [] });
    expect(unjoinedHistory(db, other.id, roster.map((s) => s.id))).toEqual({ students: 1, names: ["Elsewhere"] });
  });
});

