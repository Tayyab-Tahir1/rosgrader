import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { AccessDeniedError, type Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { allocations, courses, gradingMarks, grades, students, submissions, tasks } from "@/lib/db/schema";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { archiveCourse, addOrUpdateCourseFromMoodle } from "./courses";
import { eligibleForDistribution, hasSubmittedWork, loadEligibility } from "./eligibility";
import { fetchSubmissionFiles } from "./files";
import { taskSlugFromTitle } from "./task-slug";
import { createFakeMoodle, type FakeCourse, GOOD_TOKEN, loadCourseFixture } from "./testing/fake-moodle";
import { syncCourse, syncCourseIfStale, versionHashOf } from "./sync";

const REAL_TITLES: [string, string][] = [
  ["Task 1: Environment setup", "task-1"],
  ["Task 2 - ROS nodes, topics and messages", "task-2"],
  ["Task 3.1 - MuJoCo XML - Visualization of the robot", "task-3.1"],
  ["Task 3.2 MuJoCo XML - Add collision and inertial properties", "task-3.2"],
  ["Task 4.1: Robot visualization", "task-4.1"],
  ["Task 7 - Position and Orientation control of your Differential Drive Robot with a PID controller", "task-7"],
  ["Task 8.1: Following one object", "task-8.1"],
  ["Task 9: Turtlebots", "task-9"],
];

const NOW = new Date("2026-09-30T12:00:00Z");
let db: Db;
let admin: Actor;
let fixtureA: FakeCourse;

beforeEach(() => {
  testEnv();
  db = memoryDb();
  admin = { id: insertUser(db, "admin").id, role: "admin" };
  fixtureA = loadCourseFixture("course-37892-2026-autumn");
});

const deps = (fake: ReturnType<typeof createFakeMoodle>, now = NOW, extra: object = {}) => ({
  db,
  moodle: fake.client,
  now: () => now,
  ...extra,
});
const student = (moodleId: number) => db.select().from(students).where(eq(students.moodleUserId, moodleId)).get()!;
const taskBy = (courseId: number, slug: string) =>
  db.select().from(tasks).where(and(eq(tasks.courseId, courseId), eq(tasks.slug, slug))).get()!;
async function addCourse(fake: ReturnType<typeof createFakeMoodle>, now = NOW) {
  return addOrUpdateCourseFromMoodle(deps(fake, now), admin, 37892, GOOD_TOKEN);
}
const withTitles = (titles: string[]): FakeCourse => ({
  ...fixtureA,
  assignments: titles.map((name, i) => ({ id: 800 + i, cmid: 9800 + i, course: 37892, name, duedate: 1790000000, cutoffdate: 0 })),
  submissions: {},
  flags: {},
  grades: {},
});

describe("fix 1 — task identity from real Moodle titles", () => {
  it.each(REAL_TITLES)("%s → %s", (title, slug) => {
    expect(taskSlugFromTitle(title)).toEqual({ slug, numbered: true });
  });

  it("normalises separators and case, and falls back (flagged) when there is no number", () => {
    expect(taskSlugFromTitle("Task 3,1 - x").slug).toBe("task-3.1");
    expect(taskSlugFromTitle("Task 3_2: x").slug).toBe("task-3.2");
    expect(taskSlugFromTitle("  TASK   10 ").slug).toBe("task-10");
    expect(taskSlugFromTitle("Final project")).toEqual({ slug: "final-project", numbered: false });
  });

  it("imports every real title under its number slug, keeps the full title and orders numerically", async () => {
    const titles = [...REAL_TITLES.map(([t]) => t), "Task 10: Extra"].reverse();
    const fake = createFakeMoodle([withTitles(titles)]);
    const { course, sync } = await addCourse(fake);
    const rows = db.select().from(tasks).where(eq(tasks.courseId, course.id)).all().sort((a, b) => a.sortOrder - b.sortOrder);
    expect(rows.map((t) => t.slug)).toEqual([...REAL_TITLES.map(([, s]) => s), "task-10"]);
    expect(rows[2].title).toBe("Task 3.1 - MuJoCo XML - Visualization of the robot");
    expect(sync.warnings).toEqual([]);
  });

  it("flags duplicates and unnumbered titles instead of merging or hiding them", async () => {
    const fake = createFakeMoodle([withTitles(["Task 2 - first", "Task 2 - second", "Final project"])]);
    const { course, sync } = await addCourse(fake);
    const rows = db.select().from(tasks).where(eq(tasks.courseId, course.id)).all();
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map((r) => r.slug)).size).toBe(3);
    expect(rows.map((r) => r.slug)).toEqual(expect.arrayContaining(["task-2", "final-project"]));
    expect(sync.warnings).toEqual(
      expect.arrayContaining([expect.stringContaining("Duplicate task number"), expect.stringContaining("no task number")]),
    );
  });

  it("re-slugs a task created under an old slug when the number slug is free, keeping its mappings", async () => {
    const fake = createFakeMoodle([fixtureA]);
    const { course } = await addCourse(fake);
    const t2 = taskBy(course.id, "task-2");
    db.update(tasks).set({ slug: "task-2-ros-nodes", formUrl: "https://docs.google.com/forms/d/e/x/viewform" }).where(eq(tasks.id, t2.id)).run();
    await syncCourse(deps(fake, new Date(NOW.getTime() + 1000)), course.id, GOOD_TOKEN);
    expect(db.select().from(tasks).where(eq(tasks.id, t2.id)).get()).toMatchObject({
      slug: "task-2",
      formUrl: "https://docs.google.com/forms/d/e/x/viewform",
    });
  });
});

