import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/db/db";
import { allocations, courses, externalGrades, users } from "@/lib/db/schema";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { addOrUpdateCourseFromMoodle } from "@/lib/moodle/courses";
import { createFakeMoodle, GOOD_TOKEN, loadCourseFixture } from "@/lib/moodle/testing/fake-moodle";
import { setAutoDistribute } from "./auto";
import { distributionPass, ensureDistributionScheduler, pullMoodleGrades, resetMoodleGradePulls, stopDistributionScheduler } from "./auto-scheduler";
import { makeCourse, makeStudents, makeSubmission, makeTask, makeUser } from "./testing/synthetic";

const now = new Date("2026-10-05T10:00:00Z");

describe("distributionPass", () => {
  let db: Db;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
  });

  it("refreshes every active course from Moodle, then hands out what arrived", async () => {
    const admin = makeUser(db, "admin", "Admin Bootstrap", "admin@example.test");
    const course = makeCourse(db, 37892);
    const archived = makeCourse(db, 1, "Old course");
    db.update(courses).set({ status: "archived" }).where(eq(courses.id, archived.id)).run();
    const task = makeTask(db, course.id, "Task 1", 1, new Date(now.getTime() + 86_400_000));
    setAutoDistribute(db, { id: admin.id, role: "admin" }, course.id, true, now);
    const [s] = makeStudents(db, course.id, 1, 0);
    const refreshed: number[] = [];
    // the "Moodle sync" brings in the submission
    const refresh = async (_: Db, courseId: number) => {
      refreshed.push(courseId);
      makeSubmission(db, task.id, s.id, { at: now });
    };
    expect(await distributionPass(db, { refresh }, () => now)).toEqual({ assigned: 1, moved: 0, messages: 0 });
    expect(refreshed).toEqual([course.id]);
    expect(db.select().from(allocations).all()).toHaveLength(1);
  });

  it("a Moodle failure skips only that refresh; the checks still run", async () => {
    const admin = makeUser(db, "admin", "Admin Bootstrap", "admin@example.test");
    const course = makeCourse(db, 37892);
    const task = makeTask(db, course.id, "Task 1", 1, null);
    setAutoDistribute(db, { id: admin.id, role: "admin" }, course.id, true, now);
    const [s] = makeStudents(db, course.id, 1, 0);
    makeSubmission(db, task.id, s.id, { at: now });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await distributionPass(db, { refresh: () => Promise.reject(new Error("Moodle is down")) }, () => now);
    expect(result.assigned).toBe(1);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("Moodle refresh"), "Moodle is down");
    error.mockRestore();
  });
});

describe("ensureDistributionScheduler", () => {
  afterEach(() => stopDistributionScheduler());

  it("is off with ROSGRADER_DISTRIBUTION_SCHEDULE=0, else starts once", () => {
    expect(ensureDistributionScheduler({ ROSGRADER_DISTRIBUTION_SCHEDULE: "0" })).toBe(false);
    expect(ensureDistributionScheduler({})).toBe(true);
    expect(ensureDistributionScheduler({})).toBe(false);
  });
});

describe("pullMoodleGrades (S39: points of work graded outside the app)", () => {
  let db: Db;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
    resetMoodleGradePulls();
  });

  async function moodleCourse() {
    const admin = { id: insertUser(db, "admin").id, role: "admin" as const };
    const fixture = loadCourseFixture("course-37892-2026-autumn");
    fixture.grades["501"] = [{ userid: 1001, attemptnumber: 0, grade: "8.50000", grader: 3001, timemodified: 1_790_000_000 }];
    const fake = createFakeMoodle([fixture]);
    const courseId = (await addOrUpdateCourseFromMoodle({ db, moodle: fake.client }, admin, 37892, GOOD_TOKEN)).course.id;
    return { fake, courseId };
  }

  it("reads once an hour per course; a failed read is tried again on the next pass", async () => {
    const { fake, courseId } = await moodleCourse();
    expect(await pullMoodleGrades(db, courseId, GOOD_TOKEN, fake.client, now)).toBe(true);
    expect(db.select().from(externalGrades).all()).toHaveLength(1);
    expect(await pullMoodleGrades(db, courseId, GOOD_TOKEN, fake.client, new Date(now.getTime() + 30 * 60_000))).toBe(false);
    expect(await pullMoodleGrades(db, courseId, GOOD_TOKEN, fake.client, new Date(now.getTime() + 61 * 60_000))).toBe(true);

    resetMoodleGradePulls();
    await expect(pullMoodleGrades(db, courseId, "bad-token", fake.client, now)).rejects.toThrow();
    expect(await pullMoodleGrades(db, courseId, GOOD_TOKEN, fake.client, new Date(now.getTime() + 60_000))).toBe(true);
  });

  it("needs an admin to read on behalf of", async () => {
    const { fake, courseId } = await moodleCourse();
    db.update(users).set({ active: false }).run();
    expect(await pullMoodleGrades(db, courseId, GOOD_TOKEN, fake.client, now)).toBe(false);
  });
});
