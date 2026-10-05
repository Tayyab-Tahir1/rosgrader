import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { sha256 } from "@/lib/crypto";
import type { Db } from "@/lib/db/db";
import { auditLog, invites, mailOutbox } from "@/lib/db/schema";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { clearFinishedInvites, createEmailedInvite, createInvite, deleteInvite, listInvites, pendingInviteSummary, resendPendingInvites, revokeInvite } from "./invites";
import { AccessDeniedError, type Actor } from "./types";

const T0 = new Date("2026-10-01T08:00:00Z");
const LATER = new Date("2026-10-03T08:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

let db: Db;
let admin: Actor;
beforeEach(() => {
  testEnv();
  db = memoryDb();
  admin = { id: insertUser(db, "admin", { fullName: "Admin One" }).id, role: "admin" };
});

const emailed = (email: string, days = 7) => createEmailedInvite(db, admin, { role: "grader", email, expiresInDays: days }, T0).invite;
const actions = () => db.select().from(auditLog).all().map((a) => a.action);

describe("createInvite (S33)", () => {
  it("requires an email and refuses one that is already an account's email or username", () => {
    expect(() => createInvite(db, admin, { role: "grader" }, T0)).toThrow(expect.objectContaining({ code: "email_required", message: "Enter the person's email address." }));
    expect(() => createInvite(db, admin, { role: "grader", boundEmail: "  " }, T0)).toThrow(expect.objectContaining({ code: "email_required" }));
    insertUser(db, "grader", { email: "held@example.test", username: "Held.Name@example.test" });
    expect(() => createInvite(db, admin, { role: "grader", boundEmail: "HELD@example.test" }, T0)).toThrow(expect.objectContaining({ code: "already_a_user" }));
    expect(() => createInvite(db, admin, { role: "grader", boundEmail: "held.name@example.test" }, T0)).toThrow(expect.objectContaining({ code: "already_a_user" }));
    expect(() => createEmailedInvite(db, admin, { role: "grader", email: "held.name@example.test" }, T0)).toThrow(expect.objectContaining({ code: "already_a_user" }));
  });

  it("the emailed invite carries the sign-in email", () => {
    emailed("new@example.test");
    expect(db.select().from(mailOutbox).get()!.template).toBe("invite");
  });
});

describe("deleteInvite / clearFinishedInvites", () => {
  it("deletes revoked and expired invites only, cancelling a still-queued mail, and audits it", () => {
    const revoked = emailed("r@example.test");
    const expired = emailed("e@example.test", 1);
    const pending = emailed("p@example.test");
    revokeInvite(db, admin, revoked.id, T0);
    expect(() => deleteInvite(db, admin, pending.id, LATER)).toThrow(expect.objectContaining({ code: "invite_active" }));
    db.update(invites).set({ usedAt: T0 }).where(eq(invites.id, pending.id)).run();
    expect(() => deleteInvite(db, admin, pending.id, LATER)).toThrow(expect.objectContaining({ code: "invite_used" }));
    deleteInvite(db, admin, revoked.id, LATER);
    deleteInvite(db, admin, expired.id, LATER);
    expect(listInvites(db, admin, LATER).map((i) => i.id)).toEqual([pending.id]);
    expect(db.select().from(mailOutbox).all().map((m) => m.toAddress)).toEqual(["p@example.test"]);
    expect(actions().filter((a) => a === "invite.delete")).toHaveLength(2);
    expect(() => deleteInvite(db, admin, 9999, LATER)).toThrow(expect.objectContaining({ code: "not_found" }));
  });

  it("clears every revoked and expired invite at once and keeps pending and used ones", () => {
    const keepPending = emailed("p@example.test");
    const used = emailed("u@example.test", 1);
    db.update(invites).set({ usedAt: T0 }).where(eq(invites.id, used.id)).run();
    emailed("e1@example.test", 1);
    emailed("e2@example.test", 1);
    revokeInvite(db, admin, emailed("r@example.test").id, T0);
    expect(clearFinishedInvites(db, admin, LATER)).toBe(3);
    expect(listInvites(db, admin, LATER).map((i) => i.id).sort()).toEqual([keepPending.id, used.id].sort());
    expect(db.select().from(auditLog).where(eq(auditLog.action, "invite.clear")).get()?.meta).toEqual({ count: 3 });
    expect(clearFinishedInvites(db, admin, LATER)).toBe(0);
  });

  it("is admin-only", () => {
    const g: Actor = { id: insertUser(db, "grader").id, role: "grader" };
    expect(() => deleteInvite(db, g, 1, LATER)).toThrow(AccessDeniedError);
    expect(() => clearFinishedInvites(db, g, LATER)).toThrow(AccessDeniedError);
    expect(() => resendPendingInvites(db, g, null, LATER)).toThrow(AccessDeniedError);
  });
});

describe("resendPendingInvites / pendingInviteSummary", () => {
  it("re-mails only pending bound invites sent with the old wording, and counts the unbound ones (round 3 M1)", () => {
    const old = emailed("a@example.test");
    db.update(invites).set({ instructions: null }).where(eq(invites.id, old.id)).run();
    const fresh = emailed("b@example.test");
    expect(fresh.instructions).toBe(2);
    expect(createInvite(db, admin, { role: "grader", boundEmail: "pasted@example.test" }, T0).invite.instructions).toBe(2);
    db.insert(invites).values({ tokenHash: sha256("legacy"), role: "grader", boundEmail: null, createdBy: admin.id, createdAt: T0, expiresAt: new Date(T0.getTime() + 7 * DAY) }).run();
    const revoked = emailed("c@example.test");
    db.update(invites).set({ instructions: null }).where(eq(invites.id, revoked.id)).run();
    revokeInvite(db, admin, revoked.id, T0);
    expect(pendingInviteSummary(db, LATER)).toEqual({ old: 1, unbound: 1 });
    expect(resendPendingInvites(db, admin, "IAS0220", LATER)).toEqual({ sent: 1, unbound: 1 });
    expect(db.select().from(invites).where(eq(invites.id, old.id)).get()!.revokedAt).toEqual(LATER);
    expect(db.select().from(invites).where(eq(invites.id, fresh.id)).get()!.revokedAt).toBeNull();
    expect(pendingInviteSummary(db, LATER)).toEqual({ old: 0, unbound: 1 });
    expect(db.select().from(invites).all().filter((i) => i.revokedAt === null && i.usedAt === null && i.boundEmail).every((i) => i.instructions === 2)).toBe(true);
    expect(db.select().from(auditLog).where(eq(auditLog.action, "invite.resend_bulk")).get()?.meta).toEqual({ sent: 1, unbound: 1 });
  });

  it("skips an invite whose email became an account meanwhile", () => {
    db.update(invites).set({ instructions: null }).where(eq(invites.id, emailed("a@example.test").id)).run();
    insertUser(db, "grader", { email: "a@example.test" });
    expect(resendPendingInvites(db, admin, null, LATER)).toEqual({ sent: 0, unbound: 0 });
  });
});
