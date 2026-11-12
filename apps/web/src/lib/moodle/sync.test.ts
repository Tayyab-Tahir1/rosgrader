import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { AccessDeniedError, type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { auditLog, courses, courseStudents, students, submissions, tasks } from "@/lib/db/schema";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { MoodleAuthError } from "./errors";
import { archiveCourse, addOrUpdateCourseFromMoodle, listMyMoodleCourses, unarchiveCourse } from "./courses";
import { assertTaskWritable } from "./course-guard";
import {
  createFakeMoodle,
  type FakeCourse,
  GOOD_TOKEN,
  loadCourseFixture,
} from "./testing/fake-moodle";
import { fetchSubmissionFiles } from "./files";
import { hasOnlineText, isEffectivelyLate, isStale, slugify, syncCourse, syncCourseIfStale, versionHashOf } from "./sync";

let db: Db;
let admin: Actor;
let courseA: FakeCourse;
let courseB: FakeCourse;

const NOW = new Date("2026-09-30T12:00:00Z");
const deps = (fake: ReturnType<typeof createFakeMoodle>, now = NOW) => ({ db, moodle: fake.client, now: () => now });

beforeEach(() => {
  testEnv();
  db = memoryDb();
  const u = insertUser(db, "admin");
  admin = { id: u.id, role: "admin" };
  courseA = loadCourseFixture("course-37892-2026-autumn");
  courseB = loadCourseFixture("course-41000-2027-autumn");
});

const student = (moodleId: number) => db.select().from(students).where(eq(students.moodleUserId, moodleId)).get()!;
const taskOf = (courseId: number, slug: string) =>
  db.select().from(tasks).where(and(eq(tasks.courseId, courseId), eq(tasks.slug, slug))).get()!;
const subOf = (taskId: number, moodleId: number) =>
  db.select().from(submissions).where(and(eq(submissions.taskId, taskId), eq(submissions.studentId, student(moodleId).id))).get();

describe("addOrUpdateCourseFromMoodle + syncCourse", () => {
  it("imports course, roster (students only), tasks and submissions", async () => {
    const fake = createFakeMoodle([courseA]);
    const { course, created, sync } = await addOrUpdateCourseFromMoodle(deps(fake), admin, 37892, GOOD_TOKEN);
    expect(created).toBe(true);
    expect(course).toMatchObject({ moodleCourseId: 37892, name: "IAS0220_EN_2026_sügis", term: "2026 Autumn", status: "active" });
    expect(sync.students.created).toBe(6); // the teacher is excluded
    expect(sync.tasks.created).toBe(3);
    expect(sync.submissions.created).toBe(6);
    expect(db.select().from(courseStudents).all()).toHaveLength(6);

    const task2 = taskOf(course.id, "task-2");
    expect(task2).toMatchObject({ title: "Task 2", assignId: 502, moodleCmid: 9002 });
    expect(task2.dueAt?.toISOString()).toBe("2026-09-25T10:00:00.000Z");
    expect(task2.cutoffAt?.toISOString()).toBe("2026-10-02T10:00:00.000Z");
    expect(taskOf(course.id, "task-3.1").sortOrder).toBeGreaterThan(task2.sortOrder);
    expect(fake.downloads).toEqual([]); // sync never downloads files
  });

  it("computes late / extension / draft state and file lists", async () => {
    const fake = createFakeMoodle([courseA]);
    const { course } = await addOrUpdateCourseFromMoodle(deps(fake), admin, 37892, GOOD_TOKEN);
    const t2 = taskOf(course.id, "task-2");

    const onTime = subOf(t2.id, 1001)!;
    expect(onTime).toMatchObject({ status: "submitted", late: false });
    expect(onTime.files).toEqual([
      expect.objectContaining({ name: "ias0220_900001.zip", size: 2048, mime: "application/zip" }),
    ]);
    expect(onTime.files?.[0].url).toContain("/webservice/pluginfile.php/");

    const late = subOf(t2.id, 1002)!;
    expect(late.late).toBe(true);
    expect(late.files).toHaveLength(2);
    expect(isEffectivelyLate(late)).toBe(true);

    const extended = subOf(t2.id, 1005)!;
    expect(extended.late).toBe(true);
    expect(extended.extensionUntil?.toISOString()).toBe("2026-09-28T10:00:00.000Z");
    expect(isEffectivelyLate(extended)).toBe(false);

    expect(subOf(t2.id, 1003)).toMatchObject({ status: "draft", late: false });
    expect(subOf(t2.id, 1004)).toBeUndefined();
  });

  it("resolves student codes from Moodle idnumber and flags bad ones", async () => {
    const fake = createFakeMoodle([courseA]);
    const { sync } = await addOrUpdateCourseFromMoodle(deps(fake), admin, 37892, GOOD_TOKEN);
    expect(student(1001)).toMatchObject({ code: "900001", codeSource: "moodle", codeConflict: null });
    expect(student(1005)).toMatchObject({ code: null, codeSource: null });
    // an idnumber that is not six digits is ignored entirely (S19): no code, no conflict
    expect(student(1006)).toMatchObject({ code: null, codeConflict: null });
    expect(sync.codeConflicts).toBe(0);
  });

  it("is idempotent: a second sync changes nothing", async () => {
    const fake = createFakeMoodle([courseA]);
    const { course } = await addOrUpdateCourseFromMoodle(deps(fake), admin, 37892, GOOD_TOKEN);
    const dump = () => ({
      students: db.select().from(students).all(),
      tasks: db.select().from(tasks).all().map((t) => ({ ...t, syncedAt: null })),
      subs: db.select().from(submissions).all().map((s) => ({ ...s, syncedAt: null })),
      links: db.select().from(courseStudents).all().length,
    });
    const before = dump();
    const again = await syncCourse(deps(fake, new Date(NOW.getTime() + 60_000)), course.id, GOOD_TOKEN);
    expect(again.students).toEqual({ created: 0, updated: 0 });
    expect(again.tasks).toEqual({ created: 0, updated: 0, removed: 0, restored: 0 });
    expect(again.submissions).toEqual({ created: 0, updated: 0, unchanged: 6 });
    expect(dump()).toEqual(before);
  });

  it("re-sync updates changed submissions and keeps task mappings", async () => {
    const fake = createFakeMoodle([courseA]);
    const { course } = await addOrUpdateCourseFromMoodle(deps(fake), admin, 37892, GOOD_TOKEN);
    const t2 = taskOf(course.id, "task-2");
    db.update(tasks)
      .set({ formUrl: "https://docs.google.com/forms/d/e/x/viewform", responsesSheetId: "sheet-1", specId: "task-2", weights: { a: 1 } })
      .where(eq(tasks.id, t2.id))
      .run();
    const before = subOf(t2.id, 1001)!;

    const raw = courseA.submissions["502"][0] as { timemodified: number; plugins: { fileareas: { files: { filesize: number }[] }[] }[] };
    raw.plugins[0].fileareas[0].files[0].filesize = 5000;
    raw.timemodified += 3600;
    courseA.assignments[1].name = "Task 2 (renamed)";
    const again = await syncCourse(deps(fake), course.id, GOOD_TOKEN);
    expect(again.submissions.updated).toBe(1);
    expect(again.tasks.updated).toBe(1);

    const after = subOf(t2.id, 1001)!;
    expect(after.versionHash).not.toBe(before.versionHash);
    const t2After = db.select().from(tasks).where(eq(tasks.id, t2.id)).get()!;
    expect(t2After).toMatchObject({
      title: "Task 2 (renamed)",
      slug: "task-2",
      formUrl: "https://docs.google.com/forms/d/e/x/viewform",
      responsesSheetId: "sheet-1",
      specId: "task-2",
      weights: { a: 1 },
    });
  });

  it("keeps the newest attempt and ignores submissions from users outside the roster", async () => {
    const fake = createFakeMoodle([courseA]);
    const { course } = await addOrUpdateCourseFromMoodle(deps(fake), admin, 37892, GOOD_TOKEN);
    const subs = courseA.submissions["501"] as Record<string, unknown>[];
    subs.push({ ...subs[0], id: 9999, attemptnumber: 1, status: "reopened", timemodified: (subs[0].timemodified as number) + 10 });
    subs.push({ ...subs[0], id: 9998, userid: 4242 });
    const again = await syncCourse(deps(fake), course.id, GOOD_TOKEN);
    expect(again.skippedUnknownUsers).toBe(1);
    expect(subOf(taskOf(course.id, "task-1").id, 1001)?.status).toBe("reopened");
  });

  it("S52: records each assignment's maximum and whether a submission holds online text", async () => {
    const assignments = courseA.assignments as (FakeCourse["assignments"][number] & { grade?: number })[];
    assignments[0].grade = 100;
    assignments[1].grade = -3; // a scale
    const fake = createFakeMoodle([courseA]);
    const { course } = await addOrUpdateCourseFromMoodle(deps(fake), admin, 37892, GOOD_TOKEN);
    expect([taskOf(course.id, "task-1").maxGrade, taskOf(course.id, "task-2").maxGrade, taskOf(course.id, "task-3.1").maxGrade]).toEqual([100, null, null]);
    // the fixture's online-text part comes without its text: not known, so never judged empty
    expect(subOf(taskOf(course.id, "task-2").id, 1001)?.hasText).toBeNull();
    // the student types an answer as online text (HTML only = nothing); the maximum changes in Moodle
    const sub = (courseA.submissions["502"] as { userid: number; plugins: Record<string, unknown>[] }[]).find((x) => x.userid === 1001)!;
    sub.plugins = [...sub.plugins.filter((x) => x.type !== "onlinetext"), { type: "onlinetext", fileareas: [], editorfields: [{ name: "onlinetext", text: "<p>My report</p>", format: 1 }] }];
    assignments[0].grade = 50;
    await syncCourse(deps(fake), course.id, GOOD_TOKEN);
    expect(subOf(taskOf(course.id, "task-2").id, 1001)?.hasText).toBe(true);
    expect(taskOf(course.id, "task-1").maxGrade).toBe(50);
    const text = (t: string) => hasOnlineText({ plugins: [{ type: "onlinetext", fileareas: [], editorfields: [{ text: t }] }] });
    expect(text("<p>&nbsp;</p>")).toBe(false);
    expect(text("")).toBe(false);
    expect(text('<p><img src="@@PLUGINFILE@@/run.png"></p>')).toBe(true);
    expect(text('<a href="https://example.test/repo">repo</a>')).toBe(true);
    expect(hasOnlineText({ plugins: [{ type: "file", fileareas: [] }] })).toBe(false);
    expect(hasOnlineText({ plugins: [{ type: "onlinetext", fileareas: [] }] })).toBeNull();
  });

  it("does not write anything when Moodle rejects the token, and signals re-login", async () => {
    const fake = createFakeMoodle([courseA]);
    await expect(addOrUpdateCourseFromMoodle(deps(fake), admin, 37892, "expired")).rejects.toBeInstanceOf(MoodleAuthError);
    expect(db.select().from(courses).all()).toHaveLength(0);
  });

  it("shares one Moodle round trip between concurrent syncs of the same course", async () => {
    const fake = createFakeMoodle([courseA]);
    const { course } = await addOrUpdateCourseFromMoodle(deps(fake), admin, 37892, GOOD_TOKEN);
    const callsBefore = fake.calls.length;
    await Promise.all([syncCourse(deps(fake), course.id, GOOD_TOKEN), syncCourse(deps(fake), course.id, GOOD_TOKEN)]);
    const enrolCalls = fake.calls.slice(callsBefore).filter((c) => c.fn === "core_enrol_get_enrolled_users");
    expect(enrolCalls).toHaveLength(1);
  });
});

describe("multi-course", () => {
  it("keeps two courses side by side with overlapping students and identical task slugs", async () => {
    const fake = createFakeMoodle([courseA, courseB]);
    const a = await addOrUpdateCourseFromMoodle(deps(fake), admin, 37892, GOOD_TOKEN);
    const b = await addOrUpdateCourseFromMoodle(deps(fake), admin, 41000, GOOD_TOKEN);
    expect(b.course.term).toBe("2027 Autumn");

    // students 1001 / 1002 are in both courses → one student row, two enrolments
    expect(db.select().from(students).where(eq(students.moodleUserId, 1001)).all()).toHaveLength(1);
    const enrolments = db.select().from(courseStudents).where(eq(courseStudents.studentId, student(1001).id)).all();
    expect(enrolments.map((e) => e.courseId).sort()).toEqual([a.course.id, b.course.id].sort());
    expect(db.select().from(students).all()).toHaveLength(8); // 6 + 2 new (1007, 1008)

    // "Task 1" exists in both courses under the same slug
    const t1a = taskOf(a.course.id, "task-1");
    const t1b = taskOf(b.course.id, "task-1");
    expect(t1a.id).not.toBe(t1b.id);
    expect(t1a.assignId).toBe(501);
    expect(t1b.assignId).toBe(601);
    expect(subOf(t1a.id, 1001)?.files?.[0].size).toBe(1200);
    expect(subOf(t1b.id, 1001)?.files?.[0].size).toBe(1500);

    // re-syncing one course never touches the other
    const beforeB = db.select().from(submissions).all().filter((s) => s.taskId === t1b.id);
    await syncCourse(deps(fake), a.course.id, GOOD_TOKEN);
    expect(db.select().from(submissions).all().filter((s) => s.taskId === t1b.id)).toEqual(beforeB);
  });

  it("lists the admin's Moodle courses and marks the ones already added", async () => {
    const fake = createFakeMoodle([courseA, courseB]);
    await addOrUpdateCourseFromMoodle(deps(fake), admin, 37892, GOOD_TOKEN);
    const list = await listMyMoodleCourses(deps(fake), admin, GOOD_TOKEN);
    expect(list).toEqual([
      expect.objectContaining({ moodleCourseId: 37892, term: "2026 Autumn", localStatus: "active" }),
      expect.objectContaining({ moodleCourseId: 41000, term: "2027 Autumn", localCourseId: null, localStatus: null }),
    ]);
  });

  it("archived courses refuse every write, and can be re-opened", async () => {
    const fake = createFakeMoodle([courseA]);
    const { course } = await addOrUpdateCourseFromMoodle(deps(fake), admin, 37892, GOOD_TOKEN);
    const t1 = taskOf(course.id, "task-1");
    archiveCourse(db, admin, course.id);

    await expect(syncCourse(deps(fake), course.id, GOOD_TOKEN)).rejects.toMatchObject({ code: "course_archived" });
    await expect(addOrUpdateCourseFromMoodle(deps(fake), admin, 37892, GOOD_TOKEN)).rejects.toMatchObject({
      code: "course_archived",
    });
    expect(() => assertTaskWritable(db, t1.id)).toThrow(DomainError);
    expect(db.select().from(auditLog).all().map((a) => a.action)).toContain("course.archive");

    unarchiveCourse(db, admin, course.id);
    await expect(syncCourse(deps(fake), course.id, GOOD_TOKEN)).resolves.toBeDefined();
  });

  it("requires an active admin for every course operation", async () => {
    const fake = createFakeMoodle([courseA]);
    const g = insertUser(db, "grader");
    const grader: Actor = { id: g.id, role: "admin" }; // a forged role claim must not help: the DB is re-read
    await expect(listMyMoodleCourses(deps(fake), grader, GOOD_TOKEN)).rejects.toBeInstanceOf(AccessDeniedError);
    await expect(addOrUpdateCourseFromMoodle(deps(fake), grader, 37892, GOOD_TOKEN)).rejects.toBeInstanceOf(AccessDeniedError);
    expect(() => archiveCourse(db, grader, 1)).toThrow(AccessDeniedError);
  });

  it("audits course add and update", async () => {
    const fake = createFakeMoodle([courseA]);
    await addOrUpdateCourseFromMoodle(deps(fake), admin, 37892, GOOD_TOKEN);
    await addOrUpdateCourseFromMoodle(deps(fake), admin, 37892, GOOD_TOKEN);
    expect(db.select().from(auditLog).all().map((a) => a.action)).toEqual(["course.add", "course.update"]);
  });
});

describe("staleness", () => {
  it("isStale follows the 5-minute rule", () => {
    const now = new Date("2026-09-30T12:00:00Z");
    expect(isStale({ syncedAt: null }, undefined, now)).toBe(true);
    expect(isStale({ syncedAt: new Date(now.getTime() - 4 * 60_000) }, undefined, now)).toBe(false);
    expect(isStale({ syncedAt: new Date(now.getTime() - 6 * 60_000) }, undefined, now)).toBe(true);
  });

  it("syncCourseIfStale syncs once, then waits", async () => {
    const fake = createFakeMoodle([courseA]);
    const { course } = await addOrUpdateCourseFromMoodle(deps(fake), admin, 37892, GOOD_TOKEN);
    expect(await syncCourseIfStale(deps(fake, new Date(NOW.getTime() + 60_000)), course.id, GOOD_TOKEN)).toBeNull();
    const later = await syncCourseIfStale(deps(fake, new Date(NOW.getTime() + 10 * 60_000)), course.id, GOOD_TOKEN);
    expect(later?.submissions.unchanged).toBe(6);
  });
});

describe("fetchSubmissionFiles", () => {
  it("downloads into the versioned cache only when asked, and reuses it", async () => {
    const fake = createFakeMoodle([courseA]);
    const { course } = await addOrUpdateCourseFromMoodle(deps(fake), admin, 37892, GOOD_TOKEN);
    const t2 = taskOf(course.id, "task-2");
    const sub = subOf(t2.id, 1002)!;
    const dataDir = mkdtempSync(path.join(tmpdir(), "rg-data-"));

    const got = await fetchSubmissionFiles({ db, moodle: fake.client, dataDir }, admin, sub.id, GOOD_TOKEN);
    expect(got.dir).toBe(path.join(dataDir, "submissions", String(t2.id), "1002", sub.versionHash!));
    expect(got.files.map((f) => f.name).sort()).toEqual(["ias0220_900002.zip", "screenshot.png"]);
    expect(readdirSync(got.dir).sort()).toEqual(["ias0220_900002.zip", "screenshot.png"]);
    expect(got.files.every((f) => existsSync(f.path))).toBe(true);
    expect(fake.downloads).toHaveLength(2);

    await fetchSubmissionFiles({ db, moodle: fake.client, dataDir }, admin, sub.id, GOOD_TOKEN);
    expect(fake.downloads).toHaveLength(2); // cache hit
  });

  it("never lets a hostile file name escape the cache", async () => {
    const fake = createFakeMoodle([courseA]);
    const { course } = await addOrUpdateCourseFromMoodle(deps(fake), admin, 37892, GOOD_TOKEN);
    const sub = subOf(taskOf(course.id, "task-1").id, 1001)!;
    db.update(submissions)
      .set({ files: [{ name: "../../evil.zip", size: 1200, url: sub.files![0].url }] })
      .where(eq(submissions.id, sub.id))
      .run();
    const dataDir = mkdtempSync(path.join(tmpdir(), "rg-data-"));
    const got = await fetchSubmissionFiles({ db, moodle: fake.client, dataDir }, admin, sub.id, GOOD_TOKEN);
    expect(got.files[0].path.startsWith(got.dir + path.sep)).toBe(true);
    expect(path.basename(got.files[0].path)).toBe("_.._evil.zip");
  });

  it("propagates a size-cap failure and leaves no partial file", async () => {
    const fake = createFakeMoodle([courseA]);
    const { course } = await addOrUpdateCourseFromMoodle(deps(fake), admin, 37892, GOOD_TOKEN);
    const sub = subOf(taskOf(course.id, "task-2").id, 1002)!;
    const dataDir = mkdtempSync(path.join(tmpdir(), "rg-data-"));
    await expect(
      fetchSubmissionFiles({ db, moodle: fake.client, dataDir, maxFileBytes: 100 }, admin, sub.id, GOOD_TOKEN),
    ).rejects.toThrow(/limit/);
    const dir = path.join(dataDir, "submissions", String(sub.taskId), "1002", sub.versionHash!);
    expect(readdirSync(dir).filter((n) => n.endsWith(".part"))).toEqual([]);
  });
});

describe("helpers", () => {
  it("versionHashOf is order-independent and content-sensitive", () => {
    const a = { name: "a.zip", size: 1, mime: "x", timemodified: 5 };
    const b = { name: "b.zip", size: 2, mime: "x", timemodified: 5 };
    expect(versionHashOf([a, b])).toBe(versionHashOf([b, a]));
    expect(versionHashOf([a, b])).not.toBe(versionHashOf([a, { ...b, size: 3 }]));
    expect(versionHashOf([a])).toMatch(/^[0-9a-f]{16}$/);
  });
  it("slugify keeps dots and strips diacritics", () => {
    expect(slugify("Task 3.1")).toBe("task-3.1");
    expect(slugify("Töö 2: Robot!")).toBe("too-2-robot");
    expect(slugify("!!!")).toBe("task");
  });
});
