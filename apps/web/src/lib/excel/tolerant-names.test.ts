import { beforeEach, describe, expect, it } from "vitest";
import { makeCourse, makeTask, TEST_EPOCH } from "@/lib/allocation/testing/synthetic";
import type { Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { courseStudents, students } from "@/lib/db/schema";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { planImport } from "./plan";
import { summarise } from "./summary";
import type { GradingRow, GradingWorkbook } from "./types";

/** S27: a workbook name spelled differently from Moodle (order, middle names, accents) still finds its student — unique only, flagged. */
describe("workbook student names: tolerant fallback", () => {
  let db: Db;
  let admin: Actor;
  let courseId: number;

  const student = (firstName: string, lastName: string) => {
    const s = db
      .insert(students)
      .values({ fullName: `${firstName} ${lastName}`, firstName, lastName, createdAt: TEST_EPOCH })
      .returning()
      .get();
    db.insert(courseStudents).values({ courseId, studentId: s.id, enrolledAt: TEST_EPOCH }).run();
    return s;
  };
  const row = (firstName: string, lastName: string): GradingRow => ({ firstName, lastName, packageNumber: "", submitted: true, grader: "", done: null, comments: "" });
  const plan = (...rows: GradingRow[]) => {
    const wb: GradingWorkbook = { tasks: [{ slug: "task-1", sheetName: "Task1", rows }], overview: [], warnings: [] };
    return planImport(db, admin, courseId, wb);
  };

  beforeEach(() => {
    testEnv();
    db = memoryDb();
    admin = { id: insertUser(db, "admin").id, role: "admin" };
    courseId = makeCourse(db, 4711).id;
    makeTask(db, courseId, "Task 1", 1, null);
  });

  it("matches swapped order, a missing middle name, accents, hyphens and apostrophes — and flags each one", () => {
    const tamm = student("Mari-Liis", "Tamm");
    const kask = student("Anna Maria", "Kask");
    const muller = student("Jürgen", "Müller");
    const jones = student("Kati", "Smith-Jones");
    const obrien = student("Liam", "O'Brien");
    const p = plan(row("Tamm", "Mari-Liis"), row("Anna", "Kask"), row("Muller", "Jurgen"), row("Smith Jones", "Kati"), row("OBrien", "Liam"));
    expect(p.unmatchedStudents).toEqual([]);
    expect(p.matchedStudents).toBe(5);
    expect(p.tolerantMatches).toEqual([
      { sheet: "Task1", row: 2, name: "Tamm Mari-Liis", studentId: tamm.id, student: "Mari-Liis Tamm" },
      { sheet: "Task1", row: 3, name: "Anna Kask", studentId: kask.id, student: "Anna Maria Kask" },
      { sheet: "Task1", row: 4, name: "Muller Jurgen", studentId: muller.id, student: "Jürgen Müller" },
      { sheet: "Task1", row: 5, name: "Smith Jones Kati", studentId: jones.id, student: "Kati Smith-Jones" },
      { sheet: "Task1", row: 6, name: "OBrien Liam", studentId: obrien.id, student: "Liam O'Brien" },
    ]);
    expect(summarise(p, "dry-run").tolerant).toEqual(p.tolerantMatches.map((t) => ({ sheet: t.sheet, row: t.row, name: t.name, student: t.student })));
  });

  it("a tolerant match never takes a code another student holds (even only through a package name); a free code is fine", () => {
    const tamm = student("Mari-Liis", "Tamm");
    const holder = db.insert(students).values({ fullName: "Other Person", firstName: "Other", lastName: "Person", code: "900777", codeSource: "package", createdAt: TEST_EPOCH }).returning().get();
    const taken = plan({ ...row("Tamm", "Mari-Liis"), packageNumber: "900777" });
    expect(taken.tolerantMatches).toHaveLength(1);
    expect(taken.codeReclaims).toEqual([]);
    expect(taken.codeChanges.find((c) => c.student.studentId === tamm.id)?.to ?? null).not.toBe("900777");
    expect(holder.code).toBe("900777");
    const free = plan({ ...row("Tamm", "Mari-Liis"), packageNumber: "900778" });
    expect(free.codeChanges.find((c) => c.student.studentId === tamm.id)).toMatchObject({ to: "900778" });
  });

  it("an exact match is not flagged", () => {
    student("Jürgen", "Müller");
    const p = plan(row("Jurgen", "Muller"));
    expect(p.matchedStudents).toBe(1);
    expect(p.tolerantMatches).toEqual([]);
  });

  it("two candidates → ambiguous; a single token → no match", () => {
    student("Peeter Paul", "Saar");
    student("Peeter Mart", "Saar");
    student("Liis", "Kuusk");
    const p = plan(row("Peeter", "Saar"), row("Kuusk", ""));
    expect(p.unmatchedStudents).toEqual([
      { sheet: "Task1", row: 2, name: "Peeter Saar", reason: "ambiguous" },
      { sheet: "Task1", row: 3, name: "Kuusk", reason: "not_in_course" },
    ]);
    expect(p.tolerantMatches).toEqual([]);
  });

  it("all tokens of the shorter name must be in the longer one", () => {
    student("Anna Maria", "Kask");
    expect(plan(row("Anna", "Tamm")).unmatchedStudents).toEqual([{ sheet: "Task1", row: 2, name: "Anna Tamm", reason: "not_in_course" }]);
  });
});
