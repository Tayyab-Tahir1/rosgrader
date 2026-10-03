import { beforeEach, describe, expect, it } from "vitest";
import type { Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { type Course, externalGrades, gradingMarks, pendingAllocations, pendingGraders, type Student, type Task, type User } from "@/lib/db/schema";
import { memoryDb } from "@/test/helpers";
import { makeAllocation, makeCourse, makeStudents, makeTask, makeUser, TEST_EPOCH } from "./testing/synthetic";
import { describeEvent, studentTimeline } from "./timeline";

describe("studentTimeline with imported history", () => {
  let db: Db;
  let admin: Actor;
  let laura: User;
  let course: Course;
  let t1: Task;
  let t2: Task;
  let st: Student;

  beforeEach(() => {
    db = memoryDb();
    admin = { id: makeUser(db, "admin", "Admin Boss", "boss@example.test").id, role: "admin" };
    laura = makeUser(db, "grader", "Laura Testova", "laura@example.test");
    course = makeCourse(db, 601);
    t1 = makeTask(db, course.id, "Task 1", 1, null);
    t2 = makeTask(db, course.id, "Task 2", 2, null);
    [st] = makeStudents(db, course.id, 1, 900200);
  });

  const eventsOf = (taskId: number) => studentTimeline(db, admin, st.id).tasks.find((t) => t.taskId === taskId)!.events;

  it("shows a pending grader's done mark with their Excel name and the workbook comment", () => {
    const pg = db.insert(pendingGraders).values({ courseId: course.id, excelName: "Dimitris", nameKey: "dimitris", createdAt: TEST_EPOCH }).returning().get();
    db.insert(pendingAllocations).values({ taskId: t1.id, studentId: st.id, pendingGraderId: pg.id }).run();
    db.insert(gradingMarks).values({ taskId: t1.id, studentId: st.id, done: true, comments: "launch file missing", hwSubmitted: true, source: "excel", updatedAt: TEST_EPOCH }).run();

    const task = studentTimeline(db, admin, st.id).tasks.find((t) => t.taskId === t1.id)!;
    const mark = task.events.find((e) => e.kind === "mark")!;
    expect(mark).toMatchObject({ done: true, by: "Dimitris", comments: "launch file missing", imported: true });
    expect(describeEvent(mark)).toBe("Marked done by Dimitris (imported workbook) — “launch file missing”");
    expect(task.currentGrader).toBe("Dimitris (no account yet)");
  });

  it("names the allocated grader for an imported mark, and shows a comment even without done", () => {
    makeAllocation(db, t2.id, st.id, laura.id);
    db.insert(gradingMarks).values({ taskId: t2.id, studentId: st.id, done: false, comments: "asked for resubmission", source: "excel", updatedAt: TEST_EPOCH }).run();
    const mark = eventsOf(t2.id).find((e) => e.kind === "mark")!;
    expect(describeEvent(mark)).toBe("Comment by Laura Testova (imported workbook) — “asked for resubmission”");
  });

  it("shows Moodle grades imported as history as “Imported (Moodle)”", () => {
    db.insert(externalGrades).values({ taskId: t1.id, studentId: st.id, source: "moodle", grade: 7.5, graderLabel: "Teacher Person", gradedAt: TEST_EPOCH, importedAt: TEST_EPOCH }).run();
    const e = eventsOf(t1.id).find((x) => x.kind === "imported_grade")!;
    expect(e).toMatchObject({ source: "moodle", grade: 7.5, grader: "Teacher Person" });
    expect(describeEvent(e)).toBe("Imported (Moodle): 7.5 by Teacher Person");
  });
});
