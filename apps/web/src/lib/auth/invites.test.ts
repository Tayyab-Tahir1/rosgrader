import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { sha256 } from "@/lib/crypto";
import type { Db } from "@/lib/db/db";
import { auditLog, invites, users } from "@/lib/db/schema";
import { identity, insertUser, memoryDb, testEnv } from "@/test/helpers";
import { admitIdentity } from "./gate";
import { createInvite, listInvites, previewInvite, revokeInvite } from "./invites";
import { AccessDeniedError, type Actor } from "./types";

const DAY = 24 * 60 * 60 * 1000;

describe("invites", () => {
  let db: Db;
  let admin: Actor;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
    const u = insertUser(db, "admin", { fullName: "Admin One" });
    admin = { id: u.id, role: u.role };
  });

  it("returns the plain link once and stores only the token hash", () => {
    const now = new Date("2026-10-01T08:00:00Z");
    const { link, invite } = createInvite(db, admin, { role: "grader", boundEmail: "new@example.test" }, now);
    expect(link).toMatch(/^https:\/\/rosgrader\.example\.test\/invite\/[\w-]{43}$/);
    const token = link.split("/invite/")[1];
    const row = db.select().from(invites).where(eq(invites.id, invite.id)).get()!;
    expect(row.tokenHash).toBe(sha256(token));
    expect(JSON.stringify(row)).not.toContain(token);
    expect(row.expiresAt.getTime()).toBe(now.getTime() + 7 * DAY);
    expect(db.select().from(auditLog).all().map((a) => a.action)).toContain("invite.create");
  });

  it("normalises the bound email and honours a custom expiry", () => {
    const now = new Date("2026-10-01T08:00:00Z");
    const { invite } = createInvite(db, admin, { role: "admin", boundEmail: " New.Admin@Example.TEST ", expiresInDays: 2 }, now);
    expect(invite.boundEmail).toBe("new.admin@example.test");
    expect(invite.expiresAt.getTime()).toBe(now.getTime() + 2 * DAY);
  });

  it("rejects an expiry outside 1..30 days", () => {
    expect(() => createInvite(db, admin, { role: "grader", boundEmail: "x@example.test", expiresInDays: 0 })).toThrow();
    expect(() => createInvite(db, admin, { role: "grader", boundEmail: "x@example.test", expiresInDays: 31 })).toThrow();
  });

  it("lists invites with pending/used/expired/revoked status", () => {
    const t0 = new Date("2026-10-01T08:00:00Z");
    const pending = createInvite(db, admin, { role: "grader", boundEmail: "p@example.test" }, t0);
    const used = createInvite(db, admin, { role: "grader", boundEmail: "u@example.test" }, t0);
    const expired = createInvite(db, admin, { role: "grader", boundEmail: "e@example.test", expiresInDays: 1 }, t0);
    const revoked = createInvite(db, admin, { role: "admin", boundEmail: "r@example.test" }, t0);
    admitIdentity(db, identity({ email: "u@example.test" }), used.link.split("/invite/")[1], t0);
    revokeInvite(db, admin, revoked.invite.id, t0);

    const now = new Date(t0.getTime() + 2 * DAY);
    const byId = new Map(listInvites(db, admin, now).map((i) => [i.id, i]));
    expect(byId.get(pending.invite.id)?.status).toBe("pending");
    expect(byId.get(used.invite.id)?.status).toBe("used");
    expect(byId.get(expired.invite.id)?.status).toBe("expired");
    expect(byId.get(revoked.invite.id)?.status).toBe("revoked");
    expect(byId.get(pending.invite.id)?.createdByName).toBe("Admin One");
    expect(byId.get(used.invite.id)?.usedByName).toMatch(/Synthetic Person/);
    expect(JSON.stringify([...byId.values()])).not.toContain("tokenHash");
  });

  it("cannot revoke an invite that was already used", () => {
    const { link, invite } = createInvite(db, admin, { role: "grader", boundEmail: "u@example.test" });
    admitIdentity(db, identity({ email: "u@example.test" }), link.split("/invite/")[1]);
    expect(() => revokeInvite(db, admin, invite.id)).toThrow(/used/);
  });

  it("is admin-only", () => {
    const g = insertUser(db, "grader");
    const grader: Actor = { id: g.id, role: "grader" };
    expect(() => createInvite(db, grader, { role: "grader", boundEmail: "x@example.test" })).toThrow(AccessDeniedError);
    expect(() => listInvites(db, grader)).toThrow(AccessDeniedError);
    const { invite } = createInvite(db, admin, { role: "grader", boundEmail: "x@example.test" });
    expect(() => revokeInvite(db, grader, invite.id)).toThrow(AccessDeniedError);
  });

  it("re-checks the actor against the database, not the claimed role", () => {
    const g = insertUser(db, "grader");
    expect(() => createInvite(db, { id: g.id, role: "admin" }, { role: "admin", boundEmail: "x@example.test" })).toThrow(AccessDeniedError);
    const inactive = insertUser(db, "admin", { active: false });
    expect(() => createInvite(db, { id: inactive.id, role: "admin" }, { role: "grader", boundEmail: "x@example.test" })).toThrow(AccessDeniedError);
  });

  it("previews an invite by token without exposing the hash", () => {
    const { link } = createInvite(db, admin, { role: "grader", boundEmail: "x@example.test" });
    const preview = previewInvite(db, link.split("/invite/")[1]);
    expect(preview).toEqual({ role: "grader", invitedByName: "Admin One", status: "pending", boundEmail: "x@example.test", expiresAt: expect.any(Date), suggestedName: null });
    expect(previewInvite(db, "unknown")).toBeNull();
  });

  it("previews an invite as revoked once its creator is no longer an active admin", () => {
    const { link } = createInvite(db, admin, { role: "grader", boundEmail: "x@example.test" });
    db.update(users).set({ active: false }).where(eq(users.id, admin.id)).run();
    expect(previewInvite(db, link.split("/invite/")[1])?.status).toBe("revoked");
  });
});
