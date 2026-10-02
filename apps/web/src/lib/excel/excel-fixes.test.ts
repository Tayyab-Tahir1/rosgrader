import ExcelJS from "exceljs";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import type { Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { gradingMarks, students, tasks } from "@/lib/db/schema";
import { addOrUpdateCourseFromMoodle } from "@/lib/moodle/courses";
import { createFakeMoodle, GOOD_TOKEN, loadCourseFixture } from "@/lib/moodle/testing/fake-moodle";
import { slugOfTaskLabel } from "@/lib/moodle/task-slug";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { exportGradingWorkbook } from "./export";
import { importGradingWorkbook } from "./import";
import { applyImport, planImport } from "./plan";
import { slugOfSheetName } from "./types";

let db: Db;
let admin: Actor;
let courseId: number;

const sheetOf = async (rows: (string | number | null)[][], name = "Task2") => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(name);
  ws.addRow(["Eesnimi", "Perekonnanimi", "Package number", "HW submitted", "Grader", "Done", "Comments"]);
  rows.forEach((r) => ws.addRow(r));
  return importGradingWorkbook(Buffer.from(await wb.xlsx.writeBuffer()));
};
const mark = (moodleId: number) => {
  const sid = db.select().from(students).where(eq(students.moodleUserId, moodleId)).get()!.id;
  const tid = db.select().from(tasks).where(and(eq(tasks.courseId, courseId), eq(tasks.slug, "task-2"))).get()!.id;
  return db.select().from(gradingMarks).where(and(eq(gradingMarks.taskId, tid), eq(gradingMarks.studentId, sid))).get();
};

beforeEach(async () => {
  testEnv();
  db = memoryDb();
  admin = { id: insertUser(db, "admin").id, role: "admin" };
  const fake = createFakeMoodle([loadCourseFixture("course-37892-2026-autumn")]);
  courseId = (await addOrUpdateCourseFromMoodle({ db, moodle: fake.client }, admin, 37892, GOOD_TOKEN)).course.id;
});

describe("fix 3 — a blank Done never resets done (the real workbook uses x / blank)", () => {
  const real = (done: string | null, comments = "") => [["Alpha", "Student", 900001, "Yes", "", done, comments]];

  it("x means done", async () => {
    applyImport(db, admin, courseId, await sheetOf(real("x")));
    expect(mark(1001)).toMatchObject({ done: true, source: "excel" });
  });

  it("re-importing with the Done cell blank keeps the stored done=true, and plans no change", async () => {
    applyImport(db, admin, courseId, await sheetOf(real("x", "good")));
    const blank = await sheetOf(real(null));
    const plan = planImport(db, admin, courseId, blank);
    expect(plan.markChanges.filter((m) => m.action !== "unchanged")).toEqual([]);
    applyImport(db, admin, courseId, blank);
    expect(mark(1001)).toMatchObject({ done: true, comments: "good" });
  });

  it("a blank Done with a new comment updates the comment only", async () => {
    applyImport(db, admin, courseId, await sheetOf(real("x", "good")));
    applyImport(db, admin, courseId, await sheetOf(real(null, "revised")));
    expect(mark(1001)).toMatchObject({ done: true, comments: "revised" });
  });

  it("a blank Done with nothing else creates no mark at all", async () => {
    const blank = [["Alpha", "Student", 900001, "", "", null, ""]];
    const plan = planImport(db, admin, courseId, await sheetOf(blank));
    expect(plan.markChanges).toEqual([]);
    applyImport(db, admin, courseId, await sheetOf(blank));
    expect(mark(1001)).toBeUndefined();
  });

  it("a blank Done next to HW submitted stores HW submitted only, never done (S19)", async () => {
    applyImport(db, admin, courseId, await sheetOf(real(null)));
    expect(mark(1001)).toMatchObject({ done: false, hwSubmitted: true });
  });

  it("an explicit No is an opinion and still applies", async () => {
    applyImport(db, admin, courseId, await sheetOf(real("x")));
    applyImport(db, admin, courseId, await sheetOf(real("No")));
    expect(mark(1001)?.done).toBe(false);
  });

  it("the export writes x / blank for Done, and a re-import of it cannot flip a stored true", async () => {
    const model = {
      tasks: [
        {
          slug: "task-2",
          sheetName: "Task2",
          rows: [
            { firstName: "Alpha", lastName: "Student", packageNumber: "900001", submitted: true, grader: "", done: true, comments: "" },
            { firstName: "Beta", lastName: "Student", packageNumber: "900002", submitted: true, grader: "", done: false, comments: "" },
          ],
        },
      ],
      overview: [],
      warnings: [],
    };
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await exportGradingWorkbook(model)) as unknown as ExcelJS.Buffer);
    const ws = wb.getWorksheet("Task2")!;
    expect(ws.getCell("F2").value).toBe("x");
    expect(ws.getCell("F3").value).toBe("");
    const back = await importGradingWorkbook((await exportGradingWorkbook(model)) as Buffer);
    expect(back.tasks[0].rows.map((r) => r.done)).toEqual([true, null]);
  });
});

describe("fix 1 (Excel side) — every spelling of a task resolves to the same slug", () => {
  it("Task1, Task3.1, Task 3.1, task-3.1 and Task 3,1 all agree with Moodle titles and spec ids", () => {
    for (const label of ["Task3.1", "Task 3.1", "task-3.1", "TASK 3,1", "Task_3.1"]) {
      expect(slugOfSheetName(label), label).toBe("task-3.1");
      expect(slugOfTaskLabel(label), label).toBe("task-3.1");
    }
    expect(slugOfSheetName("Task1")).toBe("task-1");
    expect(slugOfSheetName("Task 1: Environment setup")).toBeNull(); // a title is not a bare label
    expect(slugOfSheetName("Overview")).toBeNull();
  });
});
