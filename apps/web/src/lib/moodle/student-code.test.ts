import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db/db";
import { students } from "@/lib/db/schema";
import { memoryDb } from "@/test/helpers";
import {
  applyStudentCode,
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
    const bad = resolveStudentCode({ moodle: "not-a-code", excel: "900002" });
    expect(bad.code).toBe("900002");
    expect(bad.source).toBe("excel");
    expect(bad.conflict).toMatch(/not a 6-digit code/);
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
