import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db/db";
import { auditLog } from "@/lib/db/schema";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { setSignInOption, signInOptions } from "./signin-options";
import { AccessDeniedError } from "./types";

describe("Admin → Settings → Sign-in options", () => {
  let db: Db;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
  });

  it("with Microsoft configured: password sign-in on by default, the guided step off by default", () => {
    expect(signInOptions(db, true)).toEqual({ microsoft: true, password: true, guided: false });
  });

  it("admins switch them (audited); graders can't", () => {
    const admin = { id: insertUser(db, "admin").id, role: "admin" as const };
    setSignInOption(db, admin, "password", false);
    setSignInOption(db, admin, "guided", true);
    expect(signInOptions(db, true)).toEqual({ microsoft: true, password: false, guided: true });
    expect(db.select().from(auditLog).all().map((a) => [a.action, a.meta])).toEqual([
      ["settings.signin", { option: "password", enabled: false }],
      ["settings.signin", { option: "guided", enabled: true }],
    ]);
    const grader = { id: insertUser(db, "grader").id, role: "grader" as const };
    expect(() => setSignInOption(db, grader, "password", true)).toThrow(AccessDeniedError);
  });

  it("without Microsoft sign-in, today's behaviour stays: password sign-in and the guided step, whatever is stored", () => {
    const admin = { id: insertUser(db, "admin").id, role: "admin" as const };
    setSignInOption(db, admin, "password", false);
    setSignInOption(db, admin, "guided", false);
    expect(signInOptions(db, false)).toEqual({ microsoft: false, password: true, guided: true });
  });
});
