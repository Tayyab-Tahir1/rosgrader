import { readFileSync } from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { makeAllocation, makeCourse, makeStudents, makeSubmission, makeTask, makeUser } from "@/lib/allocation/testing/synthetic";
import type { Db } from "@/lib/db/db";
import { auditLog, grades, students, tasks, users } from "@/lib/db/schema";
import { markApproved } from "@/lib/review/testing";
import { type Answers, type Rubric, unitsOf } from "@/lib/rubrics/model";
import { getVersionForGrading } from "@/lib/rubrics/repo";
import { memoryDb, testEnv } from "@/test/helpers";
import { saveGrade } from "./save";
import { updateTaskSettings } from "./settings";
import { appendGradeToSheet, MISSING_CODE_WARNING, type SheetsPort } from "./sheet-append";
import { assignFixtureRubric } from "./testing/rubric";

const HEADER = (JSON.parse(readFileSync(path.resolve(process.cwd(), "../../fixtures/google/task-2-header.json"), "utf8")) as { values: string[][] }).values[0];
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

describe("sheet append when the student has no code (S19)", () => {
  let db: Db;
  let gradeId: number;
  let rows: string[][];
  const port: SheetsPort = {
    header: async () => HEADER,
    rows: async () => [HEADER, ...rows],
    append: async (_id, row) => {
      rows.push(row);
      return { sheetRow: 1 + rows.length };
    },
  };

  beforeEach(() => {
    testEnv();
    db = memoryDb();
    rows = [];
    const admin = makeUser(db, "admin", "Admin", "a@example.test");
    const g = makeUser(db, "grader", "Grader Alpha", "g@example.test");
    db.update(users).set({ graderCode: "900001" }).where(eq(users.id, g.id)).run();
    const course = makeCourse(db, 1);
    const t = makeTask(db, course.id, "Task 2", 2, new Date("2026-09-18T10:00:00Z"));
    const [s] = makeStudents(db, course.id, 1, 0);
    makeSubmission(db, t.id, s.id, { at: new Date("2026-09-17T12:00:00Z") });
    makeAllocation(db, t.id, s.id, g.id);
    const A = { id: admin.id, role: "admin" as const };
    const versionId = assignFixtureRubric(db, A, t.id);
    updateTaskSettings(db, A, t.id, { appendToSheet: true });
    db.update(tasks).set({ responsesSheetId: SHEET }).where(eq(tasks.id, t.id)).run();
    const r = saveGrade(db, { id: g.id, role: "grader" }, { taskId: t.id, studentId: s.id, answers: complete(getVersionForGrading(db, A, versionId)), rubricVersionId: versionId });
    markApproved(db, r.grade.id, admin.id);
    gradeId = r.grade.id;
    // a grade whose code was lost afterwards (cleared, or a legacy row saved without one)
    const studentKey = unitsOf(getVersionForGrading(db, A, versionId)).find((u) => u.role === "student_code")!.key;
    const answers = { ...(r.grade.answers as Answers) };
    delete answers[studentKey];
    db.update(grades).set({ answers: answers as typeof grades.$inferInsert.answers }).where(eq(grades.id, gradeId)).run();
    db.update(students).set({ code: null, codeSource: null }).where(eq(students.id, s.id)).run();
  });

  it("still appends, but warns where to fill the code in, and records the warning", async () => {
    const outcome = await appendGradeToSheet(db, gradeId, port);
    expect(outcome).toEqual({ status: "appended", sheetRow: 2, warning: MISSING_CODE_WARNING });
    expect(MISSING_CODE_WARNING).toBe("Student code missing — fill it in Admin → Students");
    expect(rows).toHaveLength(1);
    expect(rows[0][HEADER.indexOf("Code of the student to grade")]).toBe("");
    expect(db.select().from(auditLog).where(eq(auditLog.action, "grade.sheet_appended")).get()?.meta).toMatchObject({ warning: MISSING_CODE_WARNING });
  });
});
