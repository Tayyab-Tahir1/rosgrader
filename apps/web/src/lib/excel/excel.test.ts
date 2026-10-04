import ExcelJS from "exceljs";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { AccessDeniedError, type Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { allocations, auditLog, gradingMarks, grades, students, submissions, tasks } from "@/lib/db/schema";
import { archiveCourse, addOrUpdateCourseFromMoodle } from "@/lib/moodle/courses";
import { createFakeMoodle, GOOD_TOKEN, loadCourseFixture } from "@/lib/moodle/testing/fake-moodle";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { exportGradingWorkbook } from "./export";
import { cellText, importGradingWorkbook, parseYesNo, WorkbookError } from "./import";
import { buildExportModel, exportCourseWorkbook } from "./model";
import { applyImport, foldName, planImport } from "./plan";
import { buildOriginalWorkbook } from "./testing/build-workbook";
import { slugOfSheetName, sheetNameOfSlug, type GradingWorkbook } from "./types";

describe("importGradingWorkbook", () => {
  it("reads Task sheets (any header row / spacing), the Overview, and reports ignored sheets", async () => {
    const wb = await importGradingWorkbook(await buildOriginalWorkbook());
    expect(wb.tasks.map((t) => [t.slug, t.sheetName, t.rows.length])).toEqual([
      ["task-1", "Task1", 2],
      ["task-2", "Task2", 7], // header on row 2, blank trailing row skipped
      ["task-3.1", "Task 3.1", 1],
    ]);
    const t2 = wb.tasks[1].rows;
    expect(t2[0]).toEqual({
      firstName: "Alpha",
      lastName: "Student",
      packageNumber: "900001",
      submitted: true,
      grader: "Dimitris",
      done: true,
      comments: "good work",
    });
    expect(t2[1]).toMatchObject({ packageNumber: "ias0220_900002", done: false, comments: "" });
    expect(t2[2]).toMatchObject({ packageNumber: "900003", done: true, comments: "rich comment" }); // trimmed, formula result, rich text
    expect(t2[4].done).toBeNull();
    expect(t2[5].submitted).toBe(false);
    expect(wb.overview).toHaveLength(2);
    expect(wb.overview[1]).toMatchObject({ firstName: "Beta", tasks: { "task-1": true, "task-2": true, "task-3.1": false } });
    expect(wb.warnings).toEqual(['Ignored sheet "Notes"']);
  });

  it("rejects garbage, empty input and workbooks without Task sheets", async () => {
    await expect(importGradingWorkbook(Buffer.from("not a zip"))).rejects.toBeInstanceOf(WorkbookError);
    await expect(importGradingWorkbook(new Uint8Array())).rejects.toBeInstanceOf(WorkbookError);
    const empty = new ExcelJS.Workbook();
    empty.addWorksheet("Other").addRow(["x"]);
    await expect(importGradingWorkbook(Buffer.from(await empty.xlsx.writeBuffer()))).rejects.toThrow(/No Task sheets/);
  });

  it("warns about task sheets without the expected header", async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet("Task1").addRow(["a", "b"]);
    const ok = wb.addWorksheet("Task2");
    ok.addRow(["Eesnimi", "Perekonnanimi"]);
    ok.addRow(["A", "B"]);
    const parsed = await importGradingWorkbook(Buffer.from(await wb.xlsx.writeBuffer()));
    expect(parsed.tasks.map((t) => t.slug)).toEqual(["task-2"]);
    expect(parsed.warnings[0]).toMatch(/no Eesnimi/);
  });

  it("parses cells and names", () => {
    expect(parseYesNo(" Yes ")).toBe(true);
    expect(parseYesNo("no")).toBe(false);
    expect(parseYesNo("")).toBeNull();
    expect(parseYesNo("maybe")).toBeNull();
    expect(cellText({ text: "link", hyperlink: "https://x.test" })).toBe("link");
    expect(cellText(null)).toBe("");
    expect(slugOfSheetName("Task3.1")).toBe("task-3.1");
    expect(slugOfSheetName("Task 12")).toBe("task-12");
    expect(slugOfSheetName("Overview")).toBeNull();
    expect(sheetNameOfSlug("task-3.1")).toBe("Task3.1");
    expect(sheetNameOfSlug("bonus")).toBeNull();
    expect(foldName("  Müller-Öun ")).toBe("muller oun");
  });
});

