import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { allocations, auditLog, courses, distributionRuns, grades, mailOutbox, notifications, tasks } from "@/lib/db/schema";
import { memoryDb, testEnv } from "@/test/helpers";
import { autoDistributeCourse, autoDistributeTask, busyGraders, deadlineSlot, evenOutTask, expectedSubmissions, holdsBack, runDistributionChecks, setAutoDistribute, waitingForDistribution } from "./auto";
import { loadBoard, previewDistribution, reassignStudent } from "./board";
import { dropStudent } from "./drops";
import { makeAllocation, makeCourse, makeGrade, makeStudents, makeSubmission, makeTask, makeUser } from "./testing/synthetic";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// Tuesday 2026-10-06 21:00 Tallinn (UTC+3)
const due = new Date("2026-10-06T18:00:00Z");
const before = new Date(due.getTime() - 2 * DAY);
const actor = (u: { id: number; role: "admin" | "grader" }) => ({ id: u.id, role: u.role });

function setup(db: Db, graderCount = 2) {
  const admin = makeUser(db, "admin", "Admin Bootstrap", "admin@example.test");
  const graders = Array.from({ length: graderCount }, (_, i) => makeUser(db, "grader", `Grader ${i + 1}`, `g${i + 1}@example.test`));
  const course = makeCourse(db, 37892);
  const t1 = makeTask(db, course.id, "Task 1", 1, new Date(due.getTime() - 14 * DAY));
  const t2 = makeTask(db, course.id, "Task 2", 2, due);
  return { admin, graders, course, t1, t2 };
}

const turnOn = (db: Db, w: ReturnType<typeof setup>) => setAutoDistribute(db, actor(w.admin), w.course.id, true, before);
const allocOf = (db: Db, taskId: number) => db.select().from(allocations).where(eq(allocations.taskId, taskId)).all();
const notesOf = (db: Db, kind: "assigned" | "distribution" | "unassigned") => db.select().from(notifications).where(eq(notifications.kind, kind)).all();
const mails = (db: Db, template: string) => db.select().from(mailOutbox).where(eq(mailOutbox.template, template)).all();

