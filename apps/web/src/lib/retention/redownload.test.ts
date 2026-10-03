import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AccessDeniedError, type Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { appSettings, auditLog, courses, grades, students, submissions, tasks } from "@/lib/db/schema";
import { addOrUpdateCourseFromMoodle, archiveCourse } from "@/lib/moodle/courses";
import { fetchSubmissionFiles } from "@/lib/moodle/files";
import { createFakeMoodle, GOOD_TOKEN, loadCourseFixture } from "@/lib/moodle/testing/fake-moodle";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { courseDeletable, coursesToReview, keepCourseData, purgeCourseFiles, unpublishedSubmissions } from "./courses";
import { runRetention } from "./run";
import { getRetentionSettings, RETENTION_DEFAULTS, saveRetentionSettings } from "./settings";

const DAY = 24 * 60 * 60 * 1000;
const SYNCED = new Date("2026-09-30T12:00:00Z");
let db: Db;
let admin: Actor;
let base: string;
let dataDir: string;

beforeEach(() => {
  testEnv();
  db = memoryDb();
  admin = { id: insertUser(db, "admin").id, role: "admin" };
  base = mkdtempSync(path.join(tmpdir(), "rg-redl-"));
  dataDir = path.join(base, "shared", "data");
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

async function course() {
  const fake = createFakeMoodle([loadCourseFixture("course-37892-2026-autumn")]);
  const { course: c } = await addOrUpdateCourseFromMoodle({ db, moodle: fake.client, now: () => SYNCED }, admin, 37892, GOOD_TOKEN);
  const task = db.select().from(tasks).where(and(eq(tasks.courseId, c.id), eq(tasks.slug, "task-2"))).get()!;
  const student = db.select().from(students).where(eq(students.moodleUserId, 1002)).get()!;
  const sub = db.select().from(submissions).where(and(eq(submissions.taskId, task.id), eq(submissions.studentId, student.id))).get()!;
  return { fake, c, task, student, sub };
}

describe("purge, then open again", () => {
  it("re-downloads purged files from Moodle on demand and keeps the row with filesPurgedAt", async () => {
    const { fake, task, student, sub } = await course();
    const first = await fetchSubmissionFiles({ db, moodle: fake.client, dataDir }, admin, sub.id, GOOD_TOKEN);
    expect(fake.downloads).toHaveLength(2);
    const published = new Date(SYNCED.getTime() + DAY);
    db.insert(grades).values({ taskId: task.id, studentId: student.id, graderId: admin.id, answers: {}, points: 7, publishedAt: published, createdAt: published, updatedAt: published }).run();
    const run = await runRetention({ db, dataDir, now: () => new Date(published.getTime() + 30 * DAY) }, "manual", admin);
    expect(run.counts?.submissions).toBe(1);
    expect(existsSync(first.dir)).toBe(false);
    expect(db.select().from(submissions).where(eq(submissions.id, sub.id)).get()!.filesPurgedAt).not.toBeNull();

    const again = await fetchSubmissionFiles({ db, moodle: fake.client, dataDir }, admin, sub.id, GOOD_TOKEN);
    expect(fake.downloads).toHaveLength(4);
    expect(again.files.every((f) => existsSync(f.path))).toBe(true);
  });
});

describe("courses to review (in-app reminder)", () => {
  it("lists a course a year after its end (Moodle end date, else the last deadline) until an admin keeps it", async () => {
    const { c } = await course();
    const ended = new Date("2027-01-31T00:00:00Z");
    db.update(courses).set({ endsAt: ended }).where(eq(courses.id, c.id)).run();
    const settings = getRetentionSettings(db);
    expect(coursesToReview(db, settings, new Date(ended.getTime() + 364 * DAY))).toEqual([]);
    const due = coursesToReview(db, settings, new Date(ended.getTime() + 365 * DAY));
    expect(due).toEqual([expect.objectContaining({ id: c.id, endSource: "moodle", unpublished: 6 })]);

    keepCourseData(db, admin, c.id, new Date(ended.getTime() + 366 * DAY));
    expect(coursesToReview(db, settings, new Date(ended.getTime() + 400 * DAY))).toEqual([]);
    expect(coursesToReview(db, settings, new Date(ended.getTime() + 366 * DAY + 365 * DAY))).toHaveLength(1);
    expect(db.select().from(auditLog).where(eq(auditLog.action, "retention.course_keep")).all()).toHaveLength(1);

    db.update(courses).set({ endsAt: null }).where(eq(courses.id, c.id)).run();
    db.delete(appSettings).where(eq(appSettings.key, `retention.kept.course:${c.id}`)).run();
    expect(coursesToReview(db, settings, new Date("2028-12-01T00:00:00Z"))[0]).toMatchObject({ endSource: "deadline" });
  });

  it("deleting a course's files needs the exact course name, removes every cached file and is audited", async () => {
    const { fake, c, sub } = await course();
    const got = await fetchSubmissionFiles({ db, moodle: fake.client, dataDir }, admin, sub.id, GOOD_TOKEN);
    archiveCourse(db, admin, c.id);
    await expect(purgeCourseFiles(db, admin, c.id, "wrong name", dataDir)).rejects.toThrow(/course name/);
    expect(existsSync(got.dir)).toBe(true);
    const res = await purgeCourseFiles(db, admin, c.id, c.name, dataDir);
    expect(res.bytes).toBeGreaterThan(0);
    expect(existsSync(got.dir)).toBe(false);
    expect(db.select().from(auditLog).where(eq(auditLog.action, "retention.course_purge")).get()!.meta).toMatchObject({ bytes: res.bytes });
    const grader: Actor = { id: insertUser(db, "grader").id, role: "grader" };
    await expect(purgeCourseFiles(db, grader, c.id, c.name, dataDir)).rejects.toThrow(AccessDeniedError);
    expect(() => keepCourseData(db, grader, c.id)).toThrow(AccessDeniedError);
  });
});

describe("settings", () => {
  it("defaults, validated admin-only saves, audited", () => {
    expect(getRetentionSettings(db)).toEqual(RETENTION_DEFAULTS);
    const next = { ...RETENTION_DEFAULTS, purgeAfterPublishDays: 45 };
    saveRetentionSettings(db, admin, next);
    expect(getRetentionSettings(db).purgeAfterPublishDays).toBe(45);
    expect(() => saveRetentionSettings(db, admin, { ...next, outboxDays: 0 })).toThrow(/between 1 and 3650/);
    expect(() => saveRetentionSettings(db, admin, { ...next, outboxDays: 2.5 })).toThrow(/whole number/);
    const grader: Actor = { id: insertUser(db, "grader").id, role: "grader" };
    expect(() => saveRetentionSettings(db, grader, next)).toThrow(AccessDeniedError);
    expect(db.select().from(auditLog).where(eq(auditLog.action, "retention.settings")).all()).toHaveLength(1);
  });
});

describe("fix round 2: Delete files and safe mode", () => {
  afterEach(() => {
    delete process.env.ROSGRADER_SAFE_MOODLE_COURSES;
  });

  it("in safe mode refuses a course that is not an allowlisted sandbox, and allows an allowlisted one", async () => {
    const { fake, c, sub } = await course();
    const got = await fetchSubmissionFiles({ db, moodle: fake.client, dataDir }, admin, sub.id, GOOD_TOKEN);
    db.update(appSettings).set({ value: "safe" }).where(eq(appSettings.key, "safety.mode")).run();
    await expect(purgeCourseFiles(db, admin, c.id, c.name, dataDir)).rejects.toMatchObject({ code: "safe_mode" });
    expect(existsSync(got.dir)).toBe(true);
    expect(courseDeletable(db, c.id)).toEqual({ ok: false, reason: expect.stringMatching(/safe mode/i) });
    process.env.ROSGRADER_SAFE_MOODLE_COURSES = "37892";
    expect(courseDeletable(db, c.id)).toEqual({ ok: true });
    await purgeCourseFiles(db, admin, c.id, c.name, dataDir);
    expect(existsSync(got.dir)).toBe(false);
  });

  it("the warning counts submissions whose files are not covered by a real publish of their latest version", async () => {
    const { c, task, student } = await course();
    const before = unpublishedSubmissions(db, c.id);
    const at = new Date(SYNCED.getTime() + DAY);
    // saved but never published: still counted
    db.insert(grades).values({ taskId: task.id, studentId: student.id, graderId: admin.id, answers: {}, points: 7, createdAt: at, updatedAt: at }).run();
    expect(unpublishedSubmissions(db, c.id)).toBe(before);
    // really published: no longer counted
    db.update(grades).set({ publishedAt: at }).where(eq(grades.studentId, student.id)).run();
    expect(unpublishedSubmissions(db, c.id)).toBe(before - 1);
    // a newer resubmission after that publish: counted again
    db.update(submissions).set({ timemodified: new Date(at.getTime() + DAY) }).where(and(eq(submissions.taskId, task.id), eq(submissions.studentId, student.id))).run();
    expect(unpublishedSubmissions(db, c.id)).toBe(before);
  });
});
