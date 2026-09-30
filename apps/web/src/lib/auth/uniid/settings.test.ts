import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db/db";
import { auditLog } from "@/lib/db/schema";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { AccessDeniedError } from "../types";
import { manualLoginEnabled, setManualLogin } from "./settings";

describe("manual token sign-in setting", () => {
  let db: Db;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
  });
  afterEach(() => {
    delete process.env.ROSGRADER_MANUAL_LOGIN;
  });

  it("is off by default, toggled by admins only, and audited", () => {
    const admin = insertUser(db, "admin");
    const grader = insertUser(db, "grader");
    expect(manualLoginEnabled(db)).toBe(false);
    setManualLogin(db, { id: admin.id, role: "admin" }, true);
    expect(manualLoginEnabled(db)).toBe(true);
    setManualLogin(db, { id: admin.id, role: "admin" }, false);
    expect(manualLoginEnabled(db)).toBe(false);
    expect(() => setManualLogin(db, { id: grader.id, role: "grader" }, true)).toThrow(AccessDeniedError);
    expect(db.select().from(auditLog).all().filter((a) => a.action === "settings.manual_login")).toHaveLength(2);
  });

  it("can be forced on by the ops environment variable", () => {
    process.env.ROSGRADER_MANUAL_LOGIN = "1";
    expect(manualLoginEnabled(db)).toBe(true);
  });
});