describe("exportGradingWorkbook", () => {
  const model: GradingWorkbook = {
    tasks: [
      {
        slug: "task-1",
        sheetName: "Task1",
        rows: [
          { firstName: "Alpha", lastName: "Student", packageNumber: "900001", submitted: true, grader: "Dimitris", done: true, comments: "ok" },
          { firstName: "Beta", lastName: "Student", packageNumber: "900002", submitted: false, grader: "", done: false, comments: "" },
          { firstName: "Gamma", lastName: "Student", packageNumber: "", submitted: null, grader: "Laura", done: null, comments: "line1\nline2" },
        ],
      },
      { slug: "task-3.1", sheetName: "Task3.1", rows: [{ firstName: "Alpha", lastName: "Student", packageNumber: "900001", submitted: true, grader: "Laura", done: true, comments: "" }] },
    ],
    overview: [
      { firstName: "Alpha", lastName: "Student", packageNumber: "900001", tasks: { "task-1": true, "task-3.1": true } },
      { firstName: "Beta", lastName: "Student", packageNumber: "900002", tasks: { "task-1": false, "task-3.1": null } },
    ],
    warnings: [],
  };

  // Done is written as `x` / blank like the real workbook, so "not done" comes back as blank (no opinion).
  const blankDone = (tasksIn: GradingWorkbook["tasks"]) =>
    tasksIn.map((t) => ({ ...t, rows: t.rows.map((r) => ({ ...r, done: r.done ? true : null })) }));

  it("round-trips: export → import gives back the same data", async () => {
    const back = await importGradingWorkbook(await exportGradingWorkbook(model));
    expect(back.tasks).toEqual(blankDone(model.tasks));
    expect(back.overview).toEqual(model.overview);
  });

  it("uses the original layout with green/red fills", async () => {
    const buf = await exportGradingWorkbook(model);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as unknown as ExcelJS.Buffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Task1", "Task3.1", "Overview"]);
    const ws = wb.getWorksheet("Task1")!;
    expect(ws.getRow(1).values).toEqual([undefined, "Eesnimi", "Perekonnanimi", "Package number", "HW submitted", "Grader", "Done", "Comments"]);
    const fill = (addr: string) => (ws.getCell(addr).fill as ExcelJS.FillPattern).fgColor?.argb;
    expect(fill("F2")).toBe("FFC6EFCE"); // Done = Yes → green
    expect(fill("F3")).toBe("FFFFC7CE"); // Done = No → red
    expect(ws.getCell("F4").fill).toBeUndefined(); // unknown stays unfilled
    const ov = wb.getWorksheet("Overview")!;
    expect(ov.getRow(1).values).toEqual([undefined, "Eesnimi", "Perekonnanimi", "Package number", "Task1", "Task3.1"]);
    expect((ov.getCell("D2").fill as ExcelJS.FillPattern).fgColor?.argb).toBe("FFC6EFCE");
    expect((ov.getCell("D3").fill as ExcelJS.FillPattern).fgColor?.argb).toBe("FFFFC7CE");
    expect(ov.getCell("E3").value).toBe("");
  });
});

