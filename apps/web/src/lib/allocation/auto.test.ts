import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { allocations, auditLog, courses, distributionRuns, grades, mailOutbox, notifications, tasks } from "@/lib/db/schema";
import { memoryDb, testEnv } from "@/test/helpers";
import { autoDistributeCourse, autoDistributeTask, busyGraders, deadlineSlot, runDistributionChecks, setAutoDistribute, waitingForDistribution } from "./auto";
import { loadBoard, previewDistribution } from "./board";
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
const notesOf = (db: Db, kind: "assigned" | "distribution") => db.select().from(notifications).where(eq(notifications.kind, kind)).all();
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
    expect(runDistributionChecks(db, new Date(due.getTime() + HOUR))).toEqual({ assigned: 0, messages: 0 });
  });
});

describe("busy graders (an earlier queue still open)", () => {
  let db: Db;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
  });

  /** Grader 1 holds an ungraded Task 1 student; Task 1 is graded by `gradeBy`. */
  function busySetup(gradeBy: Date) {
    const w = setup(db);
    turnOn(db, w);
    db.update(tasks).set({ gradeByAt: gradeBy }).where(eq(tasks.id, w.t1.id)).run();
    const s = makeStudents(db, w.course.id, 6, 0);
    makeSubmission(db, w.t1.id, s[0].id, { at: before });
    makeAllocation(db, w.t1.id, s[0].id, w.graders[0].id);
    return { ...w, s };
  }
  const arrive = (w: ReturnType<typeof busySetup>, i: number, at: Date) => {
    makeSubmission(db, w.t2.id, w.s[i].id, { at });
    return autoDistributeTask(db, w.t2.id, at);
  };

  it("sit new arrivals out while others can take them, then catch up once their queue is graded", () => {
    const w = busySetup(new Date(due.getTime() + DAY));
    expect([...busyGraders(db, w.t2.id, before)]).toEqual([w.graders[0].id]);
    for (const i of [1, 2, 3]) expect(arrive(w, i, before)?.deferred).toEqual([w.graders[0].id]);
    // three arrivals, two graders free: grader 1 is behind
    expect(allocOf(db, w.t2.id).filter((a) => a.graderId === w.graders[0].id)).toHaveLength(0);
    const audit = db.select().from(auditLog).where(eq(auditLog.target, `task:${w.t2.id}`)).all();
    expect((audit[0].meta as { deferred?: number[] }).deferred).toEqual([w.graders[0].id]);

    makeGrade(db, w.t1.id, w.s[0].id, w.graders[0].id, 5);
    expect(busyGraders(db, w.t2.id, before).size).toBe(0);
    // now grader 1 gets the next arrival first, which evens the shares out again
    expect(arrive(w, 4, before)?.assignments[0].graderId).toBe(w.graders[0].id);
    const loads = [w.admin, ...w.graders].map((g) => allocOf(db, w.t2.id).filter((a) => a.graderId === g.id).length);
    expect(Math.max(...loads) - Math.min(...loads)).toBe(1);
  });

  it("a returned grade keeps its grader busy", () => {
    const w = busySetup(new Date(due.getTime() + DAY));
    makeGrade(db, w.t1.id, w.s[0].id, w.graders[0].id, 5);
    db.update(grades).set({ reviewStatus: "returned" }).run();
    expect([...busyGraders(db, w.t2.id, before)]).toEqual([w.graders[0].id]);
  });

  it("an earlier queue stops counting once its grade-by date passes", () => {
    const w = busySetup(new Date(before.getTime() + HOUR));
    const after = new Date(before.getTime() + 2 * HOUR);
    expect(busyGraders(db, w.t2.id, after).size).toBe(0);
    expect(arrive(w, 1, after)?.deferred).toEqual([]);
  });

  it("when everyone is busy, nobody is spared", () => {
    const w = busySetup(new Date(due.getTime() + DAY));
    for (const [i, g] of [[4, w.admin.id], [5, w.graders[1].id]] as const) {
      makeSubmission(db, w.t1.id, w.s[i].id, { at: before });
      makeAllocation(db, w.t1.id, w.s[i].id, g);
    }
    expect(busyGraders(db, w.t2.id, before).size).toBe(3);
    expect(arrive(w, 1, before)?.deferred).toEqual([]);
  });

  it("manual Distribute ignores it: everyone gets their share", () => {
    const w = busySetup(new Date(due.getTime() + DAY));
    for (const i of [1, 2, 3]) makeSubmission(db, w.t2.id, w.s[i].id, { at: before });
    const plan = previewDistribution(db, actor(w.admin), w.t2.id, "distribute", before).plan;
    expect(plan.loads.get(w.graders[0].id)).toBe(1);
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