describe("automatic distribution (S37)", () => {
  let db: Db;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
  });

  it("is off by default: nothing is handed out, and the course stays fully manual", () => {
    const w = setup(db);
    const [s] = makeStudents(db, w.course.id, 1, 0);
    makeSubmission(db, w.t2.id, s.id, { at: before });
    expect(db.select({ on: courses.autoDistribute }).from(courses).get()?.on).toBe(false);
    expect(runDistributionChecks(db, before).assigned).toBe(0);
    expect(allocOf(db, w.t2.id)).toHaveLength(0);
  });

  it("hands out each submission as it arrives, before the deadline, as an automatic run", () => {
    const w = setup(db);
    turnOn(db, w);
    const s = makeStudents(db, w.course.id, 3, 0);
    makeSubmission(db, w.t2.id, s[0].id, { at: before });
    expect(runDistributionChecks(db, before).assigned).toBe(1);
    makeSubmission(db, w.t2.id, s[1].id, { at: before });
    makeSubmission(db, w.t2.id, s[2].id, { at: before });
    expect(runDistributionChecks(db, new Date(before.getTime() + HOUR)).assigned).toBe(2);
    // a pass with nothing new writes nothing
    expect(runDistributionChecks(db, new Date(before.getTime() + 2 * HOUR)).assigned).toBe(0);

    expect(new Set(allocOf(db, w.t2.id).map((a) => a.graderId)).size).toBe(3);
    const runs = db.select().from(distributionRuns).where(eq(distributionRuns.taskId, w.t2.id)).all();
    expect(runs.map((r) => [r.kind, r.automatic, r.createdBy])).toEqual([
      ["distribute", true, w.admin.id],
      ["distribute_new", true, w.admin.id],
    ]);
    const audits = db.select().from(auditLog).where(eq(auditLog.target, `task:${w.t2.id}`)).all();
    expect(audits.map((a) => (a.meta as { automatic?: boolean }).automatic)).toEqual([true, true]);
    // the manual "Distribute" is gone once the task was handed out; "Distribute new" stays
    expect(() => previewDistribution(db, actor(w.admin), w.t2.id, "distribute", before)).toThrow(DomainError);
  });

  it("a lone arrival skips the grader who had the student on the previous task", () => {
    const w = setup(db, 1);
    turnOn(db, w);
    const s = makeStudents(db, w.course.id, 3, 0);
    // task 1: grader 1 graded student 1; task 2 already has one student each
    makeSubmission(db, w.t1.id, s[0].id, { at: before });
    makeAllocation(db, w.t1.id, s[0].id, w.graders[0].id);
    makeGrade(db, w.t1.id, s[0].id, w.graders[0].id, 5);
    for (const [i, g] of [[1, w.admin.id], [2, w.graders[0].id]] as const) {
      makeSubmission(db, w.t2.id, s[i].id, { at: before });
      makeAllocation(db, w.t2.id, s[i].id, g);
    }
    makeSubmission(db, w.t2.id, s[0].id, { at: before });
    expect(autoDistributeTask(db, w.t2.id, before)?.assignments).toEqual([{ studentId: s[0].id, graderId: w.admin.id, repeat: false, level: null }]);
  });

  it("S46: a lone arrival skips the grader who holds the student on the previous task, graded or not", () => {
    const w = setup(db, 1);
    turnOn(db, w);
    const s = makeStudents(db, w.course.id, 6, 0);
    // task 1: grader 1 holds student 1 (not graded yet); the admin holds two others, so grader 1 is first for the +1
    for (const i of [0, 3, 4, 5]) makeSubmission(db, w.t1.id, s[i].id, { at: before });
    makeAllocation(db, w.t1.id, s[0].id, w.graders[0].id);
    makeAllocation(db, w.t1.id, s[3].id, w.admin.id);
    makeAllocation(db, w.t1.id, s[4].id, w.admin.id);
    for (const [i, g] of [[1, w.admin.id], [2, w.graders[0].id]] as const) {
      makeSubmission(db, w.t2.id, s[i].id, { at: before });
      makeAllocation(db, w.t2.id, s[i].id, g);
    }
    makeSubmission(db, w.t2.id, s[0].id, { at: before });
    expect(autoDistributeTask(db, w.t2.id, before)?.assignments).toEqual([{ studentId: s[0].id, graderId: w.admin.id, repeat: false, level: null }]);
  });

  it("S46: before the deadline a student whose only free grader held them on the previous task waits", () => {
    const w = setup(db, 1);
    turnOn(db, w);
    const s = makeStudents(db, w.course.id, 3, 0);
    // expected 3 (task 1's count): caps 1 · 2 — the admin (more students this course) is full, grader 1 held student 1 on task 1
    for (const st of s) makeSubmission(db, w.t1.id, st.id, { at: before });
    makeAllocation(db, w.t1.id, s[0].id, w.graders[0].id);
    makeAllocation(db, w.t1.id, s[2].id, w.admin.id);
    makeSubmission(db, w.t2.id, s[1].id, { at: before });
    makeAllocation(db, w.t2.id, s[1].id, w.admin.id);
    makeSubmission(db, w.t2.id, s[0].id, { at: before });
    expect(autoDistributeTask(db, w.t2.id, before)).toBeNull();
    expect(allocOf(db, w.t2.id).map((a) => a.studentId)).toEqual([s[1].id]);
  });

  it("S46: one pass handles the course's tasks in order, so the later task sees the earlier one's new allocations", () => {
    const admin = makeUser(db, "admin", "Admin Bootstrap", "admin@example.test");
    const grader = makeUser(db, "grader", "Grader 1", "g1@example.test");
    const course = makeCourse(db, 37893);
    // created out of order: Task 4.2 has the lower id
    const t42 = makeTask(db, course.id, "Task 4.2", 2, due);
    const t41 = makeTask(db, course.id, "Task 4.1", 1, due);
    setAutoDistribute(db, actor(admin), course.id, true, before);
    const s = makeStudents(db, course.id, 2, 0);
    // task 4.1: the admin already holds student 2, so student 1 goes to the grader there
    makeSubmission(db, t41.id, s[1].id, { at: before });
    makeAllocation(db, t41.id, s[1].id, admin.id);
    makeSubmission(db, t41.id, s[0].id, { at: before });
    makeSubmission(db, t42.id, s[0].id, { at: before });
    runDistributionChecks(db, new Date(due.getTime() + HOUR));
    const holder = (taskId: number) => allocOf(db, taskId).find((a) => a.studentId === s[0].id)?.graderId;
    expect(holder(t41.id)).toBe(grader.id);
    expect(holder(t42.id)).toBe(admin.id);
  });

  it("leaves dropped students to the admins", () => {
    const w = setup(db);
    const s = makeStudents(db, w.course.id, 1, 0);
    makeSubmission(db, w.t2.id, s[0].id, { at: before });
    makeAllocation(db, w.t2.id, s[0].id, w.graders[0].id);
    dropStudent(db, actor(w.graders[0]), w.t2.id, s[0].id, "conflict of interest", before);
    turnOn(db, w);
    expect(runDistributionChecks(db, before).assigned).toBe(0);
    expect(loadBoard(db, actor(w.admin), w.t2.id, before).pool.map((p) => p.kind)).toEqual(["dropped"]);
  });

  it("keeps one notification per grader, task and day with the day's total (unread again), and emails once a day", () => {
    const w = setup(db);
    turnOn(db, w);
    const s = makeStudents(db, w.course.id, 6, 0);
    // three arrivals → one each; then three more the same day → one each again
    for (const round of [0, 1]) {
      for (let i = 0; i < 3; i++) makeSubmission(db, w.t2.id, s[round * 3 + i].id, { at: before });
      runDistributionChecks(db, new Date(before.getTime() + round * HOUR));
      if (round === 0) db.update(notifications).set({ readAt: before }).run();
    }
    const notes = notesOf(db, "assigned");
    expect(notes).toHaveLength(3);
    expect(notes.map((n) => [n.payload.title, n.payload.body, n.readAt])).toEqual(
      Array(3).fill(["2 new students in Task 2", "2 students assigned to you automatically today.", null]),
    );
    expect(notes[0].createdAt).toEqual(new Date(before.getTime() + HOUR));
    expect(mails(db, "students_assigned")).toHaveLength(3);
    // the next day mails again
    makeSubmission(db, w.t2.id, makeStudents(db, w.course.id, 1, 50)[0].id, { at: before });
    runDistributionChecks(db, new Date(before.getTime() + DAY));
    expect(mails(db, "students_assigned")).toHaveLength(4);
  });

  it("an hour after the deadline, admins get one summary (automatic mode)", () => {
    const w = setup(db);
    const second = makeUser(db, "admin", "Second Admin", "admin2@example.test");
    turnOn(db, w);
    const s = makeStudents(db, w.course.id, 2, 0);
    makeSubmission(db, w.t2.id, s[0].id, { at: before });
    makeSubmission(db, w.t2.id, s[1].id, { at: before, extensionUntil: new Date(due.getTime() + 3 * DAY) });
    runDistributionChecks(db, new Date(due.getTime() + 30 * 60_000));
    expect(notesOf(db, "distribution")).toHaveLength(0);
    for (const at of [due.getTime() + HOUR, due.getTime() + 2 * HOUR, due.getTime() + 2 * DAY]) runDistributionChecks(db, new Date(at));
    const notes = notesOf(db, "distribution");
    expect(notes.map((n) => n.userId).sort()).toEqual([w.admin.id, second.id].sort());
    expect(notes[0].payload.title).toBe("Task 2: deadline passed");
    expect(notes[0].payload.body).toContain("1 student handed out");
    expect(notes[0].payload.body).toContain("1 student still on an extension");
    expect(mails(db, "distribution_status")).toHaveLength(2);
  });

  it("with it off, admins are reminded an hour after the deadline, then each morning for a week while work waits", () => {
    const w = setup(db);
    const [s] = makeStudents(db, w.course.id, 1, 0);
    makeSubmission(db, w.t2.id, s.id, { at: before });
    const at = (ms: number) => runDistributionChecks(db, new Date(due.getTime() + ms));
    at(HOUR); // 22:00 Tallinn, deadline day
    at(2 * HOUR);
    at(8 * HOUR); // 05:00 next day: not yet
    expect(notesOf(db, "distribution")).toHaveLength(1);
    at(11 * HOUR); // 08:00 next day
    at(12 * HOUR);
    expect(notesOf(db, "distribution")).toHaveLength(2);
    expect(notesOf(db, "distribution")[0].payload.title).toBe("Task 2: 1 submission to distribute");
    at(8 * DAY); // more than a week later: quiet
    expect(notesOf(db, "distribution")).toHaveLength(2);
  });

  it("with it off and nothing waiting, nobody is reminded", () => {
    const w = setup(db);
    const [s] = makeStudents(db, w.course.id, 1, 0);
    makeSubmission(db, w.t2.id, s.id, { at: before });
    makeAllocation(db, w.t2.id, s.id, w.graders[0].id);
    runDistributionChecks(db, new Date(due.getTime() + HOUR));
    expect(notesOf(db, "distribution")).toHaveLength(0);
  });

  it("leaves work arriving after grading closed (grade-by date passed) to the admins", () => {
    const w = setup(db);
    turnOn(db, w);
    const [s] = makeStudents(db, w.course.id, 1, 0);
    makeSubmission(db, w.t2.id, s.id, { at: due, late: true });
    // Task 2's grade-by date: 7 days after the due date, end of day
    expect(runDistributionChecks(db, new Date(due.getTime() + 9 * DAY)).assigned).toBe(0);
    expect(runDistributionChecks(db, new Date(due.getTime() + 2 * DAY)).assigned).toBe(1);
  });

  it("sends the automatic summary later in the week when the first hours were missed", () => {
    const w = setup(db);
    turnOn(db, w);
    const [s] = makeStudents(db, w.course.id, 1, 0);
    makeSubmission(db, w.t2.id, s.id, { at: before });
    runDistributionChecks(db, new Date(due.getTime() + 3 * DAY));
    runDistributionChecks(db, new Date(due.getTime() + 4 * DAY));
    expect(notesOf(db, "distribution")).toHaveLength(1);
  });

  it("does nothing for an archived course", () => {
    const w = setup(db);
    turnOn(db, w);
    db.update(courses).set({ status: "archived" }).where(eq(courses.id, w.course.id)).run();
    const [s] = makeStudents(db, w.course.id, 1, 0);
    makeSubmission(db, w.t2.id, s.id, { at: before });
    expect(runDistributionChecks(db, new Date(due.getTime() + HOUR))).toEqual({ assigned: 0, moved: 0, messages: 0 });
  });
});