describe("fix 2 — deleted / renamed assignments", () => {
  it("marks vanished tasks removed (submissions stale), excludes them from staleness, clears on return", async () => {
    const fake = createFakeMoodle([fixtureA]);
    const { course } = await addCourse(fake);
    const t2 = taskBy(course.id, "task-2");
    const removed = fixtureA.assignments.splice(1, 1)[0];
    const res = await syncCourse(deps(fake, new Date(NOW.getTime() + 60_000)), course.id, GOOD_TOKEN);
    expect(res.tasks.removed).toBe(1);

    const t2After = db.select().from(tasks).where(eq(tasks.id, t2.id)).get()!;
    expect(t2After.removedAt).not.toBeNull();
    const subs = db.select().from(submissions).where(eq(submissions.taskId, t2.id)).all();
    expect(subs.length).toBeGreaterThan(0);
    expect(subs.every((s) => s.stale)).toBe(true);
    // a stale removed task never makes the course look stale, and never triggers a sync by itself
    expect(await syncCourseIfStale(deps(fake, new Date(NOW.getTime() + 4 * 60_000)), course.id, GOOD_TOKEN)).toBeNull();
    expect(eligibleForDistribution({ ...subs[0], graded: false }, NOW)).toEqual({ state: "task_removed" });

    fixtureA.assignments.splice(1, 0, removed);
    const back = await syncCourse(deps(fake, new Date(NOW.getTime() + 120_000)), course.id, GOOD_TOKEN);
    expect(back.tasks.removed).toBe(0);
    expect(db.select().from(tasks).where(eq(tasks.id, t2.id)).get()!.removedAt).toBeNull();
    expect(db.select().from(submissions).where(eq(submissions.taskId, t2.id)).all().some((s) => s.stale)).toBe(false);
  });

  it("refuses to treat a course the token cannot see as 'all assignments deleted'", async () => {
    const fake = createFakeMoodle([fixtureA]);
    const { course } = await addCourse(fake);
    db.update(courses).set({ moodleCourseId: 99999 }).where(eq(courses.id, course.id)).run();
    await expect(syncCourse(deps(fake), course.id, GOOD_TOKEN)).rejects.toThrow();
    expect(db.select().from(tasks).where(eq(tasks.courseId, course.id)).all().every((t) => t.removedAt === null)).toBe(true);
  });
});

