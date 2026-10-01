import { and, eq, isNull } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { makeAllocation, makeCourse, makeGrade, makeStudents, makeSubmission, makeTask, makeUser } from "@/lib/allocation/testing/synthetic";
import type { Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { gradeAdjustments, scoreOverrides } from "@/lib/db/schema";
import { goLive, goSafe } from "@/lib/safety/mode";
import { memoryDb, testEnv } from "@/test/helpers";
import { addAdjustment, clearOverride, removeAdjustment, setOverride } from "./adjustments";
import { loadScores, scoreKey } from "./repo";

/** S9 N2: safe-mode edits of adjustments and overrides never touch the real rows. */
const ENV = { ROSGRADER_SAFE_MODE: "0" };
const T0 = new Date("2026-10-01T10:00:00Z");

let db: Db;
let admin: Actor;
let taskId: number;
let studentId: number;

beforeEach(() => {
  testEnv();
  db = memoryDb(); // live
  admin = { id: makeUser(db, "admin", "Admin", "a@example.test").id, role: "admin" };
  const g = makeUser(db, "grader", "Grader Alpha", "g@example.test");
  const course = makeCourse(db, 1);
  taskId = makeTask(db, course.id, "Task 2", 2, null, T0).id;
  [studentId] = makeStudents(db, course.id, 1, 0, T0).map((s) => s.id);
  makeSubmission(db, taskId, studentId, { at: T0 });
  makeAllocation(db, taskId, studentId, g.id, T0);
  makeGrade(db, taskId, studentId, g.id, 8);
});

const final = (env = ENV) => loadScores(db, [taskId], env).get(scoreKey(taskId, studentId))!;
const safe = () => goSafe(db, admin, ENV, T0);
const live = (discard: boolean) => goLive(db, admin, { confirm: "LIVE", discardTestGrades: discard }, ENV, T0);
const realOverrides = () => db.select().from(scoreOverrides).where(and(eq(scoreOverrides.isTest, false), isNull(scoreOverrides.clearedAt))).all();
const realAdjustments = () => db.select().from(gradeAdjustments).where(and(eq(gradeAdjustments.isTest, false), isNull(gradeAdjustments.removedAt))).all();

describe("test override shadows the real one", () => {
  it("the reviewer's scenario: real override 9 → safe → test override 3 → Go live → final 9", () => {
    setOverride(db, admin, taskId, studentId, 9, "appeal granted", T0);
    safe();
    setOverride(db, admin, taskId, studentId, 3, "test: what if", T0);
    expect(final().final).toBe(3);
    expect(realOverrides()).toHaveLength(1); // the real one was not cleared
    live(true);
    expect(final().final).toBe(9);
    expect(final().override).toMatchObject({ value: 9 });
    expect(realOverrides().map((o) => o.value)).toEqual([9]);
  });

  it("the same, keeping the test rows: they stay in the table but never count", () => {
    setOverride(db, admin, taskId, studentId, 9, "appeal granted", T0);
    safe();
    setOverride(db, admin, taskId, studentId, 3, "test: what if", T0);
    live(false);
    expect(final().final).toBe(9);
  });

  it("a second test override replaces only the test one; clearing it shows the real one again", () => {
    setOverride(db, admin, taskId, studentId, 9, "appeal granted", T0);
    safe();
    setOverride(db, admin, taskId, studentId, 3, "t1", T0);
    setOverride(db, admin, taskId, studentId, 4, "t2", T0);
    expect(final().final).toBe(4);
    clearOverride(db, admin, taskId, studentId, T0);
    expect(final().final).toBe(9);
    expect(realOverrides().map((o) => o.value)).toEqual([9]);
  });

  it("an override set in live mode still replaces the previous real one", () => {
    setOverride(db, admin, taskId, studentId, 9, "first", T0);
    setOverride(db, admin, taskId, studentId, 7, "second", T0);
    expect(realOverrides().map((o) => o.value)).toEqual([7]);
    expect(final().final).toBe(7);
  });
});

describe("clearing and removing in safe mode records a tombstone", () => {
  it("clearing a real override in safe mode hides it while testing, and Go live brings it back unchanged", () => {
    setOverride(db, admin, taskId, studentId, 9, "appeal granted", T0);
    safe();
    clearOverride(db, admin, taskId, studentId, T0);
    expect(final()).toMatchObject({ final: 8, override: null });
    expect(realOverrides()).toHaveLength(1);
    expect(realOverrides()[0].clearedAt).toBeNull();
    live(true);
    expect(final()).toMatchObject({ final: 9 });
    expect(realOverrides()[0]).toMatchObject({ value: 9, clearedAt: null, clearedBy: null });
  });

  it("same when the tombstone is kept: it never applies in live mode", () => {
    setOverride(db, admin, taskId, studentId, 9, "appeal granted", T0);
    safe();
    clearOverride(db, admin, taskId, studentId, T0);
    live(false);
    expect(final().final).toBe(9);
  });

  it("removing a real adjustment in safe mode hides it while testing; Go live leaves the real adjustments exactly as before", () => {
    const a = addAdjustment(db, admin, taskId, studentId, 1.5, "bonus: extra feature", T0);
    const b = addAdjustment(db, admin, taskId, studentId, -0.5, "penalty: style", T0);
    expect(final().final).toBe(9);
    safe();
    removeAdjustment(db, admin, a.id, T0);
    expect(final().final).toBe(7.5);
    expect(final().adjustments.map((x) => x.id)).toEqual([b.id]);
    expect(realAdjustments().map((x) => x.id).sort()).toEqual([a.id, b.id].sort());
    live(true);
    expect(final().final).toBe(9);
    expect(realAdjustments().map((x) => [x.id, x.removedAt, x.removedBy])).toEqual([
      [a.id, null, null],
      [b.id, null, null],
    ]);
  });

  it("a removal in safe mode that is kept at Go live is still ignored once live", () => {
    const a = addAdjustment(db, admin, taskId, studentId, 1.5, "bonus", T0);
    safe();
    removeAdjustment(db, admin, a.id, T0);
    live(false);
    expect(final().final).toBe(9.5);
  });

  it("an adjustment already hidden by a tombstone cannot be removed twice; a test adjustment is simply removed", () => {
    const a = addAdjustment(db, admin, taskId, studentId, 1, "real", T0);
    safe();
    removeAdjustment(db, admin, a.id, T0);
    expect(() => removeAdjustment(db, admin, a.id, T0)).toThrow(/not found/i);
    const t = addAdjustment(db, admin, taskId, studentId, 2, "test", T0);
    expect(final().final).toBe(10);
    removeAdjustment(db, admin, t.id, T0);
    expect(final().final).toBe(8);
    expect(db.select().from(gradeAdjustments).where(eq(gradeAdjustments.id, t.id)).get()?.removedAt).not.toBeNull();
  });

  it("clearing when there is nothing visible to clear still refuses", () => {
    safe();
    expect(() => clearOverride(db, admin, taskId, studentId, T0)).toThrow(/no override/i);
    setOverride(db, admin, taskId, studentId, 5, "t", T0);
    clearOverride(db, admin, taskId, studentId, T0);
    expect(() => clearOverride(db, admin, taskId, studentId, T0)).toThrow(/no override/i);
  });
});
