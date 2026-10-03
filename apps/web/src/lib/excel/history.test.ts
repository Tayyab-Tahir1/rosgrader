import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import type { Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { allocations, auditLog, gradingMarks, pendingAllocations, pendingGraders, students, tasks } from "@/lib/db/schema";
import { addOrUpdateCourseFromMoodle } from "@/lib/moodle/courses";
import { createFakeMoodle, GOOD_TOKEN, loadCourseFixture } from "@/lib/moodle/testing/fake-moodle";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { availablePendingGraders } from "@/lib/auth/invites";
import { priorGradings } from "@/lib/allocation/rotation";
import { importGradingWorkbook } from "./import";
import { applyImport, planImport } from "./plan";
import { summarise } from "./summary";
import { buildOriginalWorkbook } from "./testing/build-workbook";

describe("workbook history: graders without an account, HW submitted, Overview", () => {
  let db: Db;
  let admin: Actor;
  let courseId: number;
  let laura: number;

  const workbook = () => buildOriginalWorkbook().then(importGradingWorkbook);
  const sid = (moodleId: number) => db.select().from(students).where(eq(students.moodleUserId, moodleId)).get()!.id;
  const taskId = (slug: string) => db.select().from(tasks).where(and(eq(tasks.courseId, courseId), eq(tasks.slug, slug))).get()!.id;
  const mark = (slug: string, moodleId: number) =>
    db.select().from(gradingMarks).where(and(eq(gradingMarks.taskId, taskId(slug)), eq(gradingMarks.studentId, sid(moodleId)))).get();

  beforeEach(async () => {
    testEnv();
    db = memoryDb();
    admin = { id: insertUser(db, "admin", { fullName: "Admin Boss" }).id, role: "admin" };
    laura = insertUser(db, "grader", { fullName: "Laura Testova" }).id;
    insertUser(db, "grader", { fullName: "Sam Alpha" });
    insertUser(db, "grader", { fullName: "Sam Beta" });
    const fake = createFakeMoodle([loadCourseFixture("course-37892-2026-autumn")]);
    courseId = (await addOrUpdateCourseFromMoodle({ db, moodle: fake.client }, admin, 37892, GOOD_TOKEN)).course.id;
  });

  it("the dry run keeps unmatched graders as pending, with what they hold, and writes nothing", async () => {
    const plan = planImport(db, admin, courseId, await workbook());
    expect(plan.pendingGraders.map((p) => [p.excelName, p.label, p.isNew])).toEqual([
      ["Dimitris", "Kept for Dimitris until they join (2 students across 3 tasks)", true],
      ["Juhan", "Kept for Juhan until they join (1 student across 1 task)", true],
    ]);
    expect(plan.warnings.join("\n")).not.toMatch(/Dimitris|Juhan/);
    expect(plan.warnings).toEqual(expect.arrayContaining([expect.stringContaining('"Sam" matches several users')]));
    expect(plan.pendingAllocationChanges.filter((p) => p.action === "add")).toHaveLength(5);
    expect(db.select().from(pendingGraders).all()).toHaveLength(0);
    expect(db.select().from(pendingAllocations).all()).toHaveLength(0);
  });

  it("apply stores pending graders, their rows, done and comments; matched graders still get allocations", async () => {
    const result = applyImport(db, admin, courseId, await workbook());
    expect(result.applied.pending).toBe(5);
    const pg = db.select().from(pendingGraders).all();
    expect(pg.map((p) => [p.excelName, p.nameKey, p.courseId, p.claimedBy])).toEqual([
      ["Dimitris", "dimitris", courseId, null],
      ["Juhan", "juhan", courseId, null],
    ]);
    const dimitris = pg[0].id;
    const rows = db.select().from(pendingAllocations).where(eq(pendingAllocations.pendingGraderId, dimitris)).all();
    expect(rows.map((r) => [r.taskId, r.studentId]).sort()).toEqual(
      [[taskId("task-1"), sid(1001)], [taskId("task-2"), sid(1001)], [taskId("task-2"), sid(1003)], [taskId("task-3.1"), sid(1001)]].sort(),
    );
    expect(mark("task-2", 1001)).toMatchObject({ done: true, comments: "good work", source: "excel" });
    expect(db.select().from(allocations).all().every((a) => a.graderId === laura)).toBe(true);
  });

  it("stores HW submitted and the Overview Yes/No, and still reports Overview disagreements", async () => {
    const result = applyImport(db, admin, courseId, await workbook());
    expect(mark("task-2", 1006)).toMatchObject({ hwSubmitted: false, done: false }); // Zeta: HW "No", nothing else
    expect(mark("task-1", 1001)).toMatchObject({ hwSubmitted: true, overviewDone: true });
    expect(mark("task-3.1", 1001)).toMatchObject({ hwSubmitted: true, overviewDone: false });
    expect(mark("task-2", 1002)).toMatchObject({ done: false, overviewDone: true });
    expect(result.plan.overviewMismatches).toEqual([{ student: "Beta Student", task: "task-2", overview: true, sheet: false }]);
  });

  it("re-importing is idempotent: nothing rewritten, no duplicate pending grader", async () => {
    const wb = await workbook();
    applyImport(db, admin, courseId, wb);
    const again = applyImport(db, admin, courseId, wb);
    expect(again.applied).toEqual({ codes: 0, allocations: 0, marks: 0, pending: 0, retired: 0 });
    expect(again.plan.pendingGraders.map((p) => p.isNew)).toEqual([false, false]);
    expect(db.select().from(pendingGraders).all()).toHaveLength(2);
    expect(db.select().from(pendingAllocations).all()).toHaveLength(5);
  });

  it("after the name is claimed, a re-import maps it to the claiming user instead of keeping it pending", async () => {
    const wb = await workbook();
    applyImport(db, admin, courseId, wb);
    const dimitrisUser = insertUser(db, "grader", { fullName: "Dimitri Other" }).id; // a name the matcher would not find
    db.update(pendingGraders).set({ claimedBy: dimitrisUser, claimedAt: new Date() }).where(eq(pendingGraders.nameKey, "dimitris")).run();
    const plan = planImport(db, admin, courseId, wb);
    expect(plan.pendingGraders.map((p) => p.excelName)).toEqual(["Juhan"]);
    expect(plan.graderMatches.find((g) => g.excelName === "Dimitris")).toMatchObject({ status: "matched", userId: dimitrisUser });
  });

  it("bounds what an untrusted workbook can create: long names are cut, too many new names refuse the import", async () => {
    const wb = await workbook();
    const rows = wb.tasks[0].rows;
    rows[0] = { ...rows[0], grader: "D".repeat(500) };
    const plan = planImport(db, admin, courseId, wb);
    expect(plan.pendingGraders.find((p) => p.excelName.startsWith("DDD"))!.excelName).toHaveLength(80);

    const flood = { ...wb, tasks: [{ ...wb.tasks[0], rows: Array.from({ length: 250 }, (_, i) => ({ ...rows[1], grader: `Typo ${i}` })) }] };
    expect(() => applyImport(db, admin, courseId, flood)).toThrow(/too many grader names/i);
    expect(db.select().from(pendingGraders).all()).toHaveLength(0);
  });

  it("audits counts, not the list of names", async () => {
    applyImport(db, admin, courseId, await workbook());
    const entry = db.select().from(auditLog).where(eq(auditLog.action, "excel.import")).get()!;
    expect(entry.meta).toMatchObject({ pending: 5, pendingGraders: 2 });
  });

  it("a name that now matches a real user takes over its pending rows on re-import (no duplicate history)", async () => {
    const wb = await workbook();
    applyImport(db, admin, courseId, wb);
    const dimitris = insertUser(db, "grader", { fullName: "Dimitris Newuser" }).id; // joined without the invite
    const plan = planImport(db, admin, courseId, wb);
    expect(plan.pendingRetired).toBe(4);
    const result = applyImport(db, admin, courseId, wb);
    expect(result.applied).toMatchObject({ allocations: 4, retired: 4 });
    const pg = db.select().from(pendingGraders).where(eq(pendingGraders.nameKey, "dimitris")).get()!;
    expect(db.select().from(pendingAllocations).where(eq(pendingAllocations.pendingGraderId, pg.id)).all()).toHaveLength(0);
    expect(availablePendingGraders(db, admin, courseId).map((p) => p.excelName)).toEqual(["Juhan"]);
    const later = db.select().from(tasks).where(eq(tasks.courseId, courseId)).all().sort((a, b) => b.sortOrder - a.sortOrder)[0];
    const prior = priorGradings(db, later.id).get(sid(1001)) ?? [];
    const keys = prior.map((p) => p.taskId);
    expect(new Set(keys).size).toBe(keys.length);
    expect(prior.every((p) => p.by === "user" && p.graderId === dimitris)).toBe(true);
  });

  it("a claimed name always resolves to its claimer, even when the first name would be ambiguous", async () => {
    const wb = await workbook();
    applyImport(db, admin, courseId, wb);
    const claimer = insertUser(db, "grader", { fullName: "Dimitris One" }).id;
    insertUser(db, "grader", { fullName: "Dimitris Two" });
    db.update(pendingGraders).set({ claimedBy: claimer, claimedAt: new Date() }).where(eq(pendingGraders.nameKey, "dimitris")).run();
    const plan = planImport(db, admin, courseId, wb);
    expect(plan.graderMatches.find((g) => g.excelName === "Dimitris")).toMatchObject({ status: "matched", userId: claimer });
  });

  it("the dry run and apply agree: an Excel code takes over one a classmate holds only through a package name", async () => {
    db.update(students).set({ code: "900005", codeSource: "package" }).where(eq(students.moodleUserId, 1006)).run(); // Zeta squats Epsilon's
    const wb = await workbook();
    expect(planImport(db, admin, courseId, wb).codeChanges.find((c) => c.student.studentId === sid(1005))).toMatchObject({ to: "900005", source: "excel" });
    applyImport(db, admin, courseId, wb);
    expect(db.select().from(students).where(eq(students.moodleUserId, 1005)).get()).toMatchObject({ code: "900005", codeSource: "excel" });
    expect(db.select().from(students).where(eq(students.moodleUserId, 1006)).get()).toMatchObject({ code: null });
    expect(db.select().from(auditLog).where(eq(auditLog.action, "student.code_reclaimed")).get()).toMatchObject({ actorId: admin.id, meta: { code: "900005" } });
  });

  it("the dry-run payload names every destructive change: pending rows a user replaces, codes a reclaim takes away", async () => {
    const wb = await workbook();
    applyImport(db, admin, courseId, wb);
    insertUser(db, "grader", { fullName: "Dimitris Newuser" });
    db.update(students).set({ code: null, codeSource: null }).where(eq(students.moodleUserId, 1005)).run();
    db.update(students).set({ code: "900005", codeSource: "package" }).where(eq(students.moodleUserId, 1006)).run();
    const dry = summarise(planImport(db, admin, courseId, wb), "dry-run");
    expect(dry.retired).toEqual(["4 workbook-history rows kept for Dimitris will be replaced by Dimitris Newuser"]);
    expect(dry.reclaims).toEqual(["900005: package holder Zeta Student loses it to Epsilon Student"]);
    const done = applyImport(db, admin, courseId, wb);
    const applied = summarise(done.plan, "apply", done.applied);
    expect(applied.applied).toMatchObject({ retired: 4 });
    expect(applied.retired).toHaveLength(1);
  });

  it("a cell the app gave someone else keeps its pending row unless allocations are overwritten", async () => {
    const wb = await workbook();
    applyImport(db, admin, courseId, wb);
    const dimitris = insertUser(db, "grader", { fullName: "Dimitris Newuser" }).id;
    const t1 = taskId("task-1");
    db.insert(allocations).values({ taskId: t1, studentId: sid(1001), graderId: laura, assignedAt: new Date() }).run();
    const cell = () => db.select().from(pendingAllocations).where(and(eq(pendingAllocations.taskId, t1), eq(pendingAllocations.studentId, sid(1001)))).get();
    expect(applyImport(db, admin, courseId, wb).applied.retired).toBe(3);
    expect(cell()).toBeDefined();
    expect(applyImport(db, admin, courseId, wb, { overwriteAllocations: true }).applied.retired).toBe(1);
    expect(cell()).toBeUndefined();
    expect(db.select().from(allocations).where(and(eq(allocations.taskId, t1), eq(allocations.studentId, sid(1001)))).get()?.graderId).toBe(dimitris);
  });

  it("rows of a claimed name are never retired, and the audit records how many rows were retired", async () => {
    const wb = await workbook();
    applyImport(db, admin, courseId, wb);
    const claimer = insertUser(db, "grader", { fullName: "Dimitris Claimer" }).id;
    db.update(pendingGraders).set({ claimedBy: claimer, claimedAt: new Date() }).where(eq(pendingGraders.nameKey, "dimitris")).run();
    const result = applyImport(db, admin, courseId, wb);
    expect(result.applied.retired).toBe(0);
    expect(db.select().from(pendingAllocations).all()).toHaveLength(5);
    expect(db.select().from(auditLog).where(eq(auditLog.action, "excel.import")).all().at(-1)!.meta).toMatchObject({ retired: 0 });

    insertUser(db, "grader", { fullName: "Juhan Newuser" });
    applyImport(db, admin, courseId, wb);
    expect(db.select().from(auditLog).where(eq(auditLog.action, "excel.import")).all().at(-1)!.meta).toMatchObject({ retired: 1 });
  });

  it("with Replace checked, the dry run counts the same retired rows as the apply", async () => {
    const wb = await workbook();
    applyImport(db, admin, courseId, wb);
    insertUser(db, "grader", { fullName: "Dimitris Newuser" });
    db.insert(allocations).values({ taskId: taskId("task-1"), studentId: sid(1001), graderId: laura, assignedAt: new Date() }).run();
    expect(planImport(db, admin, courseId, wb).pendingRetired).toBe(3);
    const dry = planImport(db, admin, courseId, wb, { overwriteAllocations: true });
    expect(dry.pendingRetired).toBe(4);
    expect(applyImport(db, admin, courseId, wb, { overwriteAllocations: true }).applied.retired).toBe(dry.pendingRetired);
  });

  it("the dry run sees a package holder outside this course, and a second row with that code is blocked, not reclaimed twice", async () => {
    const outsider = db.insert(students).values({ fullName: "Out Sider", code: "900005", codeSource: "package", createdAt: new Date() }).returning().get().id;
    const wb = await workbook();
    const t2 = wb.tasks.find((t) => t.slug === "task-2")!;
    t2.rows = t2.rows.map((r) => (r.firstName === "Zeta" ? { ...r, packageNumber: "900005" } : r));
    const plan = planImport(db, admin, courseId, wb);
    expect(summarise(plan, "dry-run").reclaims).toEqual(["900005: package holder Out Sider (not in this course) loses it to Epsilon Student"]);
    expect(plan.codeChanges.find((c) => c.student.studentId === sid(1006))?.conflict).toMatch(/already assigned/);
    applyImport(db, admin, courseId, wb);
    expect(db.select().from(students).where(eq(students.id, outsider)).get()).toMatchObject({ code: null });
    expect(db.select().from(students).where(eq(students.moodleUserId, 1005)).get()).toMatchObject({ code: "900005", codeSource: "excel" });
    expect(db.select().from(students).where(eq(students.moodleUserId, 1006)).get()?.code).toBeNull();
  });

  it("a holder who lost their code earlier in the plan is planned like apply does it (blocked, not kept)", async () => {
    db.update(students).set({ code: "900005", codeSource: "package" }).where(eq(students.moodleUserId, 1006)).run(); // Zeta squats
    const wb = await workbook();
    const t2 = wb.tasks.find((t) => t.slug === "task-2")!;
    t2.rows = t2.rows.map((r) => (r.firstName === "Zeta" ? { ...r, packageNumber: "900005" } : r)); // after Epsilon's row
    const plan = planImport(db, admin, courseId, wb);
    expect(plan.codeReclaims.map((r) => r.code)).toEqual(["900005"]);
    const zeta = plan.codeChanges.find((c) => c.student.studentId === sid(1006))!;
    expect(zeta).toMatchObject({ from: null, to: null });
    expect(zeta.conflict).toMatch(/already assigned/);
    applyImport(db, admin, courseId, wb);
    expect(db.select().from(students).where(eq(students.moodleUserId, 1006)).get()).toMatchObject({ code: null });
    expect(db.select().from(students).where(eq(students.moodleUserId, 1006)).get()?.codeConflict).toMatch(/already assigned/);
    expect(db.select().from(students).where(eq(students.moodleUserId, 1005)).get()).toMatchObject({ code: "900005" });
  });

  it("a package holder who moves to another code first frees it: a later row takes it without a reclaim", async () => {
    db.update(students).set({ code: "900005", codeSource: "package" }).where(eq(students.moodleUserId, 1006)).run();
    const wb = await workbook();
    wb.tasks[0].rows.push({ firstName: "Zeta", lastName: "Student", packageNumber: "900066", submitted: null, grader: "", done: null, comments: "" }); // Task1, before Epsilon's Task2 row
    const plan = planImport(db, admin, courseId, wb);
    expect(plan.codeReclaims).toEqual([]);
    applyImport(db, admin, courseId, wb);
    expect(db.select().from(auditLog).where(eq(auditLog.action, "student.code_reclaimed")).all()).toHaveLength(0);
    expect(db.select().from(students).where(eq(students.moodleUserId, 1005)).get()?.code).toBe("900005");
  });

  it.each([499, 500])("finds a holder whose code is at position %i of the workbook's codes (lookups are chunked)", async (at) => {
    db.insert(students).values({ fullName: "Out Sider", code: "900005", codeSource: "package", createdAt: new Date() }).run();
    const ghost = (i: number) => ({ firstName: "Ghost", lastName: String(i), packageNumber: String(800000 + i), submitted: null, grader: "", done: null, comments: "" });
    const epsilon = { firstName: "Epsilon", lastName: "Student", packageNumber: "900005", submitted: null, grader: "", done: null, comments: "" };
    const wb = { tasks: [{ slug: "task-1", sheetName: "Task1", rows: [...Array.from({ length: at }, (_, i) => ghost(i)), epsilon] }], overview: [], warnings: [] };
    expect(planImport(db, admin, courseId, wb).codeReclaims.map((r) => r.code)).toEqual(["900005"]);
  });
});

