import { beforeEach, describe, expect, it } from "vitest";
import { AccessDeniedError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { audit, listAudit } from "./audit";

describe("audit log", () => {
  let db: Db;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
  });

  it("lists newest entries first with the actor's name, admin-only", () => {
    const admin = insertUser(db, "admin", { fullName: "Admin One" });
    audit(db, { actorId: admin.id, action: "a.first" }, new Date("2026-10-01T08:00:00Z"));
    audit(db, { actorId: null, action: "auth.refused", meta: { reason: "not_invited" } }, new Date("2026-10-01T09:00:00Z"));
    const rows = listAudit(db, { id: admin.id, role: "admin" }, 10);
    expect(rows.map((r) => r.action)).toEqual(["auth.refused", "a.first"]);
    expect(rows[1].actorName).toBe("Admin One");
    expect(rows[0].actorName).toBeNull();
    const grader = insertUser(db, "grader");
    expect(() => listAudit(db, { id: grader.id, role: "grader" })).toThrow(AccessDeniedError);
  });
});
