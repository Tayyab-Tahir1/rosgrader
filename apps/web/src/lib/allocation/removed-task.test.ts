import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { allocations, courses, tasks } from "@/lib/db/schema";
import { applyImport, planImport } from "@/lib/excel/plan";
import type { GradingWorkbook } from "@/lib/excel/types";
import { memoryDb, testEnv } from "@/test/helpers";
import { assertTaskAssignable } from "./access";
import { applyDistribution, reassignStudent } from "./board";
import { dropStudent } from "./drops";
import { makeAllocation, makeCourse, makeStudents, makeTask, makeUser, TEST_EPOCH } from "./testing/synthetic";

/** S27d: a task removed from Moodle (or in an archived course) takes no allocation changes, whatever path asks. */
describe("allocation changes on a removed task or an archived course", () => {
  let db: Db;
  let w: ReturnType<typeof world>;

  function world() {
    const admin = makeUser(db, "admin", "Admin Boss", "boss@example.test");
    const alpha = makeUser(db, "grader", "Grader Alpha", "alpha@example.test");
    const course = makeCourse(db, 906);
    const task = makeTask(db, course.id, "Task 1", 1, null);
    const [s, t] = makeStudents(db, course.id, 2, 9600);
    return { admin, alpha, course, task, s, t };
  }
  const as = (u: { id: number; role: "admin" | "grader" }): Actor => ({ id: u.id, role: u.role });
  const remove = () => db.update(tasks).set({ removedAt: TEST_EPOCH }).where(eq(tasks.id, w.task.id)).run();
  const archive = () => db.update(courses).set({ status: "archived" }).where(eq(courses.id, w.course.id)).run();
  const code = (fn: () => unknown) => {
    try {
      fn();
    } catch (e) {
      return e instanceof DomainError ? e.code : String(e);
    }
    return null;
  };
  const held = () => db.select().from(allocations).where(eq(allocations.taskId, w.task.id)).all().map((a) => [a.studentId, a.graderId]);

  beforeEach(() => {
    testEnv();
    db = memoryDb();
    w = world();
  });

  it("the guard: a live task passes; a removed task or an archived course is refused", () => {
    expect(code(() => assertTaskAssignable(db, w.task.id))).toBeNull();
    remove();
    expect(code(() => assertTaskAssignable(db, w.task.id))).toBe("task_removed");
    archive();
    expect(code(() => assertTaskAssignable(db, w.task.id))).toBe("course_archived");
    expect(code(() => assertTaskAssignable(db, 999_999))).toBe("task_not_found");
  });

  it("reassign refuses a removed task and changes nothing", () => {
    makeAllocation(db, w.task.id, w.s.id, w.admin.id);
    remove();
    expect(code(() => reassignStudent(db, as(w.admin), w.task.id, w.s.id, w.alpha.id))).toBe("task_removed");
    expect(code(() => reassignStudent(db, as(w.admin), w.task.id, w.t.id, w.alpha.id))).toBe("task_removed");
    expect(held()).toEqual([[w.s.id, w.admin.id]]);
  });

  it("distribute refuses a removed task before looking at the preview", () => {
    remove();
    for (const kind of ["distribute", "distribute_new", "rebalance"] as const) {
      expect(code(() => applyDistribution(db, as(w.admin), w.task.id, kind, "any"))).toBe("task_removed");
    }
    expect(held()).toEqual([]);
  });

  it("drop refuses a removed task (grader and admin)", () => {
    makeAllocation(db, w.task.id, w.s.id, w.alpha.id);
    makeAllocation(db, w.task.id, w.t.id, w.admin.id);
    remove();
    expect(code(() => dropStudent(db, as(w.alpha), w.task.id, w.s.id, null))).toBe("task_removed");
    expect(code(() => dropStudent(db, as(w.admin), w.task.id, w.t.id, null))).toBe("task_removed");
    expect(held()).toHaveLength(2);
  });

  it("an archived course is still refused on every path", () => {
    makeAllocation(db, w.task.id, w.s.id, w.alpha.id);
    archive();
    expect(code(() => reassignStudent(db, as(w.admin), w.task.id, w.s.id, w.admin.id))).toBe("course_archived");
    expect(code(() => applyDistribution(db, as(w.admin), w.task.id, "distribute", "any"))).toBe("course_archived");
    expect(code(() => dropStudent(db, as(w.alpha), w.task.id, w.s.id, null))).toBe("course_archived");
  });

  it("a workbook import writes no grader assignments on a removed task, and says so", () => {
    remove();
    const wb: GradingWorkbook = {
      tasks: [
        {
          slug: w.task.slug,
          sheetName: "Task1",
          rows: [{ firstName: w.s.firstName ?? "", lastName: w.s.lastName ?? "", packageNumber: "", submitted: true, grader: "Grader Alpha", done: null, comments: "" }],
        },
      ],
      overview: [],
      warnings: [],
    };
    const plan = planImport(db, as(w.admin), w.course.id, wb);
    expect(plan.allocationChanges).toEqual([]);
    expect(plan.warnings).toContain("Task1: the task was removed from Moodle, so its grader assignments were not imported.");
    applyImport(db, as(w.admin), w.course.id, wb);
    expect(held()).toEqual([]);
  });
});
