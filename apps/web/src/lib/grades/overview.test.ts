import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { dropStudent } from "@/lib/allocation/drops";
import { makeAllocation, makeCourse, makeGrade, makeStudents, makeSubmission, makeTask, makeUser } from "@/lib/allocation/testing/synthetic";
import { studentTimeline } from "@/lib/allocation/timeline";
import { AccessDeniedError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { allocations, gradeAdjustments, grades, scoreOverrides } from "@/lib/db/schema";
import { memoryDb, testEnv } from "@/test/helpers";
import { autoAgreement, courseOverview, graderStats } from "./overview";

const actor = (u: { id: number; role: "admin" | "grader" }) => ({ id: u.id, role: u.role });

describe("course overview", () => {
  let db: Db;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
  });

  function world() {
    const admin = makeUser(db, "admin", "Admin Bootstrap", "a@example.test");
    const g = makeUser(db, "grader", "Grader Alpha", "g@example.test");
    const course = makeCourse(db, 1);
    const t1 = makeTask(db, course.id, "Task 1", 1, new Date("2026-09-10T10:00:00Z"));
    const t2 = makeTask(db, course.id, "Task 2", 2, new Date("2026-09-17T10:00:00Z"));
    const s = makeStudents(db, course.id, 4, 0);
    return { admin, g, course, t1, t2, s };
  }

  it("fills a students × tasks matrix with status, final points, grader, late and drop badges", () => {
    const w = world();
    makeSubmission(db, w.t1.id, w.s[0].id);
    makeAllocation(db, w.t1.id, w.s[0].id, w.g.id);
    makeGrade(db, w.t1.id, w.s[0].id, w.g.id, 8);
    db.insert(gradeAdjustments).values({ taskId: w.t1.id, studentId: w.s[0].id, kind: "manual", points: 1, reason: "bonus", createdAt: new Date() }).run();
    makeSubmission(db, w.t1.id, w.s[1].id, { late: true, at: new Date("2026-09-11T10:00:00Z") });
    makeAllocation(db, w.t1.id, w.s[1].id, w.g.id);
    dropStudent(db, actor(w.g), w.t1.id, w.s[1].id, "graded before");
    makeSubmission(db, w.t1.id, w.s[2].id, { status: "draft" });
    makeSubmission(db, w.t2.id, w.s[0].id);
    makeGrade(db, w.t2.id, w.s[0].id, w.admin.id, 6);
    db.insert(scoreOverrides).values({ taskId: w.t2.id, studentId: w.s[0].id, value: 9, reason: "appeal", createdBy: w.admin.id, createdAt: new Date() }).run();

    const o = courseOverview(db, actor(w.admin), w.course.id);
    expect(o.tasks.map((t) => [t.task.title, t.submitted, t.graded, t.late])).toEqual([
      ["Task 1", 2, 1, 1],
      ["Task 2", 1, 1, 0],
    ]);
    const [r0, r1, r2] = o.rows;
    expect(r0.cells[0]).toMatchObject({ status: "graded", points: 9, adjusted: true, graderId: w.g.id });
    expect(r0.cells[1]).toMatchObject({ status: "graded", points: 9, computed: 6, overridden: true });
    expect(r1.cells[0]).toMatchObject({ status: "submitted", late: true, dropped: { by: "Grader Alpha", reason: "graded before" } });
    expect(r2.cells[0]).toMatchObject({ status: "missing", detail: "draft" });
    expect(() => courseOverview(db, actor(w.g), w.course.id)).toThrow(AccessDeniedError);
  });

  it("auto agreement = share of checker answers the grader kept", () => {
    expect(autoAgreement([])).toBeNull();
    expect(
      autoAgreement([
        { answers: { a: "Yes", b: "No", c: "Yes" }, autoAnswers: { a: "Yes", b: "Yes" } },
        { answers: { a: "Yes" }, autoAnswers: { a: "Yes", toString: "No" } },
        { answers: {}, autoAnswers: null },
      ]),
    ).toBe(0.5);
  });

  it("grader stats: assigned/graded/remaining and average minutes from open to save", () => {
    const w = world();
    const opened = new Date("2026-09-12T10:00:00Z");
    for (const st of w.s.slice(0, 3)) {
      makeSubmission(db, w.t1.id, st.id);
      makeAllocation(db, w.t1.id, st.id, w.g.id);
    }
    db.update(allocations).set({ openedAt: opened }).run();
    makeGrade(db, w.t1.id, w.s[0].id, w.g.id, 5, { at: new Date(opened.getTime() + 10 * 60_000) });
    makeGrade(db, w.t1.id, w.s[1].id, w.g.id, 5, { at: new Date(opened.getTime() + 20 * 60_000) });
    const stats = graderStats(db, actor(w.admin), w.course.id);
    expect(stats.find((x) => x.id === w.g.id)).toMatchObject({ assigned: 3, graded: 2, remaining: 1, avgMinutes: 15 });
    expect(stats.find((x) => x.id === w.admin.id)).toMatchObject({ assigned: 0, avgMinutes: null });
  });

  it("student timeline lists submission, assignment, drop, grade and adjustments in order", () => {
    const w = world();
    makeSubmission(db, w.t1.id, w.s[0].id, { at: new Date("2026-09-09T10:00:00Z") });
    makeAllocation(db, w.t1.id, w.s[0].id, w.g.id, new Date("2026-09-10T11:00:00Z"));
    dropStudent(db, actor(w.g), w.t1.id, w.s[0].id, "conflict", new Date("2026-09-10T12:00:00Z"));
    makeAllocation(db, w.t1.id, w.s[0].id, w.admin.id, new Date("2026-09-10T13:00:00Z"));
    makeGrade(db, w.t1.id, w.s[0].id, w.admin.id, 7, { at: new Date("2026-09-11T10:00:00Z") });
    db.update(grades).set({ updatedAt: new Date("2026-09-11T10:00:00Z") }).where(eq(grades.studentId, w.s[0].id)).run();
    const tl = studentTimeline(db, actor(w.admin), w.s[0].id);
    expect(tl.tasks[0].events.map((e) => e.kind)).toEqual(["submitted", "dropped", "assigned", "graded"]);
    // re-allocated afterwards: the drop stays in the history but no longer "needs reassignment"
    expect(tl.tasks[0].openDrop).toBeNull();
    expect(tl.tasks[0].events.find((e) => e.kind === "dropped")).toMatchObject({ grader: "Grader Alpha", reason: "conflict" });
    expect(tl.audit.map((a) => a.action)).toContain("allocation.drop");
    expect(() => studentTimeline(db, actor(w.g), w.s[0].id)).toThrow(AccessDeniedError);
  });
});

describe("review round 1 — overview", () => {
  it("a drop left open by an outside re-allocation is not shown once someone holds the student", () => {
    testEnv();
    const db = memoryDb();
    const admin = makeUser(db, "admin", "A", "a@example.test");
    const g = makeUser(db, "grader", "G", "g@example.test");
    const course = makeCourse(db, 1);
    const t = makeTask(db, course.id, "Task 1", 1, null);
    const [s] = makeStudents(db, course.id, 1, 0);
    makeSubmission(db, t.id, s.id);
    makeAllocation(db, t.id, s.id, g.id);
    dropStudent(db, { id: g.id, role: "grader" }, t.id, s.id, null);
    makeAllocation(db, t.id, s.id, admin.id);
    expect(courseOverview(db, { id: admin.id, role: "admin" }, course.id).rows[0].cells[0].dropped).toBeNull();
    expect(studentTimeline(db, { id: admin.id, role: "admin" }, s.id).tasks[0].openDrop).toBeNull();
  });
});
