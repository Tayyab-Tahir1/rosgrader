import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { DomainError } from "@/lib/auth/types";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { CODE_ZOOMS, DEFAULT_APPEARANCE, getAppearance, normalizeCodeZoom, normalizeTextSize, setAppearance, stepZoom } from "./appearance";
import type { Db } from "./db";
import { users } from "./schema";

let db: Db;
beforeEach(() => {
  testEnv();
  db = memoryDb();
});

describe("appearance", () => {
  it("defaults to Medium text and 100 % code", () => {
    const u = insertUser(db, "grader");
    expect(getAppearance(db, u.id)).toEqual({ textSize: "m", codeZoom: 100 });
    expect(DEFAULT_APPEARANCE).toEqual({ textSize: "m", codeZoom: 100 });
  });

  it("saves only the user's own row", () => {
    const a = insertUser(db, "grader");
    const b = insertUser(db, "grader");
    expect(setAppearance(db, a.id, { textSize: "l" })).toEqual({ textSize: "l", codeZoom: 100 });
    expect(setAppearance(db, a.id, { codeZoom: 150 })).toEqual({ textSize: "l", codeZoom: 150 });
    expect(getAppearance(db, a.id)).toEqual({ textSize: "l", codeZoom: 150 });
    expect(getAppearance(db, b.id)).toEqual(DEFAULT_APPEARANCE);
  });

  it.each([{ textSize: "xl" }, { textSize: "<script>" }, { codeZoom: 89 }, { codeZoom: 161 }, { codeZoom: 100.5 }, { codeZoom: Number.NaN }])("refuses %j", (patch) => {
    const u = insertUser(db, "grader");
    expect(() => setAppearance(db, u.id, patch as never)).toThrow(DomainError);
    expect(getAppearance(db, u.id)).toEqual(DEFAULT_APPEARANCE);
  });

  it("falls back to the defaults when the stored values are invalid", () => {
    const u = insertUser(db, "grader");
    // bypass the CHECK constraint the way a hand-edited or older database could
    db.run(sql`pragma ignore_check_constraints = ON`);
    db.update(users).set({ textSize: "</script><b>", codeZoom: 9999 } as never).where(eq(users.id, u.id)).run();
    expect(getAppearance(db, u.id)).toEqual(DEFAULT_APPEARANCE);
  });

  it("the database refuses out-of-range values itself", () => {
    const u = insertUser(db, "grader");
    expect(() => db.update(users).set({ textSize: "xl" } as never).where(eq(users.id, u.id)).run()).toThrow(/CHECK/);
    expect(() => db.update(users).set({ codeZoom: 300 }).where(eq(users.id, u.id)).run()).toThrow(/CHECK/);
  });

  it("normalises untrusted values", () => {
    expect(normalizeTextSize("s")).toBe("s");
    expect(normalizeTextSize("L")).toBe("m");
    expect(normalizeTextSize(null)).toBe("m");
    expect(normalizeCodeZoom(125)).toBe(125);
    expect(normalizeCodeZoom("125")).toBe(125);
    expect(normalizeCodeZoom(10)).toBe(100);
    expect(normalizeCodeZoom("1e3")).toBe(100);
  });

  it("steps through the zoom presets and stops at the ends", () => {
    expect(CODE_ZOOMS[0]).toBe(90);
    expect(CODE_ZOOMS.at(-1)).toBe(160);
    expect(stepZoom(100, 1)).toBe(110);
    expect(stepZoom(100, -1)).toBe(90);
    expect(stepZoom(90, -1)).toBe(90);
    expect(stepZoom(160, 1)).toBe(160);
    // an off-preset value (90–160) moves to the next preset in that direction
    expect(stepZoom(117, 1)).toBe(125);
    expect(stepZoom(117, -1)).toBe(110);
  });
});
