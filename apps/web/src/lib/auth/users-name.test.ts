import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db/db";
import { auditLog, users } from "@/lib/db/schema";
import { identity, insertUser, memoryDb, testEnv } from "@/test/helpers";
import { admitIdentity } from "./gate";
import { updateFullName } from "./users";

const NOW = new Date("2026-10-05T10:00:00Z");
let db: Db;
beforeEach(() => {
  testEnv();
  db = memoryDb();
});

const nameOf = (id: number) => db.select().from(users).where(eq(users.id, id)).get()!.fullName;
const nameAudits = () => db.select().from(auditLog).where(eq(auditLog.action, "user.name")).all();

describe("updateFullName", () => {
  it("sets the actor's own name, normalised, and audits from → to", () => {
    const u = insertUser(db, "grader", { fullName: "Old Name" });
    updateFullName(db, { id: u.id, role: "grader" }, "  New \t Name  ", NOW);
    expect(nameOf(u.id)).toBe("New Name");
    expect(nameAudits().map((a) => [a.actorId, a.target, a.meta])).toEqual([[u.id, `user:${u.id}`, { from: "Old Name", to: "New Name" }]]);
  });

  it("is a no-op when nothing changes, and refuses a bad name or an inactive actor", () => {
    const u = insertUser(db, "grader", { fullName: "Same Name" });
    updateFullName(db, { id: u.id, role: "grader" }, " Same  Name ", NOW);
    expect(nameAudits()).toHaveLength(0);
    expect(() => updateFullName(db, { id: u.id, role: "grader" }, "x", NOW)).toThrow(expect.objectContaining({ code: "invalid_name", message: "Enter your name (2–100 characters)." }));
    const gone = insertUser(db, "grader", { active: false });
    expect(() => updateFullName(db, { id: gone.id, role: "grader" }, "Any Name", NOW)).toThrow(expect.objectContaining({ code: "not_active" }));
  });

  it("a later Uni-ID sign-in keeps the chosen name", () => {
    const who = identity({ email: "kept@example.test", fullName: "Moodle Name" });
    const u = insertUser(db, "grader", { email: "kept@example.test", username: who.username, fullName: "Chosen Name" });
    expect(admitIdentity(db, who, null, NOW)).toMatchObject({ ok: true, userId: u.id });
    expect(nameOf(u.id)).toBe("Chosen Name");
  });
});
