import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { AccessDeniedError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { auditLog, graderEmailLinks, pendingGraders, users } from "@/lib/db/schema";
import { memoryDb, testEnv } from "@/test/helpers";
import { addGraderLink, linkTargets, listGraderLinks, removeGraderLink } from "./links";
import { responsesWorld } from "./testing/world";

describe("grader email links (admin, audited)", () => {
  let db: Db;
  let w: ReturnType<typeof responsesWorld>;

  beforeEach(() => {
    testEnv();
    db = memoryDb();
    w = responsesWorld(db);
  });

  it("links a normalised sheet email to a user or to an unclaimed pending grader; lists and removes them, audited", () => {
    addGraderLink(db, w.admin, { email: "  Short.Alias@Example.TEST ", target: { kind: "user", userId: w.bravo.id } }, w.now);
    addGraderLink(db, w.admin, { email: "laura.x@example.test", target: { kind: "pending", pendingGraderId: w.helper.id } }, w.now);
    expect(listGraderLinks(db, w.admin)).toEqual([
      { id: expect.any(Number), email: "laura.x@example.test", target: "Outside Helper", targetKind: "pending" },
      { id: expect.any(Number), email: "short.alias@example.test", target: "Grader Bravo", targetKind: "user" },
    ]);
    const [laura] = listGraderLinks(db, w.admin);
    removeGraderLink(db, w.admin, laura.id, w.now);
    expect(listGraderLinks(db, w.admin).map((l) => l.email)).toEqual(["short.alias@example.test"]);
    const actions = db.select({ action: auditLog.action }).from(auditLog).all().map((a) => a.action);
    expect(actions.filter((a) => a.startsWith("history.grader_link")).sort()).toEqual([
      "history.grader_link_added",
      "history.grader_link_added",
      "history.grader_link_removed",
    ]);
  });

  it("linking an email again replaces its target", () => {
    addGraderLink(db, w.admin, { email: "alias@example.test", target: { kind: "user", userId: w.bravo.id } }, w.now);
    addGraderLink(db, w.admin, { email: "alias@example.test", target: { kind: "user", userId: w.charlie.id } }, w.now);
    expect(db.select().from(graderEmailLinks).all()).toEqual([expect.objectContaining({ email: "alias@example.test", userId: w.charlie.id, pendingGraderId: null })]);
  });

  it("a claimed pending grader is linked as its user", () => {
    db.update(pendingGraders).set({ claimedBy: w.charlie.id, claimedAt: w.now }).where(eq(pendingGraders.id, w.helper.id)).run();
    addGraderLink(db, w.admin, { email: "helper@example.test", target: { kind: "pending", pendingGraderId: w.helper.id } }, w.now);
    expect(db.select().from(graderEmailLinks).get()).toMatchObject({ userId: w.charlie.id, pendingGraderId: null });
  });

  it("refuses non-admins, a non-email, and a target that does not exist", () => {
    const grader = { id: w.alpha.id, role: "grader" as const };
    expect(() => addGraderLink(db, grader, { email: "a@example.test", target: { kind: "user", userId: w.bravo.id } }, w.now)).toThrow(AccessDeniedError);
    expect(() => listGraderLinks(db, grader)).toThrow(AccessDeniedError);
    expect(() => addGraderLink(db, w.admin, { email: "not an email", target: { kind: "user", userId: w.bravo.id } }, w.now)).toThrow(/email/);
    expect(() => addGraderLink(db, w.admin, { email: "a@example.test", target: { kind: "user", userId: 9999 } }, w.now)).toThrow(/not found/);
    expect(() => addGraderLink(db, w.admin, { email: "a@example.test", target: { kind: "pending", pendingGraderId: 9999 } }, w.now)).toThrow(/not found/);
    addGraderLink(db, w.admin, { email: "a@example.test", target: { kind: "user", userId: w.bravo.id } }, w.now);
    expect(() => removeGraderLink(db, grader, db.select().from(graderEmailLinks).get()!.id, w.now)).toThrow(AccessDeniedError);
  });

  it("refuses a link to a deactivated user, and an email that already is an account's (that one matches by itself)", () => {
    db.update(users).set({ active: false }).where(eq(users.id, w.charlie.id)).run();
    expect(() => addGraderLink(db, w.admin, { email: "c.alias@example.test", target: { kind: "user", userId: w.charlie.id } }, w.now)).toThrow(/deactivated/);
    expect(() => addGraderLink(db, w.admin, { email: "Grader.Alpha@example.test", target: { kind: "user", userId: w.bravo.id } }, w.now)).toThrow(/already/);
  });

  it("offers active app users and the course's unclaimed Excel names as targets", () => {
    const targets = linkTargets(db, w.courseId);
    expect(targets.users.map((u) => u.name)).toEqual(expect.arrayContaining(["Grader Alpha", "Grader Bravo", "Grader Charlie"]));
    expect(targets.pending).toEqual([{ id: w.helper.id, name: "Outside Helper" }]);
    db.update(pendingGraders).set({ claimedBy: w.charlie.id, claimedAt: w.now }).where(eq(pendingGraders.id, w.helper.id)).run();
    expect(linkTargets(db, w.courseId).pending).toEqual([]);
  });
});
