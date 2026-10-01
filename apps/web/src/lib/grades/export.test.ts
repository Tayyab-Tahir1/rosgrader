import { beforeEach, describe, expect, it } from "vitest";
import { makeCourse, makeGrade, makeStudents, makeTask, makeUser } from "@/lib/allocation/testing/synthetic";
import type { Db } from "@/lib/db/db";
import { gradeAdjustments, scoreOverrides } from "@/lib/db/schema";
import { memoryDb, testEnv } from "@/test/helpers";
import { csvCell, scoresCsv } from "./export";

describe("scores CSV", () => {
  let db: Db;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
  });

  it("neutralises formulas and quotes separators", () => {
    expect(csvCell("=HYPERLINK(1)")).toBe(`"'=HYPERLINK(1)"`);
    expect(csvCell("-1 late")).toBe(`"'-1 late"`);
    expect(csvCell(-1)).toBe("-1");
    expect(csvCell('a, "b"')).toBe(`"a, ""b"""`);
    expect(csvCell(null)).toBe("");
  });

  it("lists computed vs final with adjustments and overrides", () => {
    const admin = makeUser(db, "admin", "Admin", "a@example.test");
    const course = makeCourse(db, 1);
    const t = makeTask(db, course.id, "Task 1", 1, null);
    const [s1, s2] = makeStudents(db, course.id, 2, 0);
    makeGrade(db, t.id, s1.id, admin.id, 8);
    db.insert(gradeAdjustments).values({ taskId: t.id, studentId: s1.id, kind: "late_penalty", points: -1, reason: "late 1 day", createdAt: new Date() }).run();
    makeGrade(db, t.id, s2.id, admin.id, 5);
    db.insert(scoreOverrides).values({ taskId: t.id, studentId: s2.id, value: 7, reason: "appeal", createdBy: admin.id, createdAt: new Date() }).run();
    const lines = scoresCsv(db, { id: admin.id, role: "admin" }, course.id).trim().split("\r\n");
    expect(lines[0]).toBe("Task,Student,Code,Grader,Rubric score,Adjustments,Adjustment reasons,Override,Override reason,Computed,Final");
    expect(lines[1]).toBe(`Task 1,Student 01,${s1.code},Admin,8,-1,"'-1 late 1 day",,,7,7`);
    expect(lines[2]).toBe(`Task 1,Student 02,${s2.code},Admin,5,,,7,appeal,5,7`);
  });
});
