import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeCourse, makeTask, makeUser } from "@/lib/allocation/testing/synthetic";
import { AccessDeniedError, type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { auditLog, type Course, courses, meetingFiles, meetings, students, type Task } from "@/lib/db/schema";
import { memoryDb, testEnv } from "@/test/helpers";
import { canEditMeeting } from "./access";
import { courseMeetings, studentMeetings } from "./queries";
import { createMeeting, deleteMeeting, type MeetingInput, updateMeeting } from "./save";
import { participant as p, syncRoster } from "./testing";

const NOW = new Date("2026-10-13T10:00:00Z");
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const PDF = new TextEncoder().encode("%PDF-1.7\n%synthetic\n");
const HTML = new TextEncoder().encode("<html><script>alert(1)</script></html>");

let db: Db;
let dir: string;
let course: Course;
let task: Task;
let alpha: Actor;
let beta: Actor;
let admin: Actor;
let one: number;
let two: number;

const input = (over: Partial<MeetingInput> = {}): MeetingInput => ({
  meetingDate: "2026-10-12",
  taskId: task.id,
  attended: true,
  score: 7,
  notes: ["Went through the launch file.", "  ", "Next: tests."],
  ...over,
});
const stored = () => readdirSync(path.join(dir, "meetings", String(course.id)));
const studentId = (moodleId: number) => db.select().from(students).where(eq(students.moodleUserId, moodleId)).get()!.id;

beforeEach(() => {
  testEnv();
  db = memoryDb();
  dir = mkdtempSync(path.join(tmpdir(), "rg-meetings-"));
  course = makeCourse(db, 777002);
  task = makeTask(db, course.id, "Task 2", 2, null);
  const a = makeUser(db, "grader", "Grader Alpha", "alpha@example.test");
  const b = makeUser(db, "grader", "Grader Beta", "beta@example.test");
  const ad = makeUser(db, "admin", "Admin Person", "admin@example.test");
  [alpha, beta, admin] = [a, b, ad].map((u) => ({ id: u.id, role: u.role }));
  syncRoster(db, course, [p(1, "Student One", { groups: [[10, "Grader Alpha"]] }), p(2, "Student Two", { groups: [[11, "Grader Beta"]] })], new Date("2026-10-01T00:00:00Z"));
  [one, two] = [studentId(1), studentId(2)];
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("createMeeting", () => {
  it("logs a meeting with its comments in order and an attachment, and audits it", async () => {
    const m = await createMeeting(db, dir, alpha, course.id, one, input(), [{ name: "screen.png", bytes: PNG }], NOW);
    const [view] = studentMeetings(db, course.id, one);
    expect(view).toMatchObject({ id: m.id, attended: true, score: 7, taskTitle: "Task 2", graderName: "Grader Alpha", notes: ["Went through the launch file.", "Next: tests."] });
    expect(view.files).toEqual([{ id: expect.any(Number), name: "screen.png", mime: "image/png", bytes: PNG.byteLength }]);
    expect(stored()).toHaveLength(1);
    expect(db.select().from(auditLog).where(eq(auditLog.action, "meeting.create")).all()).toHaveLength(1);
  });

  it("stores no score for an absence", async () => {
    await createMeeting(db, dir, alpha, course.id, one, input({ attended: false, score: 9, notes: [] }), [], NOW);
    expect(db.select().from(meetings).get()).toMatchObject({ attended: false, score: null });
  });

  it("allows an attended meeting without a score, and a General task", async () => {
    await createMeeting(db, dir, alpha, course.id, one, input({ score: null, taskId: null }), [], NOW);
    expect(db.select().from(meetings).get()).toMatchObject({ attended: true, score: null, taskId: null });
  });

  it.each([
    [{ meetingDate: "2026-10-14" }, "future"],
    [{ meetingDate: "2026-02-30" }, "Choose the meeting date"],
    [{ score: 11 }, "0 to 10"],
    [{ score: 2.5 }, "0 to 10"],
    [{ notes: ["x".repeat(5001)] }, "5,000"],
  ] as const)("refuses %o", async (over, message) => {
    await expect(createMeeting(db, dir, alpha, course.id, one, input(over as Partial<MeetingInput>), [], NOW)).rejects.toThrow(message);
  });

  it("refuses a task of another course", async () => {
    const other = makeCourse(db, 777003);
    const foreign = makeTask(db, other.id, "Task 9", 9, null);
    await expect(createMeeting(db, dir, alpha, course.id, one, input({ taskId: foreign.id }), [], NOW)).rejects.toThrow(DomainError);
  });

  it("refuses a student outside the TA's group, but an admin may log for anyone", async () => {
    await expect(createMeeting(db, dir, alpha, course.id, two, input(), [], NOW)).rejects.toThrow(AccessDeniedError);
    await expect(createMeeting(db, dir, admin, course.id, two, input(), [], NOW)).resolves.toMatchObject({ graderId: admin.id });
  });

  it("refuses an archived course", async () => {
    db.update(courses).set({ status: "archived" }).where(eq(courses.id, course.id)).run();
    await expect(createMeeting(db, dir, alpha, course.id, one, input(), [], NOW)).rejects.toThrow("archived");
  });

  it("checks attachments by their bytes, size and count, and writes nothing on refusal", async () => {
    await expect(createMeeting(db, dir, alpha, course.id, one, input(), [{ name: "notes.pdf", bytes: HTML }], NOW)).rejects.toThrow("not a PNG");
    await expect(createMeeting(db, dir, alpha, course.id, one, input(), [{ name: "big.pdf", bytes: new Uint8Array(10 * 1024 * 1024 + 1).fill(37) }], NOW)).rejects.toThrow("10 MB");
    const eleven = Array.from({ length: 11 }, (_, i) => ({ name: `p${i}.pdf`, bytes: PDF }));
    await expect(createMeeting(db, dir, alpha, course.id, one, input(), eleven, NOW)).rejects.toThrow("at most 10");
    expect(db.select().from(meetings).all()).toHaveLength(0);
    expect(existsSync(path.join(dir, "meetings"))).toBe(false);
  });
});

describe("updateMeeting and deleteMeeting", () => {
  it("replaces the fields and comments, removes and adds files", async () => {
    const m = await createMeeting(db, dir, alpha, course.id, one, input(), [{ name: "a.png", bytes: PNG }], NOW);
    const [file] = db.select().from(meetingFiles).all();
    await updateMeeting(db, dir, alpha, course.id, one, m.id, input({ attended: false, notes: ["Did not show up."] }), [{ name: "b.pdf", bytes: PDF }], [file.id], NOW);
    const [view] = studentMeetings(db, course.id, one);
    expect(view).toMatchObject({ attended: false, score: null, notes: ["Did not show up."] });
    expect(view.files.map((f) => f.name)).toEqual(["b.pdf"]);
    expect(stored()).toEqual([expect.stringMatching(/\.pdf$/)]);
  });

  it("lets only the author or an admin change a meeting; a new TA still sees the history", async () => {
    const m = await createMeeting(db, dir, alpha, course.id, one, input(), [], NOW);
    // the student moves to Beta's group: Beta sees Alpha's entry but can't change it
    syncRoster(db, course, [p(1, "Student One", { groups: [[11, "Grader Beta"]] }), p(2, "Student Two", { groups: [[11, "Grader Beta"]] })], new Date("2026-10-02T00:00:00Z"));
    expect(studentMeetings(db, course.id, one)).toHaveLength(1);
    expect(canEditMeeting(beta, m)).toBe(false);
    await expect(updateMeeting(db, dir, beta, course.id, one, m.id, input(), [], [], NOW)).rejects.toThrow(AccessDeniedError);
    await expect(deleteMeeting(db, dir, beta, course.id, one, m.id, NOW)).rejects.toThrow(AccessDeniedError);
    // Alpha no longer has the student
    await expect(updateMeeting(db, dir, alpha, course.id, one, m.id, input(), [], [], NOW)).rejects.toThrow(AccessDeniedError);
    await expect(updateMeeting(db, dir, admin, course.id, one, m.id, input({ score: 3 }), [], [], NOW)).resolves.toMatchObject({ score: 3, updatedBy: admin.id });
  });

  it("deletes a meeting with its files and keeps the content in the audit log", async () => {
    const m = await createMeeting(db, dir, alpha, course.id, one, input(), [{ name: "a.png", bytes: PNG }], NOW);
    await deleteMeeting(db, dir, alpha, course.id, one, m.id, NOW);
    expect(db.select().from(meetings).all()).toHaveLength(0);
    expect(db.select().from(meetingFiles).all()).toHaveLength(0);
    expect(stored()).toEqual([]);
    const entry = db.select().from(auditLog).where(eq(auditLog.action, "meeting.delete")).get()!;
    expect(entry.meta).toMatchObject({ notes: ["Went through the launch file.", "Next: tests."], files: ["a.png"] });
  });

  it("refuses a meeting id that belongs to another student", async () => {
    const m = await createMeeting(db, dir, admin, course.id, two, input(), [], NOW);
    await expect(deleteMeeting(db, dir, admin, course.id, one, m.id, NOW)).rejects.toThrow("Meeting not found");
  });
});

describe("courseMeetings", () => {
  it("filters by TA, task, attendance, dates and student", async () => {
    await createMeeting(db, dir, alpha, course.id, one, input({ meetingDate: "2026-10-05" }), [], NOW);
    await createMeeting(db, dir, alpha, course.id, one, input({ meetingDate: "2026-10-12", attended: false, taskId: null }), [], NOW);
    await createMeeting(db, dir, beta, course.id, two, input({ meetingDate: "2026-10-12" }), [], NOW);
    expect(courseMeetings(db, course.id)).toHaveLength(3);
    expect(courseMeetings(db, course.id, { graderId: beta.id }).map((r) => r.studentName)).toEqual(["Student Two"]);
    expect(courseMeetings(db, course.id, { task: "general" })).toHaveLength(1);
    expect(courseMeetings(db, course.id, { attended: false })).toHaveLength(1);
    expect(courseMeetings(db, course.id, { from: "2026-10-06" })).toHaveLength(2);
    expect(courseMeetings(db, course.id, { to: "2026-10-06" })).toHaveLength(1);
    expect(courseMeetings(db, course.id, { q: "two" })).toHaveLength(1);
    expect(courseMeetings(db, course.id)[0].groups).toEqual(expect.any(Array));
  });
});
