import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { allocationDrops, allocations, auditLog, courses, distributionRuns, submissions, users } from "@/lib/db/schema";
import { memoryDb, testEnv } from "@/test/helpers";
import { applyDistribution, loadBoard, previewDistribution, reassignStudent } from "./board";
import { dropStudent } from "./drops";
import { loadSummary } from "./distribute";
import { loadQueue } from "./queue";
import { makeAllocation, makeCourse, makeGrade, makeStudents, makeSubmission, makeTask, makeUser } from "./testing/synthetic";

const now = new Date("2026-10-01T10:00:00Z");
const DAY = 86_400_000;
const actor = (u: { id: number; role: "admin" | "grader" }) => ({ id: u.id, role: u.role });

function setup(db: Db, graderCount = 3) {
  const admin = makeUser(db, "admin", "Admin Bootstrap", "admin@example.test");
  const graders = Array.from({ length: graderCount }, (_, i) => makeUser(db, "grader", `Grader ${i + 1}`, `g${i + 1}@example.test`));
  const course = makeCourse(db, 37892);
  const t1 = makeTask(db, course.id, "Task 1", 1, new Date(now.getTime() - 14 * DAY));
  const t2 = makeTask(db, course.id, "Task 2", 2, new Date(now.getTime() - DAY));
  return { admin, graders, course, t1, t2 };
}

function distribute(db: Db, a: { id: number; role: "admin" | "grader" }, taskId: number, kind: "distribute" | "distribute_new" | "rebalance") {
  const p = previewDistribution(db, a, taskId, kind, now);
  return applyDistribution(db, a, taskId, kind, p.fingerprint, now);
}