describe("fix 5 — archive race", () => {
  it("syncCourse re-checks the archived flag inside the write transaction", async () => {
    const fake = createFakeMoodle([fixtureA]);
    const { course } = await addCourse(fake);
    fixtureA.assignments[0].name = "Task 1: renamed while archiving";
    const before = db.select().from(tasks).where(eq(tasks.courseId, course.id)).all();
    await expect(
      syncCourse(
        deps(fake, new Date(NOW.getTime() + 1000), { afterFetch: () => archiveCourse(db, admin, course.id) }),
        course.id,
        GOOD_TOKEN,
      ),
    ).rejects.toMatchObject({ code: "course_archived" });
    expect(db.select().from(tasks).where(eq(tasks.courseId, course.id)).all()).toEqual(before);
  });

  it("addOrUpdateCourseFromMoodle re-reads the course inside the transaction", async () => {
    const fake = createFakeMoodle([fixtureA]);
    const { course } = await addCourse(fake);
    fixtureA.assignments[0].name = "Task 1: renamed while archiving";
    await expect(
      addOrUpdateCourseFromMoodle(
        deps(fake, new Date(NOW.getTime() + 1000), { afterFetch: () => archiveCourse(db, admin, course.id) }),
        admin,
        37892,
        GOOD_TOKEN,
      ),
    ).rejects.toMatchObject({ code: "course_archived" });
    expect(db.select().from(tasks).where(eq(tasks.courseId, course.id)).all().map((t) => t.title)).not.toContain(
      "Task 1: renamed while archiving",
    );
  });

  it("addOrUpdate tolerates the course being created by another process between check and write", async () => {
    const fake = createFakeMoodle([fixtureA]);
    const res = await addOrUpdateCourseFromMoodle(
      deps(fake, NOW, {
        afterFetch: () => {
          db.insert(courses).values({ moodleCourseId: 37892, name: "raced", status: "active", createdAt: NOW }).run();
        },
      }),
      admin,
      37892,
      GOOD_TOKEN,
    );
    expect(res.created).toBe(false);
    expect(db.select().from(courses).all()).toHaveLength(1);
  });
});

describe("fix 6 — separate skip counters", () => {
  it("counts group submissions, unknown statuses and unknown users separately", async () => {
    const fake = createFakeMoodle([fixtureA]);
    const { course } = await addCourse(fake);
    const subs = fixtureA.submissions["501"] as Record<string, unknown>[];
    subs.push({ ...subs[0], id: 9001, userid: 0, groupid: 7 });
    subs.push({ ...subs[0], id: 9002, userid: 1003, status: "weird" });
    subs.push({ ...subs[0], id: 9003, userid: 4242 });
    const res = await syncCourse(deps(fake, new Date(NOW.getTime() + 1000)), course.id, GOOD_TOKEN);
    expect(res).toMatchObject({ skippedGroupSubmissions: 1, skippedUnknownStatus: 1, skippedUnknownUsers: 1 });
    expect(res.warnings).toEqual([expect.stringContaining("group submission")]);
  });
});

describe("fix 7 — nullable Moodle fields", () => {
  it("one null in email / idnumber / mimetype / role / timemodified does not block a course sync", async () => {
    const users = fixtureA.enrolled as Record<string, unknown>[];
    users[1].email = null;
    users[1].idnumber = null;
    users[2].roles = [{ roleid: 5, name: "student", shortname: null }];
    users[3].username = null;
    users[4].firstname = null;
    const subs = fixtureA.submissions["502"] as { plugins: { fileareas: { files: Record<string, unknown>[] }[] }[] }[];
    subs[0].plugins[0].fileareas[0].files[0].mimetype = null;
    subs[0].plugins[0].fileareas[0].files[0].timemodified = null;
    fixtureA.assignments[0].cutoffdate = null as unknown as number;
    (fixtureA.flags["502"][0] as Record<string, unknown>).locked = null;
    const fake = createFakeMoodle([fixtureA]);
    const { sync } = await addCourse(fake);
    expect(sync.students.created).toBe(6);
    expect(sync.submissions.created).toBe(6);
    expect(student(1001)).toMatchObject({ code: null, email: null });
  });
});

