import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeAllocation, makeCourse, makeStudents, makeSubmission, makeTask, makeUser } from "@/lib/allocation/testing/synthetic";
import type { Db } from "@/lib/db/db";
import { appSettings, auditLog, grades, tasks, users } from "@/lib/db/schema";
import { type Answers, type Rubric, unitsOf } from "@/lib/rubrics/model";
import { getVersionForGrading } from "@/lib/rubrics/repo";
import { MODE_KEY } from "@/lib/safety/mode";
import { memoryDb, testEnv } from "@/test/helpers";
import { updateTaskSettings } from "./settings";
import { saveGrade } from "./save";
import { appendGradeToSheet, sheetRetryable, type SheetsPort } from "./sheet-append";
import { assignFixtureRubric } from "./testing/rubric";

const SHEET = "1SyntheticResponsesSheet0123456789";

function complete(rubric: Rubric): Answers {
  const out: Answers = {};
  for (const u of unitsOf(rubric)) {
    if (u.role === "grader_code" || u.role === "student_code") continue;
    if (u.options.length > 0) out[u.key] = u.kind === "multi_choice" ? [u.options[0].label] : u.options[0].label;
    else if (u.required) out[u.key] = "ok";
  }
  return out;
}

function fakeSheet() {
  const calls = { header: 0, rows: 0, append: 0 };
  const header = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), "../../fixtures/google/task-2-header.json"), "utf8")).values[0] as string[];
  const rows: string[][] = [];
  const port: SheetsPort = {
    header: async () => (calls.header++, header),
    rows: async () => (calls.rows++, [header, ...rows]),
    append: async (_id, row) => (calls.append++, rows.push(row), { sheetRow: rows.length + 1 }),
  };
  return { port, calls, rows };
}

function world(db: Db) {
  const admin = makeUser(db, "admin", "Admin", "a@example.test");
  const g = makeUser(db, "grader", "Grader Alpha", "g@example.test");
  db.update(users).set({ graderCode: "900001" }).where(eq(users.id, g.id)).run();
  const course = makeCourse(db, 1);
  const t = makeTask(db, course.id, "Task 2", 2, new Date("2026-09-18T10:00:00Z"));
  const [s] = makeStudents(db, course.id, 1, 0);
  makeSubmission(db, t.id, s.id, { at: new Date("2026-09-17T12:00:00Z"), late: false });
  makeAllocation(db, t.id, s.id, g.id);
  const versionId = assignFixtureRubric(db, { id: admin.id, role: "admin" }, t.id);
  updateTaskSettings(db, { id: admin.id, role: "admin" }, t.id, { appendToSheet: true });
  db.update(tasks).set({ responsesSheetId: SHEET }).where(eq(tasks.id, t.id)).run();
  const rubric = getVersionForGrading(db, { id: admin.id, role: "admin" }, versionId);
  const save = () => saveGrade(db, { id: g.id, role: "grader" }, { taskId: t.id, studentId: s.id, answers: complete(rubric), rubricVersionId: versionId, confirmResubmit: true });
  return { save, taskId: t.id };
}

const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
});

describe("safe mode: grades and the responses sheet", () => {
  beforeEach(() => testEnv());

  it("a grade saved in safe mode is a test grade; in live mode it is not", () => {
    const safe = memoryDb({ safe: true });
    expect(world(safe).save().grade.isTest).toBe(true);
    const live = memoryDb();
    expect(world(live).save().grade.isTest).toBe(false);
  });

  it("safe mode: a sheet that is not allowlisted gets no request, the grade is 'skipped_safe_mode' and not retryable", async () => {
    const db = memoryDb({ safe: true });
    const r = world(db).save();
    const sheet = fakeSheet();
    expect(await appendGradeToSheet(db, r.grade.id, sheet.port)).toMatchObject({ status: "skipped" });
    expect(sheet.calls).toEqual({ header: 0, rows: 0, append: 0 });
    const g = db.select().from(grades).where(eq(grades.id, r.grade.id)).get()!;
    expect(g).toMatchObject({ sheetStatus: "skipped_safe_mode", sheetAttempts: 0 });
    expect(sheetRetryable(g)).toBe(false);
    expect(db.select().from(auditLog).all().map((a) => a.action)).toContain("grade.sheet_skipped");
    // asking again does nothing either (no retry loop)
    await appendGradeToSheet(db, r.grade.id, sheet.port);
    expect(sheet.calls.append).toBe(0);
  });

  it("safe mode: an allowlisted spreadsheet (the user's copy) receives the row", async () => {
    process.env.ROSGRADER_SAFE_SHEET_IDS = `other0000000000, ${SHEET}`;
    const db = memoryDb({ safe: true });
    const r = world(db).save();
    const sheet = fakeSheet();
    expect(await appendGradeToSheet(db, r.grade.id, sheet.port)).toMatchObject({ status: "appended" });
    expect(sheet.rows).toHaveLength(1);
  });

  it("live mode: a real grade is appended, a test grade never is — even to an allowlisted sheet", async () => {
    const db = memoryDb({ safe: true });
    const w = world(db);
    const test = w.save();
    expect(test.grade.isTest).toBe(true);
    db.insert(appSettings).values({ key: MODE_KEY, value: "live", updatedAt: new Date() }).onConflictDoUpdate({ target: appSettings.key, set: { value: "live" } }).run();
    process.env.ROSGRADER_SAFE_SHEET_IDS = SHEET;
    const sheet = fakeSheet();
    expect(await appendGradeToSheet(db, test.grade.id, sheet.port)).toMatchObject({ status: "skipped", reason: "test grade" });
    expect(sheet.calls.append).toBe(0);
    expect(db.select().from(grades).where(eq(grades.id, test.grade.id)).get()).toMatchObject({ sheetStatus: "skipped_safe_mode", sheetError: "test_grade" });

    const real = w.save(); // resubmitted in live mode = a real grade
    expect(real.grade.isTest).toBe(false);
    expect(await appendGradeToSheet(db, real.grade.id, sheet.port)).toMatchObject({ status: "appended" });
    expect(sheet.rows).toHaveLength(1);
  });
});