describe("allocation board", () => {
  let db: Db;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
  });

  it("eligibility matrix: only submitted, ungraded, not-waiting students are distributed; late included", () => {
    const w = setup(db);
    const s = makeStudents(db, w.course.id, 8, 0);
    makeSubmission(db, w.t2.id, s[0].id); // submitted → eligible
    makeSubmission(db, w.t2.id, s[1].id, { status: "draft" }); // draft
    makeSubmission(db, w.t2.id, s[2].id, { status: "new" }); // new
    makeSubmission(db, w.t2.id, s[3].id, { extensionUntil: new Date(now.getTime() + 2 * DAY) }); // extension future
    makeSubmission(db, w.t2.id, s[4].id, { extensionUntil: new Date(now.getTime() - DAY) }); // extension past → eligible
    makeSubmission(db, w.t2.id, s[5].id, { late: true, at: now }); // late → eligible
    makeSubmission(db, w.t2.id, s[6].id);
    makeGrade(db, w.t2.id, s[6].id, w.graders[0].id, 5); // graded
    // s[7] has no submission

    const board = loadBoard(db, actor(w.admin), w.t2.id, now);
    expect(board.pool.map((p) => p.name).sort()).toEqual(["Student 01", "Student 05", "Student 06"]);
    expect(board.pool.find((p) => p.name === "Student 06")?.late).toBe(true);
    expect(board.waiting.map((x) => x.name)).toEqual(["Student 04"]);
    expect(board.counts).toMatchObject({ eligible: 3, draft: 1, not_submitted: 2, waiting_extension: 1, already_graded: 1 });
  });

  it("S52: extra time that ended with nothing handed in is never handed out; one already held is flagged", () => {
    const w = setup(db);
    const s = makeStudents(db, w.course.id, 5, 0);
    const ended = new Date(now.getTime() - DAY);
    makeSubmission(db, w.t2.id, s[0].id); // submitted with a file → eligible
    makeSubmission(db, w.t2.id, s[1].id, { status: "reopened", extensionUntil: ended }); // attempt reopened as extra time, nothing new
    makeSubmission(db, w.t2.id, s[2].id, { status: "new", extensionUntil: ended }); // extension granted, never submitted
    const empty = makeSubmission(db, w.t2.id, s[3].id, { extensionUntil: ended }); // "submitted" with nothing in it
    db.update(submissions).set({ files: [], hasText: false }).where(eq(submissions.id, empty.id)).run();
    makeSubmission(db, w.t2.id, s[4].id, { status: "reopened" }); // handed out before S52
    makeAllocation(db, w.t2.id, s[4].id, w.graders[0].id, now);
    const board = loadBoard(db, actor(w.admin), w.t2.id, now);
    expect(board.pool.map((p) => p.name)).toEqual(["Student 01"]);
    expect(board.counts).toMatchObject({ eligible: 1, not_submitted: 4 });
    expect(board.rows.find((r) => r.studentId === s[4].id)).toMatchObject({ state: "to-do", nothingSubmitted: true });
    const queue = loadQueue(db, actor(w.graders[0]), w.t2.id);
    expect(queue.find((r) => r.studentId === s[4].id)).toMatchObject({ nothingSubmitted: true });
    distribute(db, actor(w.admin), w.t2.id, "distribute_new");
    expect(db.select().from(allocations).all().map((a) => a.studentId).sort()).toEqual([s[0].id, s[4].id].sort());
  });

  it("Distribute splits among every active user — admins always included — and records the run", () => {
    const w = setup(db, 3);
    const s = makeStudents(db, w.course.id, 10, 0);
    for (const st of s) makeSubmission(db, w.t2.id, st.id);
    const plan = distribute(db, actor(w.admin), w.t2.id, "distribute");
    expect(plan.assignments).toHaveLength(10);
    expect(loadSummary(plan.loads)).toBe("3 · 3 · 2 · 2");
    expect(plan.loads.get(w.admin.id)).toBeGreaterThan(0);
    expect(db.select().from(distributionRuns).all()).toHaveLength(1);
    expect(db.select().from(auditLog).where(eq(auditLog.action, "allocation.distribute")).all()).toHaveLength(1);
    // Distribute is one-off; afterwards only "Distribute new"
    expect(() => previewDistribution(db, actor(w.admin), w.t2.id, "distribute", now)).toThrow(DomainError);
  });

  it("inactive users are not in the pool", () => {
    const w = setup(db, 2);
    db.update(users).set({ active: false }).where(eq(users.id, w.graders[1].id)).run();
    const s = makeStudents(db, w.course.id, 4, 0);
    for (const st of s) makeSubmission(db, w.t2.id, st.id);
    const plan = distribute(db, actor(w.admin), w.t2.id, "distribute");
    expect([...plan.loads.keys()].sort()).toEqual([w.admin.id, w.graders[0].id].sort());
  });

  it("Distribute new assigns only later arrivals and is idempotent", () => {
    const w = setup(db, 1);
    const s = makeStudents(db, w.course.id, 6, 0);
    for (const st of s.slice(0, 4)) makeSubmission(db, w.t2.id, st.id);
    distribute(db, actor(w.admin), w.t2.id, "distribute");
    makeSubmission(db, w.t2.id, s[4].id, { late: true });
    makeSubmission(db, w.t2.id, s[5].id);
    const plan = distribute(db, actor(w.admin), w.t2.id, "distribute_new");
    expect(plan.assignments.map((a) => a.studentId).sort()).toEqual([s[4].id, s[5].id]);
    expect(db.select().from(allocations).all()).toHaveLength(6);
    expect(previewDistribution(db, actor(w.admin), w.t2.id, "distribute_new", now).plan.assignments).toEqual([]);
    expect(() => distribute(db, actor(w.admin), w.t2.id, "distribute_new")).toThrow(/Nobody to assign/);
  });

  it("minimises repeat pairs using earlier tasks of the course", () => {
    const w = setup(db, 1); // admin + 1 grader
    const s = makeStudents(db, w.course.id, 4, 0);
    // Task 1: grader graded s0, s1; admin graded s2, s3
    makeGrade(db, w.t1.id, s[0].id, w.graders[0].id, 5);
    makeGrade(db, w.t1.id, s[1].id, w.graders[0].id, 5);
    makeGrade(db, w.t1.id, s[2].id, w.admin.id, 5);
    makeGrade(db, w.t1.id, s[3].id, w.admin.id, 5);
    for (const st of s) makeSubmission(db, w.t2.id, st.id);
    const plan = distribute(db, actor(w.admin), w.t2.id, "distribute");
    expect(plan.repeats).toBe(0);
    const byStudent = new Map(plan.assignments.map((a) => [a.studentId, a.graderId]));
    expect(byStudent.get(s[0].id)).toBe(w.admin.id);
    expect(byStudent.get(s[2].id)).toBe(w.graders[0].id);
  });

  it("the +1 rotates across tasks: 25 students / 4 people → 7·6·6·6, then someone else gets 7", () => {
    const w = setup(db, 3);
    const t3 = makeTask(db, w.course.id, "Task 3.1", 3, now);
    const s = makeStudents(db, w.course.id, 25, 0);
    for (const st of s) {
      makeSubmission(db, w.t2.id, st.id);
      makeSubmission(db, t3.id, st.id);
    }
    const first = distribute(db, actor(w.admin), w.t2.id, "distribute");
    expect(loadSummary(first.loads)).toBe("7 · 6 · 6 · 6");
    const second = distribute(db, actor(w.admin), t3.id, "distribute");
    expect(loadSummary(second.loads)).toBe("7 · 6 · 6 · 6");
    expect(second.extras).not.toEqual(first.extras);
  });

  it("a dropped student shows in the pool with who/why; Rebalance gives it to an under-loaded grader, never back", () => {
    const w = setup(db, 2); // admin + 2 graders
    const s = makeStudents(db, w.course.id, 9, 0);
    for (const st of s) makeSubmission(db, w.t2.id, st.id);
    distribute(db, actor(w.admin), w.t2.id, "distribute"); // 3 · 3 · 3
    const g1 = w.graders[0];
    const mine = db.select().from(allocations).where(eq(allocations.graderId, g1.id)).all();
    dropStudent(db, actor(g1), w.t2.id, mine[0].studentId, "graded before", now);
    dropStudent(db, actor(g1), w.t2.id, mine[1].studentId, null, now);
    const board = loadBoard(db, actor(w.admin), w.t2.id, now);
    const dropped = board.pool.filter((p) => p.kind === "dropped");
    expect(dropped).toHaveLength(2);
    expect(dropped[0].drop).toMatchObject({ graderName: "Grader 1" });
    expect(board.graders.find((g) => g.id === g1.id)).toMatchObject({ load: 1, target: 3 });

    const plan = distribute(db, actor(w.admin), w.t2.id, "rebalance");
    expect(plan.assignments.every((a) => a.graderId !== g1.id)).toBe(true);
    expect(plan.assignments).toHaveLength(2);
    expect(db.select().from(allocationDrops).all().every((d) => d.resolvedAt !== null)).toBe(true);
    expect(loadBoard(db, actor(w.admin), w.t2.id, now).pool).toEqual([]);
  });

  it("reassign: suggests nothing forcibly, but a repeat pair needs confirmation (recorded) and resolves the drop", () => {
    const w = setup(db, 1);
    const [a] = makeStudents(db, w.course.id, 1, 0);
    makeSubmission(db, w.t2.id, a.id);
    makeGrade(db, w.t1.id, a.id, w.graders[0].id, 5);
    makeAllocation(db, w.t2.id, a.id, w.admin.id);
    dropStudent(db, actor(w.admin), w.t2.id, a.id, null, now);
    expect(() => reassignStudent(db, actor(w.admin), w.t2.id, a.id, w.graders[0].id, {}, now)).toThrow(/confirm/);
    reassignStudent(db, actor(w.admin), w.t2.id, a.id, w.graders[0].id, { confirmRotation: true }, now);
    expect(db.select().from(allocations).get()).toMatchObject({ graderId: w.graders[0].id, overrideConfirmed: true });
    expect(db.select().from(allocationDrops).get()?.resolvedTo).toBe(w.graders[0].id);
    // an admin can take a student themselves
    reassignStudent(db, actor(w.admin), w.t2.id, a.id, w.admin.id, {}, now);
    expect(db.select().from(allocations).get()?.graderId).toBe(w.admin.id);
  });

  it("stale previews, graders and archived courses are refused", () => {
    const w = setup(db, 1);
    const s = makeStudents(db, w.course.id, 3, 0);
    for (const st of s) makeSubmission(db, w.t2.id, st.id);
    const p = previewDistribution(db, actor(w.admin), w.t2.id, "distribute", now);
    makeSubmission(db, w.t2.id, makeStudents(db, w.course.id, 1, 100)[0].id);
    expect(() => applyDistribution(db, actor(w.admin), w.t2.id, "distribute", p.fingerprint, now)).toThrow(/changed since the preview/);
    expect(() => loadBoard(db, actor(w.graders[0]), w.t2.id, now)).toThrow(AccessDeniedError);
    expect(() => reassignStudent(db, actor(w.graders[0]), w.t2.id, s[0].id, w.graders[0].id)).toThrow(AccessDeniedError);
    db.update(courses).set({ status: "archived" }).run();
    const fresh = previewDistribution(db, actor(w.admin), w.t2.id, "distribute", now);
    expect(() => applyDistribution(db, actor(w.admin), w.t2.id, "distribute", fresh.fingerprint, now)).toThrow(/archived/);
  });
});