describe("fix 9 — version hash and download integrity", () => {
  it("the submission's own timemodified is part of the version hash", () => {
    const files = [{ name: "a.zip", size: 1, mime: "x", timemodified: 5 }];
    expect(versionHashOf(files, 1000)).not.toBe(versionHashOf(files, 2000));
    expect(versionHashOf(files, 1000)).toBe(versionHashOf(files, new Date(1000 * 1000)));
  });

  it("a resubmission that keeps identical files but a new timemodified gets a new version", async () => {
    const fake = createFakeMoodle([fixtureA]);
    const { course } = await addCourse(fake);
    const t2 = taskBy(course.id, "task-2");
    const before = db.select().from(submissions).where(and(eq(submissions.taskId, t2.id), eq(submissions.studentId, student(1001).id))).get()!;
    (fixtureA.submissions["502"][0] as { timemodified: number }).timemodified += 60;
    await syncCourse(deps(fake, new Date(NOW.getTime() + 1000)), course.id, GOOD_TOKEN);
    const after = db.select().from(submissions).where(eq(submissions.id, before.id)).get()!;
    expect(after.versionHash).not.toBe(before.versionHash);
  });

  it("a truncated download is an error, removed from disk, and never reported as present", async () => {
    const fake = createFakeMoodle([fixtureA]);
    const { course } = await addCourse(fake);
    const sub = db.select().from(submissions).where(and(eq(submissions.taskId, taskBy(course.id, "task-2").id), eq(submissions.studentId, student(1002).id))).get()!;
    for (const f of sub.files ?? []) fake.sizeOverrides.set(new URL(f.url!).pathname, f.size - 1);
    const dataDir = mkdtempSync(path.join(tmpdir(), "rg-data-"));
    await expect(fetchSubmissionFiles({ db, moodle: fake.client, dataDir }, admin, sub.id, GOOD_TOKEN)).rejects.toThrow(/size/);
    const dir = path.join(dataDir, "submissions", String(sub.taskId), "1002", sub.versionHash!);
    for (const f of sub.files ?? []) expect(existsSync(path.join(dir, f.name))).toBe(false);
  });
});

describe("fix 11 — snapshots never apply out of order", () => {
  it("skips a snapshot fetched before the one already applied", async () => {
    const fake = createFakeMoodle([fixtureA]);
    const { course } = await addCourse(fake, new Date("2026-09-30T12:00:20Z"));
    const stale = JSON.parse(JSON.stringify(fixtureA)) as FakeCourse;
    stale.assignments[0].name = "Task 1: OLD TITLE";
    const staleFake = createFakeMoodle([stale]);
    const res = await syncCourse(deps(staleFake, new Date("2026-09-30T12:00:10Z")), course.id, GOOD_TOKEN);
    expect(res.skipped).toBe("stale_snapshot");
    expect(taskBy(course.id, "task-1").title).not.toContain("OLD TITLE");
    expect(db.select().from(courses).get()!.lastSyncedAt?.toISOString()).toBe("2026-09-30T12:00:20.000Z");
  });

  it("a newer snapshot still applies", async () => {
    const fake = createFakeMoodle([fixtureA]);
    const { course } = await addCourse(fake, new Date("2026-09-30T12:00:00Z"));
    fixtureA.assignments[0].name = "Task 1: new title";
    const res = await syncCourse(deps(fake, new Date("2026-09-30T12:00:30Z")), course.id, GOOD_TOKEN);
    expect(res.skipped).toBeUndefined();
    expect(taskBy(course.id, "task-1").title).toBe("Task 1: new title");
  });
});