describe("import into a course (dry run → apply)", () => {
  let db: Db;
  let admin: Actor;
  let courseId: number;
  let dimitris: number;
  let laura: number;

  const workbook = () => buildOriginalWorkbook().then(importGradingWorkbook);
  const sid = (moodleId: number) => db.select().from(students).where(eq(students.moodleUserId, moodleId)).get()!;
  const taskId = (slug: string) => db.select().from(tasks).where(and(eq(tasks.courseId, courseId), eq(tasks.slug, slug))).get()!.id;

  beforeEach(async () => {
    testEnv();
    db = memoryDb();
    const a = insertUser(db, "admin", { fullName: "Admin Boss" });
    admin = { id: a.id, role: "admin" };
    dimitris = insertUser(db, "grader", { fullName: "Dimitris Testov" }).id;
    laura = insertUser(db, "grader", { fullName: "Laura Testova" }).id;
    insertUser(db, "grader", { fullName: "Sam Alpha" });
    insertUser(db, "grader", { fullName: "Sam Beta" });
    const fake = createFakeMoodle([loadCourseFixture("course-37892-2026-autumn")]);
    const res = await addOrUpdateCourseFromMoodle({ db, moodle: fake.client }, admin, 37892, GOOD_TOKEN);
    courseId = res.course.id;
  });

  it("previews without writing anything", async () => {
    const plan = planImport(db, admin, courseId, await workbook());
    expect(plan.matchedStudents).toBe(6);
    expect(plan.unmatchedStudents).toEqual([{ sheet: "Task2", row: 8, name: "Nobody Known", reason: "not_in_course" }]);
    expect(plan.unknownTaskSheets).toEqual([]);

    expect(plan.graderMatches).toEqual([
      { excelName: "Dimitris", status: "matched", userId: dimitris, userName: "Dimitris Testov" },
      { excelName: "Laura", status: "matched", userId: laura, userName: "Laura Testova" },
      { excelName: "Juhan", status: "pending", nameKey: "juhan" },
      { excelName: "Sam", status: "ambiguous", candidates: [expect.objectContaining({ userName: "Sam Alpha" }), expect.objectContaining({ userName: "Sam Beta" })] },
    ]);
    expect(plan.warnings).toEqual(expect.arrayContaining([expect.stringContaining('"Sam" matches several users')]));
    expect(plan.pendingGraders.map((p) => p.label)).toEqual(["Kept for Juhan until they join (1 student across 1 task)"]);

    // Alpha, Beta (Task1) + Alpha, Beta, Gamma (Task2) + Alpha (Task3.1) → 6 allocations to matched graders
    expect(plan.allocationChanges.filter((a) => a.action === "add")).toHaveLength(6);
    expect(plan.allocationChanges.every((a) => a.graderId === dimitris || a.graderId === laura)).toBe(true);

    // Delta's Excel code (900044) disagrees with Moodle's idnumber (900004) → flagged, Moodle wins
    const delta = plan.codeChanges.find((c) => c.student.studentId === sid(1004).id)!;
    expect(delta).toMatchObject({ from: "900004", to: "900004", source: "moodle", conflict: "moodle 900004 ≠ excel 900044" });
    // Epsilon has no Moodle code → Excel supplies it
    expect(plan.codeChanges.find((c) => c.student.studentId === sid(1005).id)).toMatchObject({ from: null, to: "900005", source: "excel" });

    expect(plan.markChanges.find((m) => m.task === "task-2" && m.student.studentId === sid(1001).id)).toMatchObject({ action: "add", done: true, comments: "good work" });
    expect(plan.overviewMismatches).toEqual([{ student: "Beta Student", task: "task-2", overview: true, sheet: false }]);

    expect(db.select().from(allocations).all()).toHaveLength(0);
    expect(db.select().from(gradingMarks).all()).toHaveLength(0);
    expect(db.select().from(auditLog).all().map((a) => a.action)).not.toContain("excel.import");
  });

  it("applies the plan, is idempotent, and audits", async () => {
    const wb = await workbook();
    const first = applyImport(db, admin, courseId, wb);
    expect(first.applied.allocations).toBe(6);
    expect(first.applied.marks).toBeGreaterThan(0);
    expect(db.select().from(allocations).all()).toHaveLength(6);
    const alpha2 = db.select().from(allocations).where(and(eq(allocations.taskId, taskId("task-2")), eq(allocations.studentId, sid(1001).id))).get()!;
    expect(alpha2.graderId).toBe(dimitris);
    expect(sid(1005)).toMatchObject({ code: "900005", codeSource: "excel" });
    expect(sid(1004)).toMatchObject({ code: "900004", codeSource: "moodle", codeConflict: "moodle 900004 ≠ excel 900044" });
    const mark = db.select().from(gradingMarks).where(and(eq(gradingMarks.taskId, taskId("task-2")), eq(gradingMarks.studentId, sid(1001).id))).get()!;
    expect(mark).toMatchObject({ done: true, comments: "good work", source: "excel" });

    const second = applyImport(db, admin, courseId, wb);
    expect(second.applied).toEqual({ codes: 0, allocations: 0, marks: 0, pending: 0, retired: 0 });
    expect(planImport(db, admin, courseId, wb).allocationChanges.every((a) => a.action === "unchanged")).toBe(true);
    expect(db.select().from(auditLog).all().filter((a) => a.action === "excel.import")).toHaveLength(2);
  });

  it("keeps the app's allocation unless asked to overwrite, and never touches manual marks", async () => {
    const wb = await workbook();
    const t2 = taskId("task-2");
    const alpha = sid(1001).id;
    db.insert(allocations).values({ taskId: t2, studentId: alpha, graderId: laura, assignedAt: new Date() }).run();
    db.insert(gradingMarks).values({ taskId: t2, studentId: alpha, done: false, comments: "mine", source: "manual", updatedAt: new Date() }).run();

    const plan = planImport(db, admin, courseId, wb);
    expect(plan.allocationChanges.find((a) => a.task === "task-2" && a.student.studentId === alpha)).toMatchObject({ action: "change", from: "Laura Testova", to: "Dimitris Testov" });
    expect(plan.markChanges.find((m) => m.task === "task-2" && m.student.studentId === alpha)?.action).toBe("kept_manual");

    applyImport(db, admin, courseId, wb);
    expect(db.select().from(allocations).where(and(eq(allocations.taskId, t2), eq(allocations.studentId, alpha))).get()!.graderId).toBe(laura);
    expect(db.select().from(gradingMarks).where(and(eq(gradingMarks.taskId, t2), eq(gradingMarks.studentId, alpha))).get()).toMatchObject({ comments: "mine", source: "manual" });

    applyImport(db, admin, courseId, wb, { overwriteAllocations: true });
    expect(db.select().from(allocations).where(and(eq(allocations.taskId, t2), eq(allocations.studentId, alpha))).get()!.graderId).toBe(dimitris);
  });

  it("reports sheets for tasks the course does not have", async () => {
    const wb = await workbook();
    wb.tasks.push({ slug: "task-9", sheetName: "Task9", rows: [] });
    expect(planImport(db, admin, courseId, wb).unknownTaskSheets).toEqual(["Task9"]);
  });

  it("requires an admin and refuses archived courses", async () => {
    const wb = await workbook();
    const g = insertUser(db, "grader");
    expect(() => planImport(db, { id: g.id, role: "admin" }, courseId, wb)).toThrow(AccessDeniedError);
    expect(() => applyImport(db, { id: g.id, role: "admin" }, courseId, wb)).toThrow(AccessDeniedError);
    archiveCourse(db, admin, courseId);
    expect(() => applyImport(db, admin, courseId, wb)).toThrow(/archived/);
    expect(db.select().from(allocations).all()).toHaveLength(0);
  });

  it("exports the app's state in the original layout and it re-imports identically", async () => {
    applyImport(db, admin, courseId, await workbook());
    // a real grade counts as done even without an Excel mark
    const g = db.select().from(students).where(eq(students.moodleUserId, 1002)).get()!;
    db.insert(grades).values({ taskId: taskId("task-1"), studentId: g.id, graderId: laura, answers: {}, commentTeachers: "from app", createdAt: new Date(), updatedAt: new Date() }).run();

    const model = buildExportModel(db, admin, courseId);
    expect(model.tasks.map((t) => t.slug)).toEqual(["task-1", "task-2", "task-3.1"]);
    const t1 = model.tasks[0].rows;
    expect(t1).toHaveLength(6); // whole roster, sorted by family name then first name
    expect(t1.map((r) => r.firstName)).toEqual(["Alpha", "Beta", "Delta", "Epsilon", "Gamma", "Zeta"]);
    expect(t1[0]).toMatchObject({ packageNumber: "900001", submitted: true, grader: "Dimitris", done: true });
    expect(t1[1]).toMatchObject({ firstName: "Beta", done: true, comments: "from app", grader: "Laura" });
    expect(model.overview[0].tasks).toMatchObject({ "task-1": true, "task-2": true });
    expect(model.tasks[1].rows.find((r) => r.firstName === "Alpha")).toMatchObject({ submitted: true, grader: "Dimitris" });
    expect(model.tasks[1].rows.find((r) => r.firstName === "Gamma")).toMatchObject({ submitted: false }); // draft ≠ submitted

    const buf = await exportCourseWorkbook(db, admin, courseId);
    const back = await importGradingWorkbook(buf);
    expect(back.tasks).toEqual(
      model.tasks.map((t) => ({
        ...t,
        sheetName: t.slug.replace("task-", "Task"),
        rows: t.rows.map((r) => ({ ...r, done: r.done ? true : null })),
      })),
    );
    expect(back.overview).toEqual(model.overview);
    expect(() => buildExportModel(db, { id: insertUser(db, "grader").id, role: "admin" }, courseId)).toThrow(AccessDeniedError);
    expect(db.select().from(submissions).all().length).toBeGreaterThan(0);
  });
});

describe("importGradingWorkbook goes through the hardened reader", () => {
  it("refuses a tiny workbook with a huge merged range before ExcelJS expands it", async () => {
    const JSZip = (await import("jszip")).default;
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Task1");
    ws.addRow(["Name"]);
    ws.mergeCells("A3:B3");
    const zip = await JSZip.loadAsync(new Uint8Array(await wb.xlsx.writeBuffer()));
    const name = "xl/worksheets/sheet1.xml";
    zip.file(name, (await zip.file(name)!.async("string")).replace(/<mergeCell ref="[^"]+"\/>/, '<mergeCell ref="A1:Z200000"/>'));
    const bomb = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
    await expect(importGradingWorkbook(bomb)).rejects.toThrow(WorkbookError);
    await expect(importGradingWorkbook(bomb)).rejects.toThrow(/merged range/);
  });
});
