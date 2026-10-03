import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/types";
import { type Db, openDb } from "@/lib/db/db";
import { appSettings } from "@/lib/db/schema";
import { addOrUpdateCourseFromMoodle } from "@/lib/moodle/courses";
import { createFakeMoodle, GOOD_TOKEN, loadCourseFixture } from "@/lib/moodle/testing/fake-moodle";
import { insertUser, testEnv } from "@/test/helpers";
import { importGradingWorkbook } from "./import";
import { applyImport } from "./plan";

let dir: string;
let file: string;
let db: Db;
let admin: Actor;
let courseId: number;

beforeEach(async () => {
  testEnv();
  dir = mkdtempSync(path.join(tmpdir(), "rg-apply-lock-"));
  file = path.join(dir, "rosgrader.sqlite");
  db = openDb(file);
  db.insert(appSettings).values({ key: "safety.mode", value: "live", updatedAt: new Date(0) }).run();
  admin = { id: insertUser(db, "admin").id, role: "admin" };
  const fake = createFakeMoodle([loadCourseFixture("course-37892-2026-autumn")]);
  courseId = (await addOrUpdateCourseFromMoodle({ db, moodle: fake.client }, admin, 37892, GOOD_TOKEN)).course.id;
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe("applyImport's transaction", () => {
  it("takes the write lock before it recomputes the plan (IMMEDIATE): another writer is busy from the first statement", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Task2");
    ws.addRow(["Eesnimi", "Perekonnanimi", "Package number", "HW submitted", "Grader", "Done", "Comments"]);
    ws.addRow(["Alpha", "Student", 900001, "Yes", "", "x", ""]);
    const workbook = await importGradingWorkbook(new Uint8Array(await wb.xlsx.writeBuffer()));
    const other = openDb(file, { busyTimeoutMs: 50 });
    let otherWrite: "ok" | "busy" | null = null;
    const real = db.transaction.bind(db) as Db["transaction"];
    vi.spyOn(db, "transaction").mockImplementation(((fn: Parameters<Db["transaction"]>[0], config?: Parameters<Db["transaction"]>[1]) =>
      real((tx) => {
        // before the plan is read: a deferred transaction would hold no lock yet, and this write would get in
        try {
          other.run(sql`insert into app_settings (key, value, updated_at) values ('probe', '1', 0)`);
          otherWrite = "ok";
        } catch (e) {
          otherWrite = /database is locked/.test(String((e as { cause?: unknown }).cause ?? e)) ? "busy" : null;
        }
        return fn(tx);
      }, config)) as Db["transaction"]);
    applyImport(db, admin, courseId, workbook);
    expect(otherWrite).toBe("busy");
  });
});