describe("before the deadline: expected share and busy graders (S38)", () => {
  let db: Db;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
  });

  /**
   * The user's example: 8 graders (the admin + 7), 51 students submitted Task 1, whose grade-by date is still open.
   * Graders 1–6 still hold 3 ungraded Task 1 students each (busy: more than 2); the admin and grader 7 graded theirs.
   */
  function course(opts: { busy?: number } = {}) {
    const admin = makeUser(db, "admin", "Admin Bootstrap", "admin@example.test");
    const graders = Array.from({ length: 7 }, (_, i) => makeUser(db, "grader", `Grader ${i + 1}`, `g${i + 1}@example.test`));
    const all = [admin, ...graders];
    const c = makeCourse(db, 37892);
    const t1 = makeTask(db, c.id, "Task 1", 1, new Date(due.getTime() - 14 * DAY));
    db.update(tasks).set({ gradeByAt: new Date(due.getTime() + DAY) }).where(eq(tasks.id, t1.id)).run();
    const t2 = makeTask(db, c.id, "Task 2", 2, due);
    setAutoDistribute(db, actor(admin), c.id, true, before);
    const s = makeStudents(db, c.id, 70, 0);
    for (let i = 0; i < 51; i++) makeSubmission(db, t1.id, s[i].id, { at: before });
    const busyCount = opts.busy ?? 6;
    all.forEach((g, k) => {
      for (const i of [3 * k, 3 * k + 1, 3 * k + 2]) {
        makeAllocation(db, t1.id, s[i].id, g.id);
        // graders 1..busyCount (k = 1..) keep their Task 1 students ungraded; the rest graded theirs
        if (k === 0 || k > busyCount) makeGrade(db, t1.id, s[i].id, g.id, 5);
      }
    });
    return { admin, graders, all, c, t1, t2, s };
  }
  const submit = (w: ReturnType<typeof course>, n: number, at = before) => {
    for (let i = 0; i < n; i++) makeSubmission(db, w.t2.id, w.s[i].id, { at });
  };
  const loadsOf = (w: ReturnType<typeof course>) => w.all.map((g) => allocOf(db, w.t2.id).filter((a) => a.graderId === g.id).length);

  it("expects the course's usual number (the average of earlier tasks; the roster on the first task)", () => {
    const w = course();
    expect(expectedSubmissions(db, w.t2.id)).toBe(51);
    expect(expectedSubmissions(db, w.t1.id)).toBe(70);
    // a later task averages Task 1 (51) and Task 2 (40), rounded; a task nobody submitted and a draft do not count
    submit(w, 40);
    makeSubmission(db, w.t2.id, w.s[65].id, { at: before, status: "draft" });
    makeTask(db, w.c.id, "Task 5", 3, due);
    const t3 = makeTask(db, w.c.id, "Task 6", 4, new Date(due.getTime() + 7 * DAY));
    expect(expectedSubmissions(db, t3.id)).toBe(46);
  });

  it("holds back before the deadline (or without one), not from the deadline on", () => {
    expect(holdsBack({ dueAt: due }, new Date(due.getTime() - 1))).toBe(true);
    expect(holdsBack({ dueAt: due }, due)).toBe(false);
    expect(holdsBack({ dueAt: null }, due)).toBe(true);
  });

  it("a task without a deadline still goes to free graders (up to their share)", () => {
    const w = course({ busy: 0 });
    db.update(tasks).set({ dueAt: null }).where(eq(tasks.id, w.t2.id)).run();
    submit(w, 10);
    expect(autoDistributeTask(db, w.t2.id, before)?.assignments).toHaveLength(10);
  });

  it("40 arrivals with 6 graders busy: the 2 free graders fill up to their share (6 or 7) and the rest waits", () => {
    const w = course();
    expect([...busyGraders(db, w.t2.id, before)].sort()).toEqual(w.graders.slice(0, 6).map((g) => g.id).sort());
    submit(w, 40);
    const plan = autoDistributeTask(db, w.t2.id, before)!;
    const [adminLoad, ...rest] = loadsOf(w);
    expect([adminLoad, rest[6]].every((n) => n === 6 || n === 7)).toBe(true);
    expect(rest.slice(0, 6)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(plan.deferred).toHaveLength(6);
    expect(loadBoard(db, actor(w.admin), w.t2.id, before).pool.filter((p) => p.kind === "new")).toHaveLength(40 - adminLoad - rest[6]);
    // nothing more for the free graders on the next pass: they are at their share
    expect(autoDistributeTask(db, w.t2.id, new Date(before.getTime() + HOUR))).toBeNull();
  });

  it("a grader who finishes the earlier queue fills up to their share too", () => {
    const w = course();
    submit(w, 40);
    autoDistributeTask(db, w.t2.id, before);
    // down to 2 ungraded: no longer busy
    makeGrade(db, w.t1.id, w.s[3].id, w.graders[0].id, 5);
    autoDistributeTask(db, w.t2.id, before);
    expect([6, 7]).toContain(loadsOf(w)[1]);
    expect(loadsOf(w).slice(2, 7)).toEqual([0, 0, 0, 0, 0]);
  });

  it("once the earlier task's grade-by date passes, everyone fills up to their share", () => {
    const w = course();
    submit(w, 40);
    autoDistributeTask(db, w.t2.id, before);
    const later = new Date(due.getTime() + 2 * HOUR - DAY); // before Task 2's deadline…
    db.update(tasks).set({ gradeByAt: new Date(later.getTime() - HOUR) }).where(eq(tasks.id, w.t1.id)).run(); // …after Task 1's grade-by
    autoDistributeTask(db, w.t2.id, later);
    const loads = loadsOf(w);
    expect(loads.reduce((a, b) => a + b, 0)).toBe(40);
    expect(Math.max(...loads)).toBeLessThanOrEqual(7);
    // the formerly busy graders took the waiting work
    expect(loads.slice(1, 7).reduce((a, b) => a + b, 0)).toBe(40 - loads[0] - loads[7]);
    expect(Math.min(...loads.slice(1, 7))).toBeGreaterThanOrEqual(4);
  });

  it("at the deadline everything waiting goes to everyone, busy or not", () => {
    const w = course();
    submit(w, 40);
    autoDistributeTask(db, w.t2.id, before);
    autoDistributeTask(db, w.t2.id, due);
    const loads = loadsOf(w);
    expect(loads.reduce((a, b) => a + b, 0)).toBe(40);
    // 40 over 8 is 5 each: the free graders keep their 6–7, the six others share the rest evenly
    expect(Math.max(...loads.slice(1, 7)) - Math.min(...loads.slice(1, 7))).toBeLessThanOrEqual(1);
    expect(Math.min(...loads.slice(1, 7))).toBeGreaterThanOrEqual(4);
  });

  it("with everyone busy, early arrivals wait for the deadline", () => {
    const w = course({ busy: 7 });
    for (const i of [60, 61, 62]) {
      makeAllocation(db, w.t1.id, w.s[i].id, w.admin.id);
      makeSubmission(db, w.t1.id, w.s[i].id, { at: before });
    }
    submit(w, 5);
    expect(autoDistributeTask(db, w.t2.id, before)).toBeNull();
    expect(autoDistributeTask(db, w.t2.id, due)?.assignments).toHaveLength(5);
  });

  it("more arrivals than expected raise the share (nobody waits for nothing)", () => {
    const w = course({ busy: 0 });
    submit(w, 60);
    autoDistributeTask(db, w.t2.id, before);
    const loads = loadsOf(w);
    expect(loads.reduce((a, b) => a + b, 0)).toBe(60);
    expect(Math.max(...loads) - Math.min(...loads)).toBeLessThanOrEqual(1);
  });

  it("a returned grade keeps its grader busy; an earlier task's grade-by date ends it", () => {
    const w = course({ busy: 0 });
    db.update(grades).set({ reviewStatus: "returned" }).where(eq(grades.graderId, w.graders[0].id)).run();
    expect([...busyGraders(db, w.t2.id, before)]).toEqual([w.graders[0].id]);
    expect(busyGraders(db, w.t2.id, new Date(due.getTime() + 2 * DAY)).size).toBe(0);
  });

  it("manual Distribute ignores all of this: everyone gets their share of what is there", () => {
    const w = course();
    submit(w, 16);
    const plan = previewDistribution(db, actor(w.admin), w.t2.id, "distribute", before).plan;
    expect([...plan.loads.values()]).toEqual(Array(8).fill(2));
  });

  it("busy means more than 2 ungraded students left: 2 is not busy, 3 is", () => {
    const w = course({ busy: 1 });
    expect([...busyGraders(db, w.t2.id, before)]).toEqual([w.graders[0].id]);
    makeGrade(db, w.t1.id, w.s[3].id, w.graders[0].id, 5);
    expect(busyGraders(db, w.t2.id, before).size).toBe(0);
  });

  describe("evening out after the deadline", () => {
    const opened = (w: ReturnType<typeof course>, graderId: number) =>
      db.update(allocations).set({ openedAt: before }).where(and(eq(allocations.taskId, w.t2.id), eq(allocations.graderId, graderId))).run();

    it("fewer submitted than expected: unopened students move from the early graders, so the split ends even", () => {
      const w = course();
      submit(w, 30);
      autoDistributeTask(db, w.t2.id, before);
      const early = loadsOf(w);
      expect(early[0] + early[7]).toBeGreaterThanOrEqual(12);
      const result = runDistributionChecks(db, due);
      const loads = loadsOf(w);
      expect(loads.reduce((x, y) => x + y, 0)).toBe(30);
      expect(Math.max(...loads) - Math.min(...loads)).toBeLessThanOrEqual(1);
      expect(result.moved).toBe(early[0] + early[7] - loads[0] - loads[7]);
      const run = db.select().from(distributionRuns).where(eq(distributionRuns.kind, "even_out")).all();
      expect(run).toHaveLength(1);
      expect(run[0].automatic).toBe(true);
      expect(db.select().from(auditLog).where(eq(auditLog.action, "allocation.even_out")).all()).toHaveLength(1);
      // the two early graders get one "moved away" notification each, with the count
      const away = notesOf(db, "unassigned");
      expect(away.map((n) => n.userId).sort()).toEqual([w.admin.id, w.graders[6].id].sort());
      expect(away[0].payload.title).toMatch(/^\d+ students moved to other graders$/);
      // once: a later pass moves nothing
      expect(runDistributionChecks(db, new Date(due.getTime() + HOUR)).moved).toBe(0);
    });

    it("never moves a student their grader has opened", () => {
      const w = course();
      submit(w, 30);
      autoDistributeTask(db, w.t2.id, before);
      opened(w, w.admin.id);
      opened(w, w.graders[6].id);
      const early = loadsOf(w);
      runDistributionChecks(db, due);
      expect([loadsOf(w)[0], loadsOf(w)[7]]).toEqual([early[0], early[7]]);
    });

    it("never moves students an admin placed", () => {
      const w = course({ busy: 0 });
      for (let i = 0; i < 6; i++) {
        makeSubmission(db, w.t2.id, w.s[i].id, { at: before });
        makeAllocation(db, w.t2.id, w.s[i].id, w.admin.id);
      }
      expect(runDistributionChecks(db, due).moved).toBe(0);
      expect(loadsOf(w)[0]).toBe(6);
    });

    it("re-arms when the deadline moves later; does nothing with the switch off", () => {
      const w = course();
      submit(w, 30);
      autoDistributeTask(db, w.t2.id, before);
      setAutoDistribute(db, actor(w.admin), w.c.id, false, before);
      expect(evenOutTask(db, w.t2.id, due)).toBe(0);
      setAutoDistribute(db, actor(w.admin), w.c.id, true, before);
      // nothing is evened out while work still waits to be handed out (the pass does that first)
      expect(evenOutTask(db, w.t2.id, due)).toBe(0);
      autoDistributeTask(db, w.t2.id, due);
      expect(evenOutTask(db, w.t2.id, due)).toBeGreaterThan(0);
      expect(evenOutTask(db, w.t2.id, due)).toBe(0);
      const later = new Date(due.getTime() + DAY);
      db.update(tasks).set({ dueAt: later }).where(eq(tasks.id, w.t2.id)).run();
      // a fresh imbalance: two unopened students placed for the admin
      for (const i of [40, 41]) {
        makeSubmission(db, w.t2.id, w.s[i].id, { at: due });
        db.insert(allocations).values({ taskId: w.t2.id, studentId: w.s[i].id, graderId: w.admin.id, assignedAt: due, automatic: true }).run();
      }
      expect(evenOutTask(db, w.t2.id, new Date(later.getTime() - 1))).toBe(0);
      expect(evenOutTask(db, w.t2.id, later)).toBeGreaterThan(0);
    });

    it("a student an admin reassigned stays where the admin put it", () => {
      const w = course({ busy: 0 });
      const ids = [40, 41, 42, 43, 44, 45].map((i) => w.s[i].id);
      for (const [n, id] of ids.entries()) {
        makeSubmission(db, w.t2.id, id, { at: before });
        db.insert(allocations).values({ taskId: w.t2.id, studentId: id, graderId: n < 5 ? w.graders[0].id : w.graders[1].id, assignedAt: before, automatic: true }).run();
      }
      reassignStudent(db, actor(w.admin), w.t2.id, ids[5], w.graders[0].id, {}, new Date(before.getTime() + 1));
      expect(evenOutTask(db, w.t2.id, due)).toBe(5);
      expect(allocOf(db, w.t2.id).find((a) => a.studentId === ids[5])?.graderId).toBe(w.graders[0].id);
    });

    it("skips a move that would give a student to someone who graded them before", () => {
      const w = setup(db);
      turnOn(db, w);
      const [x, y] = makeStudents(db, w.course.id, 2, 0);
      for (const st of [x, y]) {
        makeSubmission(db, w.t1.id, st.id, { at: before });
        makeAllocation(db, w.t1.id, st.id, w.admin.id);
        makeGrade(db, w.t1.id, st.id, w.admin.id, 5);
        makeSubmission(db, w.t2.id, st.id, { at: before });
        db.insert(allocations).values({ taskId: w.t2.id, studentId: st.id, graderId: w.graders[0].id, assignedAt: before, automatic: true }).run();
      }
      // 2 students over 3 graders: grader 1 keeps one, the admin would get the other — but graded both on Task 1
      expect(evenOutTask(db, w.t2.id, due)).toBe(0);
      expect(allocOf(db, w.t2.id).every((a) => a.graderId === w.graders[0].id)).toBe(true);
    });

    it("cannot be asked for by hand", () => {
      const w = course();
      expect(() => previewDistribution(db, actor(w.admin), w.t2.id, "even_out", before)).toThrow(DomainError);
    });
  });
});