describe("fix 12 — fetchSubmissionFiles authorisation", () => {
  let subId: number;
  let taskId: number;
  let studentId: number;
  const dataDir = () => mkdtempSync(path.join(tmpdir(), "rg-data-"));

  beforeEach(async () => {
    const fake = createFakeMoodle([fixtureA]);
    const { course } = await addCourse(fake);
    taskId = taskBy(course.id, "task-2").id;
    studentId = student(1002).id;
    subId = db.select().from(submissions).where(and(eq(submissions.taskId, taskId), eq(submissions.studentId, studentId))).get()!.id;
  });

  it("lets an admin and the allocated grader read, and refuses everybody else", async () => {
    const fake = createFakeMoodle([fixtureA]);
    const g1 = insertUser(db, "grader");
    const g2 = insertUser(db, "grader");
    db.insert(allocations).values({ taskId, studentId, graderId: g1.id, assignedAt: NOW }).run();
    const d = dataDir();
    const run = (actor: Actor) => fetchSubmissionFiles({ db, moodle: fake.client, dataDir: d }, actor, subId, GOOD_TOKEN);

    await expect(run(admin)).resolves.toMatchObject({ files: expect.any(Array) });
    await expect(run({ id: g1.id, role: "grader" })).resolves.toBeDefined();
    await expect(run({ id: g2.id, role: "grader" })).rejects.toBeInstanceOf(AccessDeniedError);
    // a forged role claim is re-checked against the database
    await expect(run({ id: g2.id, role: "admin" })).rejects.toBeInstanceOf(AccessDeniedError);
    db.update((await import("@/lib/db/schema")).users).set({ active: false }).where(eq((await import("@/lib/db/schema")).users.id, g1.id)).run();
    await expect(run({ id: g1.id, role: "grader" })).rejects.toBeInstanceOf(AccessDeniedError);
    expect(fake.downloads.length).toBe(2); // only the admin's first read downloaded (2 files); the rest were refused or cached
  });

  it("archived courses serve cached files but never download new ones", async () => {
    const fake = createFakeMoodle([fixtureA]);
    const d = dataDir();
    const uncached = fetchSubmissionFiles({ db, moodle: fake.client, dataDir: d }, admin, subId, GOOD_TOKEN);
    await expect(uncached).resolves.toBeDefined();
    const sub = db.select().from(submissions).where(eq(submissions.id, subId)).get()!;
    const course = db.select().from(courses).get()!;
    archiveCourse(db, admin, course.id);
    const before = fake.downloads.length;
    await expect(fetchSubmissionFiles({ db, moodle: fake.client, dataDir: d }, admin, subId, GOOD_TOKEN)).resolves.toBeDefined();
    expect(fake.downloads.length).toBe(before);

    const other = db.select().from(submissions).where(eq(submissions.taskId, sub.taskId)).all().find((s) => s.id !== subId)!;
    await expect(fetchSubmissionFiles({ db, moodle: fake.client, dataDir: d }, admin, other.id, GOOD_TOKEN)).rejects.toMatchObject({ code: "course_archived" });
    expect(fake.downloads.length).toBe(before);
  });
});

