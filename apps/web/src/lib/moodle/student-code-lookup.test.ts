import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeAllocation, makeCourse, makeStudents, makeSubmission, makeTask, makeUser } from "@/lib/allocation/testing/synthetic";
import { AccessDeniedError } from "@/lib/auth/types";
import { encrypt } from "@/lib/crypto";
import type { Db } from "@/lib/db/db";
import { auditLog, courses, moodleConnections, students, submissions } from "@/lib/db/schema";
import { memoryDb, testEnv } from "@/test/helpers";
import type { MoodleClient } from "./client";
import { MoodleAuthError } from "./errors";
import { codeFromIdnumber } from "./student-code";
import { fetchStudentCode } from "./student-code-lookup";

/** S44 "Get from Moodle" for a student with no code on record. Synthetic codes only. */
describe("fetchStudentCode", () => {
  let db: Db;
  let taskId: number;
  let student: { id: number; moodleUserId: number | null };
  let grader: { id: number; role: "grader" };
  let admin: { id: number };
  const moodle = (idnumber: string | undefined) => {
    const getEnrolledUsers = vi.fn(async () => [{ id: student.moodleUserId, fullname: "S", firstname: "S", lastname: "T", idnumber }]);
    return { client: () => ({ getEnrolledUsers }) as unknown as MoodleClient, getEnrolledUsers };
  };
  const connect = () => db.insert(moodleConnections).values({ userId: admin.id, encToken: encrypt("tok-admin"), moodleUserId: 7, username: "admin", connectedAt: new Date(), lastOkAt: new Date() }).run();

  beforeEach(() => {
    testEnv();
    db = memoryDb();
    admin = makeUser(db, "admin", "Admin", "admin@example.test");
    const g = makeUser(db, "grader", "Grader Alpha", "alpha@example.test");
    grader = { id: g.id, role: "grader" };
    const course = makeCourse(db, 11);
    taskId = makeTask(db, course.id, "Task 4.1", 41, null).id;
    const [s] = makeStudents(db, course.id, 1, 0);
    db.update(students).set({ code: null, codeSource: null }).where(eq(students.id, s.id)).run();
    student = { id: s.id, moodleUserId: s.moodleUserId };
    makeAllocation(db, taskId, s.id, g.id);
  });

  it("reads the code from the student's Moodle ID number, also a matriculation number (six digits first), and audits it", async () => {
    connect();
    const m = moodle("999998IASB");
    expect(await fetchStudentCode(db, grader, taskId, student.id, m.client)).toEqual({ code: "999998", from: "moodle" });
    expect(db.select({ code: students.code, source: students.codeSource }).from(students).where(eq(students.id, student.id)).get()).toEqual({ code: "999998", source: "moodle" });
    const entry = db.select().from(auditLog).where(eq(auditLog.action, "student.code_found")).get();
    expect(entry).toMatchObject({ actorId: grader.id, target: `student:${student.id}`, meta: { code: "999998", source: "moodle", taskId } });
    // a code on record is returned without asking Moodle again
    expect(await fetchStudentCode(db, grader, taskId, student.id, m.client)).toEqual({ code: "999998", from: "record" });
    expect(m.getEnrolledUsers).toHaveBeenCalledTimes(1);
  });

  it("without a Moodle connection, an ias0220_<code> file name gives it; any other six digits in a name don't", async () => {
    const sub = makeSubmission(db, taskId, student.id, { at: new Date("2026-10-01T10:00:00Z"), late: false });
    db.update(submissions).set({ files: [{ name: "report_999995.pdf", size: 10 }] }).where(eq(submissions.id, sub.id)).run();
    const m = moodle(undefined);
    await expect(fetchStudentCode(db, grader, taskId, student.id, m.client)).rejects.toThrow("Moodle isn't connected right now, so only the submitted files were checked.");
    db.update(submissions).set({ files: [{ name: "report_999995.pdf", size: 10 }, { name: "ias0220_999997.zip", size: 10 }] }).where(eq(submissions.id, sub.id)).run();
    expect(await fetchStudentCode(db, grader, taskId, student.id, m.client)).toEqual({ code: "999997", from: "files" });
    expect(m.getEnrolledUsers).not.toHaveBeenCalled();
  });

  it("says when Moodle has no code, and only the student's grader or an admin may ask, while the course is writable", async () => {
    connect();
    await expect(fetchStudentCode(db, grader, taskId, student.id, moodle("ABC-1").client)).rejects.toThrow(
      "Moodle has no code for this student (no six-digit ID number, no ias0220_<code> file). Type it in the Student field.",
    );
    const other = makeUser(db, "grader", "Grader Beta", "beta@example.test");
    await expect(fetchStudentCode(db, { id: other.id, role: "grader" }, taskId, student.id, moodle("999998").client)).rejects.toThrow(AccessDeniedError);
    expect(await fetchStudentCode(db, { id: admin.id, role: "admin" }, taskId, student.id, moodle("999998").client)).toEqual({ code: "999998", from: "moodle" });
    db.update(students).set({ code: null, codeSource: null }).where(eq(students.id, student.id)).run();
    db.update(courses).set({ status: "archived" }).run();
    await expect(fetchStudentCode(db, grader, taskId, student.id, moodle("999998").client)).rejects.toThrow(/archived and read-only/);
    expect(db.select({ code: students.code }).from(students).where(eq(students.id, student.id)).get()?.code).toBeNull();
  });

  it("an expired Moodle access is reported to the caller; another failure only falls back to the files", async () => {
    connect();
    const expired = vi.fn();
    const failing = (error: Error) => () => ({ getEnrolledUsers: vi.fn(async () => Promise.reject(error)) }) as unknown as MoodleClient;
    await expect(fetchStudentCode(db, grader, taskId, student.id, failing(new MoodleAuthError("invalidtoken", "Invalid token")), { onMoodleAuthFailure: expired })).rejects.toThrow(
      "The Moodle access has expired (an admin reconnects it)",
    );
    expect(expired).toHaveBeenCalledWith(expect.objectContaining({ token: "tok-admin" }));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(fetchStudentCode(db, grader, taskId, student.id, failing(new Error("socket hang up")), { onMoodleAuthFailure: expired })).rejects.toThrow("Moodle didn't answer");
    expect(expired).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith("fetchStudentCode", { taskId, studentId: student.id }, "Error");
    log.mockRestore();
  });

  it("a code another student holds isn't taken; the grader gets a fixed message, not the conflict note", async () => {
    connect();
    const [holder] = makeStudents(db, db.select().from(courses).get()!.id, 1, 60);
    db.update(students).set({ code: "999994", codeSource: "manual" }).where(eq(students.id, holder.id)).run();
    await expect(fetchStudentCode(db, grader, taskId, student.id, moodle("999994").client)).rejects.toThrow(
      "The code Moodle gives for this student can't be used (it clashes with another record) — an admin can sort it out under Students. Type it in the Student field meanwhile.",
    );
    expect(db.select({ code: students.code }).from(students).where(eq(students.id, student.id)).get()?.code).toBeNull();
  });

  it("codeFromIdnumber takes six digits, or six digits followed by the curriculum letters, nothing else", () => {
    expect(codeFromIdnumber(" 999998 ")).toBe("999998");
    expect(codeFromIdnumber("999998IASB")).toBe("999998");
    for (const raw of ["99999", "9999981", "IASB999998", "999998-IASB", "", null, undefined]) expect(codeFromIdnumber(raw), String(raw)).toBeNull();
  });
});