describe("the Settings switch", () => {
  let db: Db;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
  });

  it("any admin can switch it (audited once per change); graders cannot", () => {
    const w = setup(db);
    expect(() => setAutoDistribute(db, actor(w.graders[0]), w.course.id, true, before)).toThrow(AccessDeniedError);
    setAutoDistribute(db, actor(w.admin), w.course.id, true, before);
    setAutoDistribute(db, actor(w.admin), w.course.id, true, before);
    const rows = db.select().from(auditLog).where(and(eq(auditLog.action, "course.auto_distribute"))).all();
    expect(rows.map((r) => r.meta)).toEqual([{ on: true }]);
    db.update(courses).set({ status: "archived" }).where(eq(courses.id, w.course.id)).run();
    expect(() => setAutoDistribute(db, actor(w.admin), w.course.id, false, before)).toThrow(DomainError);
  });

  it("shows what switching on would hand out — tasks still being graded only", () => {
    const w = setup(db);
    const s = makeStudents(db, w.course.id, 3, 0);
    // Task 1's grading closed a week ago: its waiting submission stays with the admins
    makeSubmission(db, w.t1.id, s[0].id, { at: before });
    makeSubmission(db, w.t2.id, s[1].id, { at: before });
    makeSubmission(db, w.t2.id, s[2].id, { at: before });
    expect(waitingForDistribution(db, actor(w.admin), w.course.id, before)).toEqual({ ready: 2, tasks: [{ id: w.t2.id, title: "Task 2", ready: 2 }] });
    turnOn(db, w);
    expect(autoDistributeCourse(db, w.course.id, before)).toBe(2);
    expect(allocOf(db, w.t1.id)).toHaveLength(0);
  });
});

describe("deadlineSlot", () => {
  it("first an hour after the deadline, then from 08:00 Tallinn on each later day, for a week", () => {
    expect(deadlineSlot(due, new Date(due.getTime() + 59 * 60_000))).toBeNull();
    expect(deadlineSlot(due, new Date(due.getTime() + HOUR))).toBe("first");
    expect(deadlineSlot(due, new Date(due.getTime() + 10 * HOUR))).toBe("first"); // 07:00 next day
    expect(deadlineSlot(due, new Date(due.getTime() + 11 * HOUR))).toBe("day:2026-10-07");
    expect(deadlineSlot(due, new Date(due.getTime() + 7 * DAY + 1))).toBeNull();
  });

  it("a deadline just before midnight sends the first message the next day, and the daily ones from the day after", () => {
    const late = new Date("2026-10-06T20:59:00Z"); // 23:59 Tallinn
    expect(deadlineSlot(late, new Date("2026-10-06T21:59:00Z"))).toBe("first");
    expect(deadlineSlot(late, new Date("2026-10-07T09:00:00Z"))).toBe("first");
    expect(deadlineSlot(late, new Date("2026-10-08T05:00:00Z"))).toBe("day:2026-10-08");
  });
});
