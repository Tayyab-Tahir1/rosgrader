import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/db/db";
import { allocations, courses } from "@/lib/db/schema";
import { memoryDb, testEnv } from "@/test/helpers";
import { setAutoDistribute } from "./auto";
import { distributionPass, ensureDistributionScheduler, stopDistributionScheduler } from "./auto-scheduler";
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
