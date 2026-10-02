import { beforeEach, describe, expect, it } from "vitest";
import { makeAllocation, makeAnalysis, makeCourse, makeGrade, makeStudents, makeSubmission, makeTask, makeUser } from "@/lib/allocation/testing/synthetic";
import { AccessDeniedError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { memoryDb, testEnv } from "@/test/helpers";
import { updateTaskSettings } from "./settings";
import { copyBadges, copyGroups, similarityPairs } from "./similarity";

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

describe("copy groups", () => {
  const hit = (studentId: number, score: number, sharedFiles: string[] = ["a.py"]) => ({ studentId, score, sharedFiles });

  it("joins a matching pair into one group", () => {
    const groups = copyGroups([{ studentId: 2, hits: [hit(1, 0.8)] }], 0.5);
    expect(groups).toEqual([{ id: 1, members: [1, 2], maxScore: 0.8, sharedFiles: ["a.py"] }]);
  });

  it("chains students linked through a third into one group of three", () => {
    const groups = copyGroups(
      [
        { studentId: 1, hits: [hit(2, 0.7, ["a.py"])] },
        { studentId: 2, hits: [hit(1, 0.7, ["a.py"]), hit(3, 0.9, ["b.py"])] },
        { studentId: 3, hits: [hit(2, 0.88, ["b.py"])] },
      ],
      0.5,
    );
    expect(groups).toEqual([{ id: 1, members: [1, 2, 3], maxScore: 0.9, sharedFiles: ["a.py", "b.py"] }]);
  });

  it("keeps unrelated pairs as separate groups, strongest first", () => {
    const groups = copyGroups(
      [
        { studentId: 5, hits: [hit(6, 0.6)] },
        { studentId: 1, hits: [hit(2, 0.95)] },
      ],
      0.5,
    );
    expect(groups.map((g) => [g.members, g.maxScore])).toEqual([
      [[1, 2], 0.95],
      [[5, 6], 0.6],
    ]);
  });

  it("ignores pairs below the flag threshold and students matching only themselves", () => {
    expect(copyGroups([{ studentId: 1, hits: [hit(2, 0.49), hit(1, 0.99)] }], 0.5)).toEqual([]);
  });

  it("counts a pair when only one side reaches the threshold", () => {
    const groups = copyGroups([{ studentId: 1, hits: [hit(2, 0.4)] }, { studentId: 2, hits: [hit(1, 0.55)] }], 0.5);
    expect(groups).toHaveLength(1);
    expect(groups[0].maxScore).toBe(0.55);
  });

  it("is part of the admin similarity result", () => {
    testEnv();
    const db = memoryDb();
    const admin = makeUser(db, "admin", "Admin", "a@example.test");
    const course = makeCourse(db, 1);
    const t = makeTask(db, course.id, "Task 2", 2, null);
    const [s1, s2, s3] = makeStudents(db, course.id, 3, 0);
    const subs = [s1, s2, s3].map((s) => makeSubmission(db, t.id, s.id));
    makeAnalysis(db, subs[0], { pass: 1, fail: 0, needsHuman: 0 }, [{ studentId: s2.id, score: 0.8 }, { studentId: s3.id, score: 0.75 }]);
    makeAnalysis(db, subs[1], { pass: 1, fail: 0, needsHuman: 0 }, [{ studentId: s1.id, score: 0.8 }, { studentId: s3.id, score: 0.7 }]);
    makeAnalysis(db, subs[2], { pass: 1, fail: 0, needsHuman: 0 }, [{ studentId: s1.id, score: 0.75 }, { studentId: s2.id, score: 0.7 }]);
    const { groups } = similarityPairs(db, { id: admin.id, role: "admin" }, t.id);
    expect(groups).toHaveLength(1);
    expect(groups[0].members.map((m) => m.name)).toEqual(["Student 01", "Student 02", "Student 03"]);
    expect(groups[0]).toMatchObject({ maxScore: 0.8, level: "strong" });
    // "Compare all" opens the member that itself lists the most others, with their strongest matches first
    expect(groups[0].anchor).toEqual({ studentId: s1.id, peers: [s2.id, s3.id], file: "random_walker.py" });
  });

  it("anchors a chain on the middle student, who lists both others", () => {
    testEnv();
    const db = memoryDb();
    const admin = makeUser(db, "admin", "Admin", "a@example.test");
    const course = makeCourse(db, 1);
    const t = makeTask(db, course.id, "Task 2", 2, null);
    const [s1, s2, s3] = makeStudents(db, course.id, 3, 0);
    const subs = [s1, s2, s3].map((s) => makeSubmission(db, t.id, s.id));
    const rows = { pass: 1, fail: 0, needsHuman: 0 };
    makeAnalysis(db, subs[0], rows, [{ studentId: s2.id, score: 0.6 }]);
    makeAnalysis(db, subs[1], rows, [{ studentId: s1.id, score: 0.6 }, { studentId: s3.id, score: 0.9 }]);
    makeAnalysis(db, subs[2], rows, [{ studentId: s2.id, score: 0.9 }]);
    const { groups } = similarityPairs(db, { id: admin.id, role: "admin" }, t.id);
    expect(groups[0].anchor).toMatchObject({ studentId: s2.id, peers: [s3.id, s1.id] });
  });
});

describe("copy badges for the lists", () => {
  function chain() {
    testEnv();
    const db = memoryDb();
    const admin = makeUser(db, "admin", "Admin", "a@example.test");
    const grader = makeUser(db, "grader", "Grader", "g@example.test");
    const course = makeCourse(db, 1);
    const t = makeTask(db, course.id, "Task 2", 2, null);
    const [s1, s2, s3, s4] = makeStudents(db, course.id, 4, 0);
    const subs = [s1, s2, s3, s4].map((s) => makeSubmission(db, t.id, s.id));
    const rows = { pass: 1, fail: 0, needsHuman: 0 };
    // 1 — 2 — 3 is a chain (1 and 3 never matched each other); 4 is alone
    makeAnalysis(db, subs[0], rows, [{ studentId: s2.id, score: 0.6 }]);
    makeAnalysis(db, subs[1], rows, [{ studentId: s1.id, score: 0.6 }, { studentId: s3.id, score: 0.9 }]);
    makeAnalysis(db, subs[2], rows, [{ studentId: s2.id, score: 0.9 }]);
    makeAnalysis(db, subs[3], rows, [{ studentId: s1.id, score: 0.2 }]);
    return { db, t, admin, grader, ids: [s1.id, s2.id, s3.id, s4.id] };
  }

  it("gives every member the group size; admins see all names, graders only the students that matched theirs", () => {
    const { db, t, admin, grader, ids } = chain();
    const asAdmin = copyBadges(db, { id: admin.id, role: "admin" }, t.id);
    expect(asAdmin.get(ids[0])).toMatchObject({ size: 3, strong: true, hidden: 0 });
    expect(asAdmin.get(ids[0])?.members.map((m) => m.name)).toEqual(["Student 02", "Student 03"]);
    expect(asAdmin.has(ids[3])).toBe(false);

    const asGrader = copyBadges(db, { id: grader.id, role: "grader" }, t.id);
    expect(asGrader.get(ids[0])).toMatchObject({ size: 3, hidden: 1 });
    expect(asGrader.get(ids[0])?.members.map((m) => m.name)).toEqual(["Student 02"]);
    expect(asGrader.get(ids[1])?.members.map((m) => m.name)).toEqual(["Student 01", "Student 03"]);
  });

  it("names only the students that the viewed student's own result lists (what the compare view would open)", () => {
    const { db, t, grader, ids } = chain();
    // Student 03's result lists Student 02 only, so Student 03 learns Student 02 but not Student 01
    expect(copyBadges(db, { id: grader.id, role: "grader" }, t.id).get(ids[2])?.members.map((m) => m.name)).toEqual(["Student 02"]);
    // and Student 01 does not learn Student 02's other match: 02 lists 01, but 01's own result is what counts
    expect(copyBadges(db, { id: grader.id, role: "grader" }, t.id).get(ids[0])?.members.map((m) => m.name)).toEqual(["Student 02"]);
  });

  it("refuses an inactive user", () => {
    const { db, t, grader } = chain();
    expect(() => copyBadges(db, { id: grader.id + 999, role: "grader" }, t.id)).toThrow(AccessDeniedError);
  });
});