describe("review round 1 — allocation", () => {
  let db: Db;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
  });

  it("a second drop of the same student (after an outside re-allocation) does not crash; the old drop is closed", () => {
    const w = setup(db, 2);
    const [a] = makeStudents(db, w.course.id, 1, 0);
    makeSubmission(db, w.t2.id, a.id);
    makeAllocation(db, w.t2.id, a.id, w.graders[0].id);
    dropStudent(db, actor(w.graders[0]), w.t2.id, a.id, "x", now);
    // e.g. the Excel import re-allocates without resolving the drop
    makeAllocation(db, w.t2.id, a.id, w.graders[1].id);
    expect(() => dropStudent(db, actor(w.graders[1]), w.t2.id, a.id, "y", now)).not.toThrow();
    const open = db.select().from(allocationDrops).all().filter((d) => d.resolvedAt === null);
    expect(open.map((d) => d.reason)).toEqual(["y"]);
  });

  it("graded students cannot be dropped (not even by admins) and never re-enter the pool", () => {
    const w = setup(db, 1);
    const [a, b] = makeStudents(db, w.course.id, 2, 0);
    makeSubmission(db, w.t2.id, a.id);
    makeSubmission(db, w.t2.id, b.id);
    makeAllocation(db, w.t2.id, a.id, w.admin.id);
    makeGrade(db, w.t2.id, a.id, w.admin.id, 5);
    expect(() => dropStudent(db, actor(w.admin), w.t2.id, a.id, null, now)).toThrow(/graded/);
    // a drop recorded before the student got graded elsewhere is filtered out of the pool
    makeAllocation(db, w.t2.id, b.id, w.graders[0].id);
    dropStudent(db, actor(w.graders[0]), w.t2.id, b.id, null, now);
    makeGrade(db, w.t2.id, b.id, w.admin.id, 5);
    expect(loadBoard(db, actor(w.admin), w.t2.id, now).pool).toEqual([]);
  });

  it("records who actually holds the +1 after Distribute new, and rotates from the latest record", () => {
    const w = setup(db, 4); // 5 people
    const t3 = makeTask(db, w.course.id, "Task 3.1", 3, now);
    const s = makeStudents(db, w.course.id, 28, 0);
    for (const st of s.slice(0, 27)) makeSubmission(db, w.t2.id, st.id);
    const first = distribute(db, actor(w.admin), w.t2.id, "distribute"); // 6·6·5·5·5
    expect(loadSummary(first.loads)).toBe("6 · 6 · 5 · 5 · 5");
    makeSubmission(db, w.t2.id, s[27].id);
    const second = distribute(db, actor(w.admin), w.t2.id, "distribute_new"); // 6·6·6·5·5
    const holders = [...second.loads].filter(([, n]) => n === 6).map(([g]) => g).sort();
    const runs = db.select().from(distributionRuns).all();
    expect([...runs.at(-1)!.extraGraderIds].sort()).toEqual(holders);
    for (const st of s) makeSubmission(db, t3.id, st.id);
    const next = distribute(db, actor(w.admin), t3.id, "distribute"); // 28 / 5 → 3 get +1: both non-holders first
    const others = [...second.loads.keys()].filter((g) => !holders.includes(g));
    expect(others.every((g) => next.extras.includes(g))).toBe(true);
    expect(next.extras.filter((g) => holders.includes(g))).toHaveLength(1);
  });

  it("students of a deactivated grader wait in the pool and Rebalance moves them", () => {
    const w = setup(db, 2);
    const s = makeStudents(db, w.course.id, 3, 0);
    for (const st of s) makeSubmission(db, w.t2.id, st.id);
    distribute(db, actor(w.admin), w.t2.id, "distribute");
    const gone = w.graders[1];
    db.update(users).set({ active: false }).where(eq(users.id, gone.id)).run();
    const board = loadBoard(db, actor(w.admin), w.t2.id, now);
    const orphan = board.pool.filter((p) => p.kind === "orphaned");
    expect(orphan).toHaveLength(1);
    expect(board.graders.reduce((n, g) => n + g.target, 0)).toBe(3);
    distribute(db, actor(w.admin), w.t2.id, "rebalance");
    expect(db.select().from(allocations).all().every((a) => a.graderId !== gone.id)).toBe(true);
    expect(db.select().from(allocations).all()).toHaveLength(3);
  });

  it("reassign refuses students outside the task's course", () => {
    const w = setup(db, 1);
    const other = makeCourse(db, 999, "Other");
    const [stranger] = makeStudents(db, other.id, 1, 500);
    expect(() => reassignStudent(db, actor(w.admin), w.t2.id, stranger.id, w.admin.id)).toThrow(/not in this course/);
  });
});
