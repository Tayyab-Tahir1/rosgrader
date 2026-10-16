import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { makeAllocation, makeCourse, makeGrade, makeStudents, makeTask, makeUser, TEST_EPOCH } from "@/lib/allocation/testing/synthetic";
import { AccessDeniedError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { appSettings, externalGrades, grades, gradingMarks, rubricVersions, sheetGradings, users } from "@/lib/db/schema";
import { assignFixtureRubric } from "@/lib/grades/testing/rubric";
import { markApproved } from "@/lib/review/testing";
import { rubricSchema } from "@/lib/rubrics/model";
import { scoreRubric } from "@/lib/rubrics/scoring";
import { memoryDb, testEnv } from "@/test/helpers";
import { gradeStats, pastGradingSummary } from "./past-summary";
import { UNKNOWN_GRADER } from "./visible";
import { WORKBOOK_GRADER } from "./workbook-grader";

const DAY = 86_400_000;

describe("gradeStats", () => {
  it("count, graded, mean, quartiles, min, max and ten 10-point bins (100 in the last)", () => {
    expect(gradeStats([5, 15, 15, 99.9, 100, null])).toEqual({
      count: 6,
      graded: 5,
      mean: 46.98,
      median: 15,
      q1: 15,
      q3: 99.9,
      min: 5,
      max: 100,
      scaleMax: 100,
      bins: [1, 2, 0, 0, 0, 0, 0, 0, 0, 2],
    });
    expect(gradeStats([10, 20])).toMatchObject({ median: 15, q1: 12.5, q3: 17.5 });
    expect(gradeStats([null])).toEqual({ count: 1, graded: 0, mean: null, median: null, q1: null, q3: null, min: null, max: null, scaleMax: 100, bins: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] });
    // out-of-range grades are clamped into the end bins
    expect(gradeStats([-3, 120]).bins).toEqual([1, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
  });

  it("bins over the task's own scale: ten 1-point bins for a 10-point task", () => {
    expect(gradeStats([0, 3, 3.5, 9.99, 10], 10)).toMatchObject({ scaleMax: 10, bins: [1, 0, 0, 2, 0, 0, 0, 0, 0, 2] });
    // a nonsense scale falls back to 100
    expect(gradeStats([50], 0)).toMatchObject({ scaleMax: 100, bins: [0, 0, 0, 0, 0, 1, 0, 0, 0, 0] });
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
    expect(m.totals).toMatchObject({ gradings: 4, tasks: 2, mean: 78.33, latest: new Date(TEST_EPOCH.getTime() + 4 * DAY), mixedScales: false, tests: 0 });
    expect(m.tasks.map((t) => [t.taskTitle, t.count, t.mean, t.min, t.max])).toEqual([
      ["Task 1", 2, 70, 60, 80],
      ["Task 2", 1, 95, 95, 95],
    ]);
    expect(m.byGrader).toBeNull();
    expect(m.unmatched).toBeNull();
    expect(m.rows.total).toBe(4);
    expect(m.rows.items.every((r) => r.graderName === "Grader Alpha")).toBe(true);
    // the table carries no answers or comments (the student's review page has them, with its own rules)
    expect(Object.keys(m.rows.items[0]).sort()).toEqual(["grade", "gradedAt", "graderName", "isTest", "key", "latest", "source", "status", "studentCode", "studentId", "studentName", "taskId", "taskTitle"]);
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

describe("pastGradingSummary (S46): app grades, workbook Done marks and imported rows together", () => {
  let db: Db;
  let w: ReturnType<typeof world>;
  const at = (day: number) => new Date(TEST_EPOCH.getTime() + day * DAY);

  function world() {
    const admin = makeUser(db, "admin", "Admin Boss", "boss@example.test");
    const alpha = makeUser(db, "grader", "Grader Alpha", "alpha@example.test");
    const bravo = makeUser(db, "grader", "Grader Bravo", "bravo@example.test");
    const course = makeCourse(db, 905);
    const t1 = makeTask(db, course.id, "Task 1", 1, null);
    const t32 = makeTask(db, course.id, "Task 3.2", 2, null);
    const t41 = makeTask(db, course.id, "Task 4.1", 3, null);
    const s = makeStudents(db, course.id, 6, 9500);
    let n = 0;
    const sheetRow = (taskId: number, studentId: number, grade: number, day: number, user: number) =>
      db
        .insert(sheetGradings)
        .values({ taskId, studentId, graderUserId: user, graderLabel: "x", gradedAt: at(day), grade, answers: {}, source: "sheet", sourceRef: "r", rowKey: `s46-${++n}`, importedAt: TEST_EPOCH, updatedAt: TEST_EPOCH })
        .run();
    // Task 1: Alpha's sheet grading of s0 was graded again in the app by Bravo; s1 only on the sheet
    sheetRow(t1.id, s[0].id, 80, 1, alpha.id);
    sheetRow(t1.id, s[1].id, 60, 2, alpha.id);
    makeGrade(db, t1.id, s[0].id, bravo.id, 9, { at: at(10) });
    // Task 4.1, in the app: one grade per review state
    const waiting = makeGrade(db, t41.id, s[0].id, alpha.id, 6, { at: at(20) });
    const returned = makeGrade(db, t41.id, s[1].id, alpha.id, 7, { at: at(21) });
    const approved = makeGrade(db, t41.id, s[2].id, alpha.id, 8, { at: at(22) });
    const published = makeGrade(db, t41.id, s[3].id, alpha.id, 9.5, { at: at(23) });
    const changed = makeGrade(db, t41.id, s[4].id, alpha.id, 5, { at: at(24) });
    const test = makeGrade(db, t41.id, s[5].id, alpha.id, 4, { at: at(25) });
    makeGrade(db, t32.id, s[3].id, alpha.id, 70, { at: at(26) });
    db.update(grades).set({ reviewStatus: "returned" }).where(eq(grades.id, returned.id)).run();
    markApproved(db, approved.id);
    markApproved(db, published.id);
    db.update(grades).set({ publishedAt: at(30) }).where(eq(grades.id, published.id)).run();
    markApproved(db, changed.id);
    db.update(grades).set({ points: 5.5 }).where(eq(grades.id, changed.id)).run();
    db.update(grades).set({ isTest: true }).where(eq(grades.id, test.id)).run();
    // Task 3.2 in the grading workbook: Done marks held by Alpha (s0), Bravo (s1), nobody (s2); s3 has an app grade
    for (const [student, holder] of [
      [s[0], alpha],
      [s[1], bravo],
      [s[3], alpha],
    ] as const)
      makeAllocation(db, t32.id, student.id, holder.id);
    for (const student of [s[0], s[1], s[2], s[3]]) db.insert(gradingMarks).values({ taskId: t32.id, studentId: student.id, done: true, source: "excel", updatedAt: at(5) }).run();
    db.insert(gradingMarks).values({ taskId: t32.id, studentId: s[4].id, done: false, source: "excel", updatedAt: at(5) }).run();
    db.insert(externalGrades).values({ taskId: t32.id, studentId: s[0].id, source: "moodle", grade: 77, importedAt: TEST_EPOCH }).run();
    return { admin, alpha, bravo, course, t1, t32, t41, s, ids: { waiting, returned, approved, published, changed, test } };
  }

  beforeEach(() => {
    testEnv();
    db = memoryDb();
    w = world();
  });

  const mine = (opts = {}) => pastGradingSummary(db, { id: w.alpha.id, role: "grader" }, { scope: "mine", courseId: w.course.id, pageSize: 100, ...opts });
  const all = (opts = {}) => pastGradingSummary(db, { id: w.admin.id, role: "admin" }, { scope: "all", courseId: w.course.id, pageSize: 100, ...opts });
  const byKey = (s: ReturnType<typeof mine>) => new Map(s.rows.items.map((r) => [r.key, r]));

  it("lists my app grades with their review status, the score as the student gets it", () => {
    const rows = byKey(mine());
    expect(rows.get(`app:${w.ids.waiting.id}`)).toMatchObject({ source: "app", status: "awaiting_review", grade: 6, latest: true, isTest: false, taskTitle: "Task 4.1", graderName: "Grader Alpha" });
    expect(rows.get(`app:${w.ids.returned.id}`)?.status).toBe("returned");
    expect(rows.get(`app:${w.ids.approved.id}`)?.status).toBe("approved");
    expect(rows.get(`app:${w.ids.published.id}`)?.status).toBe("published");
    expect(rows.get(`app:${w.ids.changed.id}`)).toMatchObject({ status: "changed", grade: 5.5 });
    expect(rows.get(`app:${w.ids.waiting.id}`)?.gradedAt).toEqual(at(20));
    // Bravo's app grade is not mine
    expect([...rows.values()].filter((r) => r.source === "app").every((r) => r.graderName === "Grader Alpha")).toBe(true);
  });

  it("test grades: left out once live, listed and marked while in safe mode", () => {
    expect(byKey(mine()).has(`app:${w.ids.test.id}`)).toBe(false);
    db.update(appSettings).set({ value: "safe" }).where(eq(appSettings.key, "safety.mode")).run();
    const s = mine();
    expect(byKey(s).get(`app:${w.ids.test.id}`)).toMatchObject({ isTest: true, grade: 4 });
    expect(s.totals.tests).toBe(1);
  });

  it("one grading per student and task feeds the numbers: an app grade makes a sheet row earlier", () => {
    const rows = mine().rows.items.filter((r) => r.taskTitle === "Task 1");
    expect(rows.map((r) => [r.grade, r.latest, r.source])).toEqual([
      [60, true, "sheet"],
      [80, false, "sheet"],
    ]);
    const t1 = mine().tasks.find((t) => t.taskTitle === "Task 1")!;
    expect(t1).toMatchObject({ count: 1, mean: 60, byStatus: { imported: 1 } });
    // the admin sees Bravo's app grade as the latest for s0
    const a = all({ taskId: w.t1.id, sort: "student" }).rows.items;
    expect(a.filter((r) => r.latest).map((r) => [r.studentId, r.source, r.grade])).toEqual([
      [w.s[0].id, "app", 9],
      [w.s[1].id, "sheet", 60],
    ]);
  });

  it("workbook Done marks: attributed by the holder's id; dropped where an app grade covers the student", () => {
    const mineWb = mine({ source: "workbook" }).rows.items;
    expect(mineWb.map((r) => [r.key, r.grade, r.graderName, r.status])).toEqual([[`excel:${w.t32.id}:${w.s[0].id}`, 77, "Grader Alpha", null]]);
    const allWb = all({ source: "workbook", sort: "student" }).rows.items;
    expect(allWb.map((r) => [r.studentId, r.graderName, r.grade])).toEqual([
      [w.s[0].id, "Grader Alpha", 77],
      [w.s[1].id, "Grader Bravo", null],
      [w.s[2].id, WORKBOOK_GRADER, null],
    ]);
    // s3's app grade wins; the not-Done mark is no grading at all
    expect(all({ taskId: w.t32.id }).rows.items.map((r) => r.studentId).sort()).toEqual([w.s[0].id, w.s[1].id, w.s[2].id, w.s[3].id].sort());
  });

  it("a Done mark is dropped where any sheet row covers the student, whoever graded it", () => {
    db.insert(sheetGradings)
      .values({ taskId: w.t32.id, studentId: w.s[0].id, graderUserId: w.bravo.id, graderLabel: "x", gradedAt: at(3), grade: 50, answers: {}, source: "upload", sourceRef: "r", rowKey: "wb-cover", importedAt: TEST_EPOCH, updatedAt: TEST_EPOCH })
      .run();
    expect(mine({ source: "workbook" }).rows.total).toBe(0);
  });

  it("filters by status and source; KPIs count review states over the latest gradings", () => {
    expect(mine({ status: "returned" }).rows.items.map((r) => r.key)).toEqual([`app:${w.ids.returned.id}`]);
    expect(mine({ source: "sheet" }).rows.total).toBe(2);
    expect(mine({ source: "app", sort: "grade", dir: "desc" }).rows.items.map((r) => r.grade)).toEqual([70, 9.5, 8, 7, 6, 5.5]);
    expect(mine().totals.byStatus).toEqual({ awaiting_review: 2, returned: 1, changed: 1, approved: 1, published: 1, imported: 2 });
    expect(mine().tasks.find((t) => t.taskTitle === "Task 4.1")!.byStatus).toMatchObject({ awaiting_review: 1, returned: 1, changed: 1, approved: 1, published: 1, imported: 0 });
  });

  it("each task on its own scale: the sheet's best score, the highest grade, or 100 for imported grades", () => {
    const tasks = new Map(mine().tasks.map((t) => [t.taskTitle, t]));
    // no sheet assigned: the highest grade, rounded up
    expect(tasks.get("Task 4.1")).toMatchObject({ scaleMax: 10, grades: [5.5, 6, 7, 8, 9.5] });
    expect(tasks.get("Task 4.1")!.bins).toEqual([0, 0, 0, 0, 0, 1, 1, 1, 1, 1]);
    expect(tasks.get("Task 1")!.scaleMax).toBe(100);
    expect(tasks.get("Task 3.2")!.scaleMax).toBe(100);
    expect(mine().totals.mixedScales).toBe(true);
    // the mean in % of each task's scale: (60 + 77 + 70 + 60 + 70 + 80 + 95 + 55) / 8
    expect(mine().totals.meanPct).toBe(70.88);

    const versionId = assignFixtureRubric(db, w.admin, w.t41.id, "task-2");
    const content = db.select({ content: rubricVersions.content }).from(rubricVersions).where(eq(rubricVersions.id, versionId)).get()!.content;
    const best = scoreRubric(rubricSchema.parse(content), {}).max;
    expect(best).toBeGreaterThan(10);
    expect(mine().tasks.find((t) => t.taskTitle === "Task 4.1")!.scaleMax).toBe(Math.ceil(best));
  });

  it("an earlier imported row under an app grade does not stretch the task's axis to 100", () => {
    const versionId = assignFixtureRubric(db, w.admin, w.t41.id, "task-2");
    const content = db.select({ content: rubricVersions.content }).from(rubricVersions).where(eq(rubricVersions.id, versionId)).get()!.content;
    const best = scoreRubric(rubricSchema.parse(content), {}).max;
    expect(best).toBeLessThan(100);
    const graded = mine({ source: "app", taskId: w.t41.id }).rows.items[0];
    db.insert(sheetGradings)
      .values({ taskId: w.t41.id, studentId: graded.studentId, graderUserId: w.alpha.id, graderLabel: "x", gradedAt: at(1), grade: 9, answers: {}, source: "upload", sourceRef: "r", rowKey: "early-41", importedAt: TEST_EPOCH, updatedAt: TEST_EPOCH })
      .run();
    expect(mine().tasks.find((t) => t.taskTitle === "Task 4.1")!.scaleMax).toBe(Math.ceil(best));
  });

  it("weekly activity counts every listed grading, earlier ones included", () => {
    const s = mine();
    expect(s.weeks.weeks.reduce((n, wk) => n + wk.count, 0)).toBe(s.totals.gradings);
    expect(s.weeks.truncated).toBe(false);
  });

  it("admins: the grader breakdown counts app, sheet and workbook rows alike", () => {
    expect(all().byGrader).toEqual([
      { name: "Grader Alpha", count: 9 },
      { name: "Grader Bravo", count: 2 },
      { name: WORKBOOK_GRADER, count: 1 },
    ]);
  });
});
