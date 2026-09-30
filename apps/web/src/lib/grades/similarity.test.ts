import { beforeEach, describe, expect, it } from "vitest";
import { makeAllocation, makeAnalysis, makeCourse, makeGrade, makeStudents, makeSubmission, makeTask, makeUser } from "@/lib/allocation/testing/synthetic";
import { AccessDeniedError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { memoryDb, testEnv } from "@/test/helpers";
import { updateTaskSettings } from "./settings";
import { similarityPairs } from "./similarity";

describe("similarity pairs", () => {
  let db: Db;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
  });

  it("lists each pair once above the flag threshold, with graders, strongest first", () => {
    const admin = makeUser(db, "admin", "Admin", "a@example.test");
    const g = makeUser(db, "grader", "Grader Alpha", "g@example.test");
    const course = makeCourse(db, 1);
    const t = makeTask(db, course.id, "Task 2", 2, null);
    const [s1, s2, s3] = makeStudents(db, course.id, 3, 0);
    const a = makeSubmission(db, t.id, s1.id);
    const b = makeSubmission(db, t.id, s2.id);
    const c = makeSubmission(db, t.id, s3.id);
    makeAllocation(db, t.id, s1.id, g.id);
    makeGrade(db, t.id, s2.id, admin.id, 5);
    makeAnalysis(db, a, { pass: 1, fail: 0, needsHuman: 0 }, [{ studentId: s2.id, score: 0.82, files: ["a.py"] }, { studentId: s3.id, score: 0.4 }]);
    makeAnalysis(db, b, { pass: 1, fail: 0, needsHuman: 0 }, [{ studentId: s1.id, score: 0.85, files: ["b.py"] }]);
    makeAnalysis(db, c, { pass: 1, fail: 0, needsHuman: 0 }, [{ studentId: s1.id, score: 0.55 }]);
    const r = similarityPairs(db, { id: admin.id, role: "admin" }, t.id);
    expect(r.analysed).toBe(3);
    expect(r.pairs.map((p) => [p.a.name, p.b.name, p.score, p.level])).toEqual([
      ["Student 01", "Student 02", 0.85, "strong"],
      ["Student 01", "Student 03", 0.55, "flag"],
    ]);
    expect(r.pairs[0].a.grader).toBe("Grader Alpha");
    expect(r.pairs[0].b).toMatchObject({ grader: "Admin", graded: true });
    expect(r.pairs[0].sharedFiles.sort()).toEqual(["a.py", "b.py"]);

    updateTaskSettings(db, { id: admin.id, role: "admin" }, t.id, { similarity: { flag: 0.6, strong: 0.9 } });
    expect(similarityPairs(db, { id: admin.id, role: "admin" }, t.id).pairs.map((p) => p.level)).toEqual(["flag"]);
    expect(() => similarityPairs(db, { id: g.id, role: "grader" }, t.id)).toThrow(AccessDeniedError);
  });
});