describe("fix 13 — distribution eligibility", () => {
  const sub = (over: Partial<Parameters<typeof eligibleForDistribution>[0]> = {}) => ({
    status: "submitted" as const,
    extensionUntil: null,
    graded: false,
    ...over,
  });

  it("classifies every state", () => {
    expect(eligibleForDistribution(sub(), NOW)).toEqual({ state: "eligible" });
    // S52: a reopened attempt waits for the student to submit again (Moodle says "submitted" once they do)
    expect(eligibleForDistribution(sub({ status: "reopened" }), NOW)).toEqual({ state: "not_submitted" });
    expect(eligibleForDistribution(sub({ status: "reopened", graded: true }), NOW)).toEqual({ state: "already_graded" });
    expect(eligibleForDistribution(sub({ status: "draft" }), NOW)).toEqual({ state: "draft" });
    expect(eligibleForDistribution(sub({ status: "new" }), NOW)).toEqual({ state: "not_submitted" });
    expect(eligibleForDistribution(null, NOW)).toEqual({ state: "not_submitted" });
    expect(eligibleForDistribution(sub({ graded: true }), NOW)).toEqual({ state: "already_graded" });
  });

  it("S52: a submitted record with nothing in it is not handed out; online text alone counts; older rows count", () => {
    const zip = [{ name: "ias0220_900001.zip", size: 2048, mime: "application/zip", timemodified: 1 }];
    expect(eligibleForDistribution(sub({ files: [], hasText: false }), NOW)).toEqual({ state: "not_submitted" });
    expect(eligibleForDistribution(sub({ files: [], hasText: true }), NOW)).toEqual({ state: "eligible" });
    expect(eligibleForDistribution(sub({ files: zip, hasText: false }), NOW)).toEqual({ state: "eligible" });
    // synced before S52: online text unknown
    expect(eligibleForDistribution(sub({ files: [], hasText: null }), NOW)).toEqual({ state: "eligible" });
    // extra time that ran out with nothing handed in: never handed out
    const ended = new Date(NOW.getTime() - 1);
    expect(eligibleForDistribution(sub({ status: "new", extensionUntil: ended }), NOW)).toEqual({ state: "not_submitted" });
    expect(eligibleForDistribution(sub({ files: [], hasText: false, extensionUntil: ended }), NOW)).toEqual({ state: "not_submitted" });
    expect(hasSubmittedWork({ status: "reopened", files: zip, hasText: false })).toBe(false);
  });

  it("holds students back while an extension is still running, and releases them after it", () => {
    const until = new Date(NOW.getTime() + 3600_000);
    expect(eligibleForDistribution(sub({ extensionUntil: until }), NOW)).toEqual({ state: "waiting_extension", until });
    expect(eligibleForDistribution(sub({ extensionUntil: until }), new Date(until.getTime() + 1))).toEqual({ state: "eligible" });
    expect(eligibleForDistribution(sub({ extensionUntil: new Date(NOW.getTime() - 1) }), NOW)).toEqual({ state: "eligible" });
    // grading wins over waiting; late submissions are eligible
    expect(eligibleForDistribution(sub({ extensionUntil: until, graded: true }), NOW)).toEqual({ state: "already_graded" });
  });

  it("loadEligibility joins real grades and Excel-imported done marks", async () => {
    const fake = createFakeMoodle([fixtureA]);
    const { course } = await addCourse(fake);
    const t2 = taskBy(course.id, "task-2").id;
    const grader = insertUser(db, "grader");
    db.insert(grades).values({ taskId: t2, studentId: student(1001).id, graderId: grader.id, answers: {}, createdAt: NOW, updatedAt: NOW }).run();
    db.insert(gradingMarks).values({ taskId: t2, studentId: student(1002).id, done: true, source: "excel", updatedAt: NOW }).run();
    const result = new Map(loadEligibility(db, t2, NOW).map((r) => [r.studentId, r.result]));
    expect(result.get(student(1001).id)).toEqual({ state: "already_graded" });
    expect(result.get(student(1002).id)).toEqual({ state: "already_graded" });
    expect(result.get(student(1003).id)).toEqual({ state: "draft" });
    expect(result.get(student(1004).id)).toEqual({ state: "not_submitted" });
    expect(result.get(student(1005).id)).toEqual({ state: "eligible" }); // extension ended 2026-09-28
    const before = new Map(loadEligibility(db, t2, new Date("2026-09-27T00:00:00Z")).map((r) => [r.studentId, r.result]));
    expect(before.get(student(1005).id)).toEqual({ state: "waiting_extension", until: new Date("2026-09-28T10:00:00Z") });
  });
});
