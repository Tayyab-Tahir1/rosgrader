import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { makeCourse, makeStudents, makeTask, makeUser, TEST_EPOCH } from "@/lib/allocation/testing/synthetic";
import { AccessDeniedError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { sheetGradings, users } from "@/lib/db/schema";
import { memoryDb, testEnv } from "@/test/helpers";
import { gradeStats, pastGradingSummary } from "./past-summary";
import { UNKNOWN_GRADER } from "./visible";

const DAY = 86_400_000;

describe("gradeStats", () => {
  it("count, graded, mean, median, min, max and ten 10-point bins (100 in the last)", () => {
    expect(gradeStats([5, 15, 15, 99.9, 100, null])).toEqual({ count: 6, graded: 5, mean: 46.98, median: 15, min: 5, max: 100, bins: [1, 2, 0, 0, 0, 0, 0, 0, 0, 2] });
    expect(gradeStats([10, 20])).toMatchObject({ median: 15 });
    expect(gradeStats([null])).toEqual({ count: 1, graded: 0, mean: null, median: null, min: null, max: null, bins: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] });
    // out-of-range grades are clamped into the end bins
    expect(gradeStats([-3, 120]).bins).toEqual([1, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
  });
});

describe("pastGradingSummary (S27): who sees what, per-task stats, the paginated table", () => {
  let db: Db;
  let w: ReturnType<typeof world>;

  function world() {
    const admin = makeUser(db, "admin", "Admin Boss", "boss@example.test");
    const alpha = makeUser(db, "grader", "Grader Alpha", "alpha@example.test");
    const bravo = makeUser(db, "grader", "Grader Bravo", "bravo@example.test");
    const course = makeCourse(db, 903);
    const other = makeCourse(db, 904, "Other course");
    const t1 = makeTask(db, course.id, "Task 1", 1, null);
    const t2 = makeTask(db, course.id, "Task 2", 2, null);
    const tx = makeTask(db, other.id, "Task X", 1, null);
    const s = makeStudents(db, course.id, 5, 9300);
    let n = 0;
    const row = (taskId: number, studentId: number, grade: number | null, day: number, who: { user?: number; label?: string }, comment = "teachers only") =>
      db
        .insert(sheetGradings)
        .values({
          taskId,
          studentId,
          graderUserId: who.user ?? null,
          graderLabel: who.label ?? "x",
          gradedAt: new Date(TEST_EPOCH.getTime() + day * DAY),
          grade,
          answers: { Q1: "Yes" },
          commentTeachers: comment,
          source: n % 2 ? "sheet" : "upload",
          sourceRef: "r",
          rowKey: `k${++n}`,
          importedAt: TEST_EPOCH,
          updatedAt: TEST_EPOCH,
        })
        .run();
    row(t1.id, s[0].id, 40, 1, { user: alpha.id }); // earlier grading of s0
    row(t1.id, s[0].id, 80, 2, { user: alpha.id });
    row(t1.id, s[1].id, 60, 3, { user: alpha.id });
    row(t2.id, s[2].id, 95, 4, { user: alpha.id });
    row(t1.id, s[3].id, 70, 5, { user: bravo.id });
    row(t2.id, s[4].id, null, 6, { label: "peer.alias@example.test" });
    row(tx.id, s[0].id, 10, 7, { user: alpha.id }); // another course
    return { admin, alpha, bravo, course, t1, t2, s };
  }

  beforeEach(() => {
    testEnv();
    db = memoryDb();
    w = world();
  });

  const mine = (opts = {}) => pastGradingSummary(db, { id: w.alpha.id, role: "grader" }, { scope: "mine", courseId: w.course.id, ...opts });
  const all = (opts = {}) => pastGradingSummary(db, { id: w.admin.id, role: "admin" }, { scope: "all", courseId: w.course.id, ...opts });

  it("mine: only my gradings of this course; KPIs; per-task stats over the latest grading per student", () => {
    const m = mine();
    expect(m.totals).toEqual({ gradings: 4, tasks: 2, mean: 78.33, latest: new Date(TEST_EPOCH.getTime() + 4 * DAY) });
    expect(m.tasks.map((t) => [t.taskTitle, t.count, t.mean, t.min, t.max])).toEqual([
      ["Task 1", 2, 70, 60, 80],
      ["Task 2", 1, 95, 95, 95],
    ]);
    expect(m.byGrader).toBeNull();
    expect(m.unmatched).toBeNull();
    expect(m.rows.total).toBe(4);
    expect(m.rows.items.every((r) => r.graderName === "Grader Alpha")).toBe(true);
    // the table carries no answers or comments (the student's review page has them, with its own rules)
    expect(Object.keys(m.rows.items[0]).sort()).toEqual(["grade", "gradedAt", "graderName", "id", "latest", "source", "studentCode", "studentId", "studentName", "taskId", "taskTitle"]);
  });

  it("all: admins only — every grader, gradings per grader, and the rows kept under a sheet email", () => {
    expect(() => pastGradingSummary(db, { id: w.alpha.id, role: "grader" }, { scope: "all", courseId: w.course.id })).toThrow(AccessDeniedError);
    const a = all();
    expect(a.totals.gradings).toBe(6);
    expect(a.byGrader).toEqual([
      { name: "Grader Alpha", count: 4 },
      { name: "Grader Bravo", count: 1 },
      { name: "peer.alias@example.test", count: 1 },
    ]);
    expect(a.unmatched).toBe(1);
    expect(a.tasks.find((t) => t.taskTitle === "Task 2")).toMatchObject({ count: 2, graded: 1, mean: 95 });
  });

  it("the table: newest first by default; task filter, search, sort and pages", () => {
    expect(mine().rows.items.map((r) => r.grade)).toEqual([95, 60, 80, 40]);
    expect(mine({ taskId: w.t2.id }).rows.items.map((r) => r.grade)).toEqual([95]);
    expect(mine({ search: "student 02" }).rows.items.map((r) => r.grade)).toEqual([60]);
    expect(mine({ search: String(w.s[0].code) }).rows.total).toBe(2);
    expect(mine({ sort: "grade", dir: "asc" }).rows.items.map((r) => r.grade)).toEqual([40, 60, 80, 95]);
    const p2 = mine({ pageSize: 3, page: 2 });
    expect(p2.rows).toMatchObject({ total: 4, page: 2, pageSize: 3 });
    expect(p2.rows.items.map((r) => r.grade)).toEqual([40]);
    // out-of-range page and size are clamped
    expect(mine({ page: 99, pageSize: 1000 }).rows).toMatchObject({ page: 1, pageSize: 100 });
    expect(mine().rows.items.find((r) => r.grade === 40)).toMatchObject({ latest: false });
  });

  it("unknown sort or a non-number page falls back to the defaults", () => {
    expect(mine({ sort: "bogus" as never }).rows.items.map((r) => r.grade)).toEqual([95, 60, 80, 40]);
    expect(mine({ page: Number.NaN, pageSize: Number.NaN }).rows).toMatchObject({ page: 1, pageSize: 25, total: 4 });
  });

  it("an inactive grader gets nothing", () => {
    const ghost = makeUser(db, "grader", "Ghost", "ghost@example.test");
    db.update(users).set({ active: false }).where(eq(users.id, ghost.id)).run();
    expect(pastGradingSummary(db, { id: ghost.id, role: "grader" }, { scope: "mine", courseId: w.course.id }).rows.total).toBe(0);
  });

  it("a grader never sees a peer's sheet email (only admins do)", () => {
    expect(JSON.stringify(mine())).not.toContain("peer.alias");
    expect(UNKNOWN_GRADER).toBeTruthy();
  });
});
