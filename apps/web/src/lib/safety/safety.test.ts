import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { AccessDeniedError, type Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { appSettings, auditLog, grades, mailOutbox } from "@/lib/db/schema";
import { makeAllocation, makeCourse, makeGrade, makeStudents, makeTask } from "@/lib/allocation/testing/synthetic";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { assertOutboundAllowed, isOutboundAllowed, SafeModeBlocked } from "./guard";
import { countTestGrades, getSafetyMode, goLive, goSafe, MODE_KEY, safetyOverview } from "./mode";

const SAFE_ENV_UNSET = {};
const ENV_ONE = { ROSGRADER_SAFE_MODE: "1" };
const ENV_ZERO = { ROSGRADER_SAFE_MODE: "0" };
const T0 = new Date("2026-10-01T10:00:00Z");

let db: Db;
let admin: Actor;
function setSetting(value: string) {
  db.insert(appSettings).values({ key: MODE_KEY, value, updatedAt: T0 }).onConflictDoUpdate({ target: appSettings.key, set: { value } }).run();
}
beforeEach(() => {
  testEnv();
  db = memoryDb({ safe: true });
  const u = insertUser(db, "admin");
  admin = { id: u.id, role: "admin" };
});

describe("mode resolution", () => {
  it("env unset or 1 forces safe whatever the setting says", () => {
    setSetting("live");
    expect(getSafetyMode(db, SAFE_ENV_UNSET)).toEqual({ mode: "safe", forcedByEnv: true });
    expect(getSafetyMode(db, ENV_ONE)).toEqual({ mode: "safe", forcedByEnv: true });
    expect(getSafetyMode(db, { ROSGRADER_SAFE_MODE: "yes" })).toEqual({ mode: "safe", forcedByEnv: true });
  });

  it("env 0 hands the decision to the setting, which defaults to safe", () => {
    expect(getSafetyMode(db, ENV_ZERO)).toEqual({ mode: "safe", forcedByEnv: false });
    setSetting("live");
    expect(getSafetyMode(db, ENV_ZERO)).toEqual({ mode: "live", forcedByEnv: false });
    setSetting("safe");
    expect(getSafetyMode(db, ENV_ZERO).mode).toBe("safe");
    setSetting("garbage");
    expect(getSafetyMode(db, ENV_ZERO).mode).toBe("safe");
  });
});

describe("assertOutboundAllowed", () => {
  const env = { ...ENV_ZERO, ROSGRADER_SAFE_MOODLE_COURSES: "900, 901", ROSGRADER_SAFE_SHEET_IDS: "sandboxSheetId0001", ROSGRADER_SAFE_MAIL_TO: "Me@Example.test, you@example.test" };

  it("safe mode blocks everything except the sandbox allowlists", () => {
    expect(() => assertOutboundAllowed(db, { kind: "moodle_write", target: 37892 }, env)).toThrow(SafeModeBlocked);
    expect(() => assertOutboundAllowed(db, { kind: "moodle_write", target: 900 }, env)).not.toThrow();
    expect(() => assertOutboundAllowed(db, { kind: "sheet_write", target: "realSheetId000001" }, env)).toThrow(SafeModeBlocked);
    expect(() => assertOutboundAllowed(db, { kind: "sheet_write", target: "sandboxSheetId0001" }, env)).not.toThrow();
    expect(() => assertOutboundAllowed(db, { kind: "mail", target: "student@example.test" }, env)).toThrow(/not sent/);
    expect(isOutboundAllowed(db, { kind: "mail", target: " ME@example.test " }, env)).toBe(true);
  });

  it("the error is typed and readable", () => {
    try {
      assertOutboundAllowed(db, { kind: "moodle_write", target: 1 }, env);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(SafeModeBlocked);
      expect((e as SafeModeBlocked).code).toBe("safe_mode_blocked");
      expect((e as SafeModeBlocked).message).toMatch(/Safe mode is on/);
    }
  });

  it("live mode allows everything", () => {
    setSetting("live");
    expect(() => assertOutboundAllowed(db, { kind: "moodle_write", target: 37892 }, env)).not.toThrow();
    expect(() => assertOutboundAllowed(db, { kind: "mail", target: "student@example.test" }, env)).not.toThrow();
  });

  it("an env that forces safe beats a live setting", () => {
    setSetting("live");
    expect(() => assertOutboundAllowed(db, { kind: "mail", target: "student@example.test" }, { ...env, ROSGRADER_SAFE_MODE: "1" })).toThrow(SafeModeBlocked);
  });
});

describe("go live / go safe", () => {
  let taskId: number;
  let studentIds: number[];
  let grader: ReturnType<typeof insertUser>;
  beforeEach(() => {
    grader = insertUser(db, "grader");
    const course = makeCourse(db, 555);
    taskId = makeTask(db, course.id, "Task 1", 1, null, T0).id;
    studentIds = makeStudents(db, course.id, 3, 100, T0).map((s) => s.id);
    studentIds.forEach((id) => makeAllocation(db, taskId, id, grader.id, T0));
    // two test grades and one real one
    for (const id of studentIds.slice(0, 2)) db.update(grades).set({ isTest: true }).where(eq(grades.id, makeGrade(db, taskId, id, grader.id, 5).id)).run();
    makeGrade(db, taskId, studentIds[2], grader.id, 6);
    db.insert(mailOutbox).values({ toAddress: "x@example.test", template: "invite", payload: "", status: "suppressed", createdAt: T0 }).run();
  });

  it("refuses without the typed confirmation", () => {
    expect(() => goLive(db, admin, { confirm: "live", discardTestGrades: true }, ENV_ZERO, T0)).toThrow(/Type LIVE/);
    expect(() => goLive(db, admin, { confirm: "", discardTestGrades: true }, ENV_ZERO, T0)).toThrow(/Type LIVE/);
    expect(getSafetyMode(db, ENV_ZERO).mode).toBe("safe");
  });

  it("refuses when the environment forces safe mode", () => {
    for (const env of [SAFE_ENV_UNSET, ENV_ONE]) {
      expect(() => goLive(db, admin, { confirm: "LIVE", discardTestGrades: false }, env, T0)).toThrow(/forces safe mode/);
    }
  });

  it("is admin-only", () => {
    expect(() => goLive(db, { id: grader.id, role: "grader" }, { confirm: "LIVE", discardTestGrades: false }, ENV_ZERO, T0)).toThrow(AccessDeniedError);
  });

  it("shows what goes live: counts of test grades and suppressed mails", () => {
    expect(safetyOverview(db, ENV_ZERO)).toMatchObject({ mode: "safe", forcedByEnv: false, testGrades: 2, suppressedMails: 1, lastSwitch: null });
  });

  it("soft-deletes test grades when asked, keeps real ones, audits the switch with counts", () => {
    const r = goLive(db, admin, { confirm: "LIVE", discardTestGrades: true }, ENV_ZERO, T0);
    expect(r).toEqual({ discarded: 2, discardedAdjustments: 0, restored: 0, discardedMails: 0, testGradesKept: 0, suppressedMails: 1 });
    expect(getSafetyMode(db, ENV_ZERO).mode).toBe("live");
    const all = db.select().from(grades).all();
    expect(all).toHaveLength(3); // soft delete: rows stay
    expect(all.filter((g) => g.isCurrent)).toHaveLength(1);
    expect(all.filter((g) => g.discardedAt)).toHaveLength(2);
    expect(countTestGrades(db)).toBe(0);
    const actions = db.select().from(auditLog).all().map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["safety.discard_test_grades", "safety.go_live"]));
    expect(safetyOverview(db, ENV_ZERO).lastSwitch).toMatchObject({ to: "live", at: T0 });
  });

  it("can keep the test grades (they stay test grades, never publishable)", () => {
    const r = goLive(db, admin, { confirm: "LIVE", discardTestGrades: false }, ENV_ZERO, T0);
    expect(r).toMatchObject({ discarded: 0, testGradesKept: 2 });
    expect(countTestGrades(db)).toBe(2);
  });

  it("switching back to safe is one audited step", () => {
    goLive(db, admin, { confirm: "LIVE", discardTestGrades: false }, ENV_ZERO, T0);
    goSafe(db, admin, ENV_ZERO, new Date(T0.getTime() + 1000));
    expect(getSafetyMode(db, ENV_ZERO).mode).toBe("safe");
    expect(db.select().from(auditLog).all().map((a) => a.action)).toContain("safety.go_safe");
  });
});
