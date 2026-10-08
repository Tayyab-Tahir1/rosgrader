import { readFileSync } from "node:fs";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { AccessDeniedError, type Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { auditLog, externalGrades, grades, mailOutbox, publishLog, students, tasks } from "@/lib/db/schema";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { addOrUpdateCourseFromMoodle, archiveCourse } from "./courses";
import { importMoodleGradeHistory } from "./grade-history";
import { createFakeMoodle, type FakeMoodle, GOOD_TOKEN, loadCourseFixture } from "./testing/fake-moodle";

describe("importMoodleGradeHistory (Moodle grades kept as history)", () => {
  let db: Db;
  let admin: Actor;
  let courseId: number;
  let fake: FakeMoodle;
  let course: ReturnType<typeof loadCourseFixture>;
  const at = (iso: string) => Math.floor(new Date(iso).getTime() / 1000);

  beforeEach(async () => {
    testEnv();
    db = memoryDb();
    admin = { id: insertUser(db, "admin").id, role: "admin" };
    course = loadCourseFixture("course-37892-2026-autumn");
    course.grades["501"] = [
      { userid: 1001, attemptnumber: 0, grade: "6.00000", grader: 3001, timemodified: at("2026-09-20T10:00:00Z") },
      { userid: 1001, attemptnumber: 1, grade: "8.50000", grader: 3002, timemodified: at("2026-09-25T10:00:00Z") },
      { userid: 1002, attemptnumber: 0, grade: "-1.00000", grader: -1, timemodified: at("2026-09-21T10:00:00Z") },
      { userid: 999999, attemptnumber: 0, grade: "5.00000", grader: 3001, timemodified: at("2026-09-21T10:00:00Z") },
    ];
    course.grades["502"] = [{ userid: 1003, attemptnumber: 0, grade: "10.00000", grader: 3001, timemodified: at("2026-09-28T10:00:00Z") }];
    fake = createFakeMoodle([course]);
    courseId = (await addOrUpdateCourseFromMoodle({ db, moodle: fake.client }, admin, 37892, GOOD_TOKEN)).course.id;
    fake.calls.length = 0;
  });

  const row = (slug: string, moodleId: number) => {
    const taskId = db.select().from(tasks).where(and(eq(tasks.courseId, courseId), eq(tasks.slug, slug))).get()!.id;
    const studentId = db.select().from(students).where(eq(students.moodleUserId, moodleId)).get()!.id;
    return db.select().from(externalGrades).where(and(eq(externalGrades.taskId, taskId), eq(externalGrades.studentId, studentId))).get();
  };

  it("stores the latest real grade per student and task, with Moodle's grader as a label only", async () => {
    const result = await importMoodleGradeHistory({ db, moodle: fake.client }, admin, courseId, GOOD_TOKEN, new Date("2026-10-03T00:00:00Z"));
    expect(result).toEqual({ created: 2, updated: 0, unchanged: 0, skipped: 2, removed: 0 });
    expect(row("task-1", 1001)).toMatchObject({ source: "moodle", grade: 8.5, graderLabel: "Moodle user #3002", gradedAt: new Date("2026-09-25T10:00:00Z") });
    expect(row("task-2", 1003)).toMatchObject({ grade: 10, graderLabel: "Moodle user #3001" });
    expect(row("task-1", 1002)).toBeUndefined(); // -1 = not graded
    expect(fake.calls.map((c) => c.fn)).toEqual(["mod_assign_get_grades"]);
    expect(db.select().from(auditLog).where(eq(auditLog.action, "history.moodle_import")).get()).toMatchObject({ actorId: admin.id, meta: { created: 2, updated: 0 } });
  });

  it("is idempotent: a second run changes nothing", async () => {
    await importMoodleGradeHistory({ db, moodle: fake.client }, admin, courseId, GOOD_TOKEN);
    const again = await importMoodleGradeHistory({ db, moodle: fake.client }, admin, courseId, GOOD_TOKEN);
    expect(again).toEqual({ created: 0, updated: 0, unchanged: 2, skipped: 2, removed: 0 });
    expect(db.select().from(externalGrades).all()).toHaveLength(2);
  });

  it("S39: the hourly background pull is audited only when something changed, marked automatic", async () => {
    const audits = () => db.select().from(auditLog).where(eq(auditLog.action, "history.moodle_import")).all();
    await importMoodleGradeHistory({ db, moodle: fake.client }, admin, courseId, GOOD_TOKEN, new Date(), { automatic: true });
    expect(audits().map((a) => a.meta)).toEqual([expect.objectContaining({ created: 2, automatic: true })]);
    await importMoodleGradeHistory({ db, moodle: fake.client }, admin, courseId, GOOD_TOKEN, new Date(), { automatic: true });
    expect(audits()).toHaveLength(1);
    // a click in Admin → Import/Export is always audited
    await importMoodleGradeHistory({ db, moodle: fake.client }, admin, courseId, GOOD_TOKEN);
    expect(audits()).toHaveLength(2);
  });

  it("can never publish: no app grades, outbox mail or publish log, no Moodle write, and no publishing code imported", async () => {
    await importMoodleGradeHistory({ db, moodle: fake.client }, admin, courseId, GOOD_TOKEN);
    expect(db.select().from(grades).all()).toHaveLength(0);
    expect(db.select().from(publishLog).all()).toHaveLength(0);
    expect(db.select().from(mailOutbox).all()).toHaveLength(0);
    expect(fake.calls.every((c) => c.fn === "mod_assign_get_grades")).toBe(true);
    const source = readFileSync(path.join(process.cwd(), "src/lib/moodle/grade-history.ts"), "utf8");
    expect(source).not.toMatch(/@\/lib\/publish|saveGrade|save_grade|enqueueMail|from "@\/lib\/grades/);
  });

  it("is admin only and refuses archived courses", async () => {
    const grader = { id: insertUser(db, "grader").id, role: "grader" as const };
    await expect(importMoodleGradeHistory({ db, moodle: fake.client }, grader, courseId, GOOD_TOKEN)).rejects.toThrow(AccessDeniedError);
    archiveCourse(db, admin, courseId);
    await expect(importMoodleGradeHistory({ db, moodle: fake.client }, admin, courseId, GOOD_TOKEN)).rejects.toThrow(/archived/);
    expect(fake.calls).toHaveLength(0);
  });

  it("does not keep the app's own published grade as Moodle history (and drops an earlier copy of it)", async () => {
    await importMoodleGradeHistory({ db, moodle: fake.client }, admin, courseId, GOOD_TOKEN);
    const taskId = db.select().from(tasks).where(and(eq(tasks.courseId, courseId), eq(tasks.slug, "task-1"))).get()!.id;
    const studentId = db.select().from(students).where(eq(students.moodleUserId, 1001)).get()!.id;
    db.insert(publishLog)
      .values({ runId: "r1", taskId, studentId, actorId: admin.id, status: "sent", score: 8.5, feedbackHash: "h", createdAt: new Date() })
      .run();
    const again = await importMoodleGradeHistory({ db, moodle: fake.client }, admin, courseId, GOOD_TOKEN);
    expect(again).toMatchObject({ created: 0, removed: 1 });
    expect(row("task-1", 1001)).toBeUndefined();
    expect(row("task-2", 1003)).toBeDefined();
  });

  it("removes history that Moodle no longer returns for a task it did return", async () => {
    await importMoodleGradeHistory({ db, moodle: fake.client }, admin, courseId, GOOD_TOKEN);
    course.grades["502"] = [];
    const again = await importMoodleGradeHistory({ db, moodle: fake.client }, admin, courseId, GOOD_TOKEN);
    expect(again).toMatchObject({ removed: 1, unchanged: 1 });
    expect(row("task-2", 1003)).toBeUndefined();
    expect(row("task-1", 1001)).toBeDefined();
  });

  it("a malformed reply (grades: null) is not an answer: nothing is removed for that assignment", async () => {
    await importMoodleGradeHistory({ db, moodle: fake.client }, admin, courseId, GOOD_TOKEN);
    (course.grades as Record<string, unknown>)["502"] = null;
    const again = await importMoodleGradeHistory({ db, moodle: fake.client }, admin, courseId, GOOD_TOKEN);
    expect(again.removed).toBe(0);
    expect(row("task-2", 1003)).toBeDefined();
  });

  it("an assignment missing from the reply keeps its rows", async () => {
    await importMoodleGradeHistory({ db, moodle: fake.client }, admin, courseId, GOOD_TOKEN);
    delete course.grades["502"];
    const again = await importMoodleGradeHistory({ db, moodle: fake.client }, admin, courseId, GOOD_TOKEN);
    expect(again.removed).toBe(0);
    expect(row("task-2", 1003)).toBeDefined();
  });

  it("only a real (sent, not dry-run) publish counts as the app's own grade", async () => {
    const taskId = db.select().from(tasks).where(and(eq(tasks.courseId, courseId), eq(tasks.slug, "task-1"))).get()!.id;
    const studentId = db.select().from(students).where(eq(students.moodleUserId, 1001)).get()!.id;
    const log = (status: "sent" | "failed" | "dry_run", dryRun: boolean) =>
      db.insert(publishLog).values({ runId: `r-${status}-${dryRun}`, taskId, studentId, actorId: admin.id, status, dryRun, score: 8.5, feedbackHash: "h", createdAt: new Date() }).run();
    log("failed", false);
    log("dry_run", true);
    log("sent", true);
    await importMoodleGradeHistory({ db, moodle: fake.client }, admin, courseId, GOOD_TOKEN);
    expect(row("task-1", 1001)).toMatchObject({ grade: 8.5 });
  });
});

