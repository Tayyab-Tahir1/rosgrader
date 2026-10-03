import ExcelJS from "exceljs";
import { beforeEach, describe, expect, it } from "vitest";
import type { Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { auditLog, gradingMarks } from "@/lib/db/schema";
import { addOrUpdateCourseFromMoodle } from "@/lib/moodle/courses";
import { createFakeMoodle, GOOD_TOKEN, loadCourseFixture } from "@/lib/moodle/testing/fake-moodle";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { fileSha256, importFingerprint } from "./fingerprint";
import { importGradingWorkbook } from "./import";
import { applyImport, planImport } from "./plan";

let db: Db;
let admin: Actor;
let courseId: number;

/** A synthetic one-sheet workbook: its bytes and the parsed workbook. */
async function upload(done: string | null, comments = "") {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Task2");
  ws.addRow(["Eesnimi", "Perekonnanimi", "Package number", "HW submitted", "Grader", "Done", "Comments"]);
  ws.addRow(["Alpha", "Student", 900001, "Yes", "", done, comments]);
  const bytes = new Uint8Array(await wb.xlsx.writeBuffer());
  return { bytes, wb: await importGradingWorkbook(bytes) };
}

/** What the dry run hands the browser, computed the way the route does. */
function dryRun(
  file: {
    bytes: Uint8Array;
    wb: Awaited<ReturnType<typeof importGradingWorkbook>>;
  },
  overwriteAllocations = false,
) {
  const plan = planImport(db, admin, courseId, file.wb, {
    overwriteAllocations,
  });
  return importFingerprint(fileSha256(file.bytes), plan, overwriteAllocations);
}

const imports = () =>
  db
    .select()
    .from(auditLog)
    .all()
    .filter((a) => a.action === "excel.import").length;

beforeEach(async () => {
  testEnv();
  db = memoryDb();
  admin = { id: insertUser(db, "admin").id, role: "admin" };
  const fake = createFakeMoodle([loadCourseFixture("course-37892-2026-autumn")]);
  courseId = (await addOrUpdateCourseFromMoodle({ db, moodle: fake.client }, admin, 37892, GOOD_TOKEN)).course.id;
});

describe("the dry-run fingerprint", () => {
  it("is stable for the same bytes, plan and Replace choice, and differs when any of them changes", async () => {
    const a = await upload("x");
    const b = await upload("x", "other");
    expect(dryRun(a)).toMatch(/^[a-f0-9]{64}$/);
    expect(dryRun(a)).toBe(dryRun(a));
    expect(dryRun(b)).not.toBe(dryRun(a));
    expect(dryRun(a, true)).not.toBe(dryRun(a));
  });

  it("apply with the dry run's fingerprint writes the import", async () => {
    const a = await upload("x");
    const fingerprint = dryRun(a);
    applyImport(db, admin, courseId, a.wb, {
      expected: { fingerprint, fileSha256: fileSha256(a.bytes) },
    });
    expect(db.select().from(gradingMarks).all()).toHaveLength(1);
  });

  it("refuses another file than the dry run's, and writes nothing", async () => {
    const a = await upload("x");
    const b = await upload("x", "other");
    const fingerprint = dryRun(a);
    expect(() =>
      applyImport(db, admin, courseId, b.wb, {
        expected: { fingerprint, fileSha256: fileSha256(b.bytes) },
      }),
    ).toThrow(expect.objectContaining({ code: "stale_dry_run" }));
    expect(db.select().from(gradingMarks).all()).toEqual([]);
    expect(imports()).toBe(0);
  });

  it("refuses when the database changed after the dry run (the plan it showed is not the plan any more)", async () => {
    const a = await upload("x");
    const fingerprint = dryRun(a);
    applyImport(db, admin, courseId, (await upload(null, "meanwhile")).wb);
    expect(() =>
      applyImport(db, admin, courseId, a.wb, {
        expected: { fingerprint, fileSha256: fileSha256(a.bytes) },
      }),
    ).toThrow(expect.objectContaining({ code: "stale_dry_run" }));
    expect(imports()).toBe(1);
  });

  it("refuses a Replace choice other than the dry run's", async () => {
    const a = await upload("x");
    const fingerprint = dryRun(a, false);
    expect(() =>
      applyImport(db, admin, courseId, a.wb, {
        overwriteAllocations: true,
        expected: { fingerprint, fileSha256: fileSha256(a.bytes) },
      }),
    ).toThrow(expect.objectContaining({ code: "stale_dry_run" }));
  });
});
