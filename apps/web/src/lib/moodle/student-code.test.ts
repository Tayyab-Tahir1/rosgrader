import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { AccessDeniedError, type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { auditLog, grades, students } from "@/lib/db/schema";
import { makeCourse, makeGrade, makeTask, makeUser } from "@/lib/allocation/testing/synthetic";
import { insertUser, memoryDb } from "@/test/helpers";
import {
  applyStudentCode,
  setManualCode,
  detectCodeFromPackageName,
  normalizeCode,
  resolveStudentCode,
} from "./student-code";

describe("code detection", () => {
  it("accepts only 6-digit codes", () => {
    expect(normalizeCode(" 900001 ")).toBe("900001");
    expect(normalizeCode("90001")).toBeNull();
    expect(normalizeCode("9000011")).toBeNull();
    expect(normalizeCode("abc123")).toBeNull();
    expect(normalizeCode(undefined)).toBeNull();
  });

  it("reads the code from package / archive names", () => {
    expect(detectCodeFromPackageName("ias0220_900001")).toBe("900001");
    expect(detectCodeFromPackageName("ias02220_900001.zip")).toBe("900001");
    expect(detectCodeFromPackageName("IAS0220_900001_task2.tar.gz")).toBe("900001");
    expect(detectCodeFromPackageName("my_robot_123456.zip")).toBe("123456");
    expect(detectCodeFromPackageName("robot.zip")).toBeNull();
    expect(detectCodeFromPackageName("a_111111_b_222222.zip")).toBeNull();
    expect(detectCodeFromPackageName(null)).toBeNull();
  });
});

describe("resolveStudentCode", () => {
  it("prefers Moodle idnumber over Excel over package name", () => {
    expect(resolveStudentCode({ moodle: "900001", excel: "900001", package: "900001" })).toEqual({
      code: "900001",
      source: "moodle",
      conflict: null,
    });
    expect(resolveStudentCode({ excel: "900002", package: "900003" }).source).toBe("excel");
    expect(resolveStudentCode({ package: "900003" }).source).toBe("package");
    expect(resolveStudentCode({}).code).toBeNull();
  });

  it("flags mismatches and malformed values", () => {
    const r = resolveStudentCode({ moodle: "900001", excel: "900002" });
    expect(r.code).toBe("900001");
    expect(r.conflict).toBe("moodle 900001 ≠ excel 900002");
    const bad = resolveStudentCode({ excel: "not-a-code", package: "900002" });
    expect(bad).toMatchObject({ code: "900002", source: "package" });
    expect(bad.conflict).toMatch(/not a 6-digit code/);
    // Moodle's idnumber is free text: anything but six digits is ignored, not a competing code (S19)
    expect(resolveStudentCode({ moodle: "not-a-code", excel: "900002" })).toEqual({ code: "900002", source: "excel", conflict: null });
  });

  it("lets a manual code win", () => {
    expect(resolveStudentCode({ manual: "111111", moodle: "900001" })).toMatchObject({ code: "111111", source: "manual" });
  });
});

describe("applyStudentCode", () => {
  let db: Db;
  const add = (name: string, extra: Partial<typeof students.$inferInsert> = {}) =>
    db.insert(students).values({ fullName: name, createdAt: new Date(), ...extra }).returning().get();
  const read = (id: number) => db.select().from(students).all().find((s) => s.id === id)!;
  beforeEach(() => {
    db = memoryDb();
  });

  it("stores the winning code and is a no-op the second time", () => {
    const s = add("Alpha");
    expect(applyStudentCode(db, s.id, { moodle: "900001" })).toBe(true);
    expect(read(s.id)).toMatchObject({ code: "900001", codeSource: "moodle", codeConflict: null });
    expect(applyStudentCode(db, s.id, { moodle: "900001" })).toBe(false);
  });

  it("keeps an Excel code when Moodle has none, and upgrades when Moodle later supplies one", () => {
    const s = add("Beta");
    applyStudentCode(db, s.id, { excel: "900002" });
    applyStudentCode(db, s.id, { moodle: "" });
    expect(read(s.id)).toMatchObject({ code: "900002", codeSource: "excel" });
    applyStudentCode(db, s.id, { moodle: "900002" });
    expect(read(s.id)).toMatchObject({ code: "900002", codeSource: "moodle" });
  });

  it("flags a Moodle/Excel mismatch on the student", () => {
    const s = add("Gamma", { code: "900003", codeSource: "excel" });
    applyStudentCode(db, s.id, { moodle: "900033" });
    expect(read(s.id)).toMatchObject({ code: "900033", codeSource: "moodle" });
    expect(read(s.id).codeConflict).toBe("moodle 900033 ≠ excel 900003");
  });

  it("never assigns a code already owned by another student", () => {
    add("Owner", { code: "900004", codeSource: "moodle" });
    const s = add("Thief");
    applyStudentCode(db, s.id, { excel: "900004" });
    const r = read(s.id);
    expect(r.code).toBeNull();
    expect(r.codeConflict).toMatch(/already assigned to another student/);
  });
});

describe("setManualCode (admin's inline edit)", () => {
  let db: Db;
  let admin: Actor;
  let alpha: number;
  let beta: number;

  beforeEach(() => {
    db = memoryDb();
    admin = { id: insertUser(db, "admin").id, role: "admin" };
    alpha = db.insert(students).values({ fullName: "Alpha Student", code: "900004", codeSource: "excel", codeConflict: "moodle 900004 ≠ excel 900044", createdAt: new Date() }).returning().get().id;
    beta = db.insert(students).values({ fullName: "Beta Student", code: "900002", codeSource: "moodle", createdAt: new Date() }).returning().get().id;
  });

  const row = (id: number) => db.select().from(students).where(eq(students.id, id)).get()!;

  it("stores a valid code as manual, clears the conflict note and audits student.code_set", () => {
    setManualCode(db, admin, alpha, " 900044 ");
    expect(row(alpha)).toMatchObject({ code: "900044", codeSource: "manual", codeConflict: null });
    const entry = db.select().from(auditLog).where(eq(auditLog.action, "student.code_set")).get();
    expect(entry).toMatchObject({ actorId: admin.id, target: `student:${alpha}`, meta: { from: "900004", fromSource: "excel", to: "900044" } });
  });

  it("a manual code then wins over later automatic sources", () => {
    setManualCode(db, admin, alpha, "900044");
    applyStudentCode(db, alpha, { moodle: "900004" });
    expect(row(alpha)).toMatchObject({ code: "900044", codeSource: "manual" });
  });

  it("refuses anything that is not six digits, and changes nothing", () => {
    for (const bad of ["90004", "9000444", "abc123", "", "900 04"]) {
      expect(() => setManualCode(db, admin, alpha, bad)).toThrow(DomainError);
    }
    expect(row(alpha).code).toBe("900004");
    expect(db.select().from(auditLog).all()).toHaveLength(0);
  });

  it("refuses a code that belongs to another student", () => {
    expect(() => setManualCode(db, admin, alpha, "900002")).toThrow(/already belongs to Beta Student/);
    expect(row(alpha).code).toBe("900004");
    expect(row(beta).code).toBe("900002");
  });

  it("is admin only, and reports unknown students", () => {
    const grader = { id: insertUser(db, "grader").id, role: "grader" as const };
    expect(() => setManualCode(db, grader, alpha, "900044")).toThrow(AccessDeniedError);
    expect(() => setManualCode(db, admin, 9999, "900044")).toThrow(/not found/i);
  });
});

describe("package-code squatting (S19)", () => {
  let db: Db;
  let admin: Actor;
  let squatter: number;
  let owner: number;
  const row = (id: number) => db.select().from(students).where(eq(students.id, id)).get()!;

  beforeEach(() => {
    db = memoryDb();
    admin = { id: insertUser(db, "admin").id, role: "admin" };
    squatter = db.insert(students).values({ fullName: "Squat Ter", createdAt: new Date() }).returning().get().id;
    owner = db.insert(students).values({ fullName: "Right Ful", createdAt: new Date() }).returning().get().id;
    applyStudentCode(db, squatter, { package: "900777" }); // zip named after a classmate's unowned code
  });

  it("a higher-priority source reclaims a code held only through a package name, and audits it", () => {
    expect(applyStudentCode(db, owner, { excel: "900777" })).toBe(true);
    expect(row(owner)).toMatchObject({ code: "900777", codeSource: "excel" });
    expect(row(squatter)).toMatchObject({ code: null, codeSource: null });
    expect(row(squatter).codeConflict).toMatch(/900777.*reclaimed/);
    expect(db.select().from(auditLog).where(eq(auditLog.action, "student.code_reclaimed")).get()).toMatchObject({
      target: `student:${squatter}`,
      meta: { code: "900777", to: owner, source: "excel" },
    });
  });

  it("a later package of the squatter can never take the code back", () => {
    applyStudentCode(db, owner, { moodle: "900777" });
    applyStudentCode(db, squatter, { package: "900777" });
    expect(row(owner).code).toBe("900777");
    expect(row(squatter).code).toBeNull();
    expect(row(squatter).codeConflict).toMatch(/already assigned/);
  });

  it("package against package is first come, first served", () => {
    applyStudentCode(db, owner, { package: "900777" });
    expect(row(squatter).code).toBe("900777");
    expect(row(owner).code).toBeNull();
    expect(row(owner).codeConflict).toMatch(/already assigned/);
  });

  it("an admin's manual code also reclaims a package-held code, but not an excel/moodle/manual one", () => {
    setManualCode(db, admin, owner, "900777");
    expect(row(owner)).toMatchObject({ code: "900777", codeSource: "manual" });
    expect(row(squatter).code).toBeNull();
    const third = db.insert(students).values({ fullName: "Third One", createdAt: new Date() }).returning().get().id;
    expect(() => setManualCode(db, admin, third, "900777")).toThrow(/already belongs to Right Ful/);
  });

  it("tells how many of the squatter's saved grades still carry the reclaimed code, and names the acting admin", () => {
    const course = makeCourse(db, 801);
    const task = makeTask(db, course.id, "Task 1", 1, null);
    const grader = makeUser(db, "grader", "G R", "gr@example.test");
    const g = makeGrade(db, task.id, squatter, grader.id, 5);
    db.update(grades).set({ answers: { student_code: "900777" } }).where(eq(grades.id, g.id)).run();
    // a superseded grade carrying the code and a current one without it do not count
    const task2 = makeTask(db, course.id, "Task 2", 2, null);
    const task3 = makeTask(db, course.id, "Task 3", 3, null);
    const old = makeGrade(db, task2.id, squatter, grader.id, 4);
    db.update(grades).set({ answers: { student_code: "900777" }, isCurrent: false }).where(eq(grades.id, old.id)).run();
    const other = makeGrade(db, task3.id, squatter, grader.id, 6);
    db.update(grades).set({ answers: { student_code: "900111" } }).where(eq(grades.id, other.id)).run();
    setManualCode(db, admin, owner, "900777");
    expect(row(squatter).codeConflict).toMatch(/1 saved grade still carries code 900777 — re-save it/);
    expect(db.select().from(auditLog).where(eq(auditLog.action, "student.code_reclaimed")).get()).toMatchObject({
      actorId: admin.id,
      meta: { code: "900777", to: owner, source: "manual", gradesWithCode: 1 },
    });
  });

  it("an automatic reclaim (sync) has no actor; the Excel apply passes its admin", () => {
    applyStudentCode(db, owner, { moodle: "900777" });
    expect(db.select().from(auditLog).where(eq(auditLog.action, "student.code_reclaimed")).get()).toMatchObject({ actorId: null, meta: { gradesWithCode: 0 } });
    const third = db.insert(students).values({ fullName: "Third", code: "900888", codeSource: "package", createdAt: new Date() }).returning().get().id;
    applyStudentCode(db, squatter, { excel: "900888" }, { actorId: admin.id });
    const last = db.select().from(auditLog).where(eq(auditLog.action, "student.code_reclaimed")).all().at(-1)!;
    expect(last).toMatchObject({ actorId: admin.id, target: `student:${third}` });
  });
});

