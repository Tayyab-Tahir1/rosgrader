import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db/db";
import { auditLog, invites, users } from "@/lib/db/schema";
import { BOOTSTRAP_EMAIL, identity, insertUser, memoryDb, testEnv } from "@/test/helpers";
import { admitIdentity } from "./gate";
import { createInvite, revokeInvite } from "./invites";

const DAY = 24 * 60 * 60 * 1000;

function tokenOf(link: string): string {
  return link.split("/invite/")[1];
}

describe("admitIdentity", () => {
  let db: Db;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
  });

  function adminActor() {
    const admin = insertUser(db, "admin");
    return { id: admin.id, role: admin.role };
  }

  it("creates the bootstrap admin when no admin exists", () => {
    const result = admitIdentity(db, identity({ email: BOOTSTRAP_EMAIL }));
    expect(result).toMatchObject({ ok: true, via: "bootstrap" });
    const [user] = db.select().from(users).all();
    expect(user).toMatchObject({ role: "admin", active: true, email: BOOTSTRAP_EMAIL });
    expect(db.select().from(auditLog).all().map((a) => a.action)).toContain("auth.bootstrap_admin");
  });

  it("the bootstrap admin's email is vouched only when it is the configured (operator-typed) address; unvouched still signs in as admin", () => {
    admitIdentity(db, identity({ email: BOOTSTRAP_EMAIL.toUpperCase() }));
    expect(db.select({ v: users.emailVouched }).from(users).get()).toEqual({ v: true });
    const other = memoryDb();
    admitIdentity(other, identity({ moodleUserId: 7777, username: BOOTSTRAP_EMAIL, email: "profile.mail@example.test" }));
    const [admin] = other.select().from(users).all();
    expect(admin).toMatchObject({ role: "admin", emailVouched: false });
    expect(admitIdentity(other, identity({ moodleUserId: 7777, username: BOOTSTRAP_EMAIL, email: "profile.mail@example.test" }))).toEqual({ ok: true, userId: admin.id, via: "existing" });
  });

  it("matches the bootstrap email case-insensitively", () => {
    const result = admitIdentity(db, identity({ email: BOOTSTRAP_EMAIL.toUpperCase() }));
    expect(result).toMatchObject({ ok: true, via: "bootstrap" });
    expect(db.select().from(users).all()[0].email).toBe(BOOTSTRAP_EMAIL);
  });

  it("does not re-bootstrap once an admin exists", () => {
    insertUser(db, "admin");
    const result = admitIdentity(db, identity({ email: BOOTSTRAP_EMAIL }));
    expect(result).toEqual({ ok: false, reason: "not_invited" });
  });

  it("refuses an uninvited identity and stores only an audit entry", () => {
    const result = admitIdentity(db, identity({ email: "stranger@example.test" }));
    expect(result).toEqual({ ok: false, reason: "not_invited" });
    expect(db.select().from(users).all()).toHaveLength(0);
    const [entry] = db.select().from(auditLog).all();
    expect(entry).toMatchObject({ action: "auth.refused", actorId: null });
    expect(entry.meta).toMatchObject({ reason: "not_invited" });
  });

  it("admits an active user, refreshing the profile; the Moodle token is never kept on the user (S14)", () => {
    const existing = insertUser(db, "grader", { email: "grader.alpha@example.test", fullName: "Old" });
    const result = admitIdentity(
      db,
      identity({ email: "Grader.Alpha@example.test", fullName: "Grader Alpha", moodleToken: "tok-123" }),
    );
    expect(result).toEqual({ ok: true, userId: existing.id, via: "existing" });
    const user = db.select().from(users).where(eq(users.id, existing.id)).get()!;
    expect(user.fullName).toBe("Grader Alpha");
    expect(user.lastLoginAt).toBeInstanceOf(Date);
    expect(user.encMoodleToken).toBeNull();
  });

  it("refuses a deactivated user", () => {
    insertUser(db, "grader", { email: "gone@example.test", active: false });
    const result = admitIdentity(db, identity({ email: "gone@example.test" }));
    expect(result).toEqual({ ok: false, reason: "deactivated" });
  });

  it("creates a user with the invite's role and marks the invite used", () => {
    const actor = adminActor();
    const { link, invite } = createInvite(db, actor, { role: "grader" });
    const result = admitIdentity(db, identity({ email: "new.grader@example.test" }), tokenOf(link));
    expect(result).toMatchObject({ ok: true, via: "invite" });
    const user = db.select().from(users).where(eq(users.email, "new.grader@example.test")).get()!;
    expect(user).toMatchObject({ role: "grader", active: true, invitedBy: actor.id });
    const row = db.select().from(invites).where(eq(invites.id, invite.id)).get()!;
    expect(row.usedBy).toBe(user.id);
    expect(row.usedAt).toBeInstanceOf(Date);
  });

  it("creates an admin from an admin invite", () => {
    const { link } = createInvite(db, adminActor(), { role: "admin" });
    admitIdentity(db, identity({ email: "second.admin@example.test" }), tokenOf(link));
    expect(db.select().from(users).where(eq(users.email, "second.admin@example.test")).get()?.role).toBe("admin");
  });

  it("refuses an unknown invite token as not invited", () => {
    const result = admitIdentity(db, identity(), "bogus-token");
    expect(result).toEqual({ ok: false, reason: "not_invited" });
  });

  it("refuses an expired invite", () => {
    const created = new Date("2026-10-01T10:00:00Z");
    const { link } = createInvite(db, adminActor(), { role: "grader", expiresInDays: 7 }, created);
    const later = new Date(created.getTime() + 7 * DAY + 1);
    const result = admitIdentity(db, identity(), tokenOf(link), later);
    expect(result).toEqual({ ok: false, reason: "invite_expired" });
    expect(db.select().from(users).all()).toHaveLength(1);
  });

  it("refuses a revoked invite", () => {
    const actor = adminActor();
    const { link, invite } = createInvite(db, actor, { role: "grader" });
    revokeInvite(db, actor, invite.id);
    expect(admitIdentity(db, identity(), tokenOf(link))).toEqual({ ok: false, reason: "invite_revoked" });
  });

  it("allows an invite to be used only once", () => {
    const { link } = createInvite(db, adminActor(), { role: "grader" });
    expect(admitIdentity(db, identity(), tokenOf(link))).toMatchObject({ ok: true });
    expect(admitIdentity(db, identity(), tokenOf(link))).toEqual({ ok: false, reason: "invite_used" });
    expect(db.select().from(users).all()).toHaveLength(2);
  });

  it("refuses a bound invite for a different email", () => {
    const { link } = createInvite(db, adminActor(), { role: "grader", boundEmail: "bound@example.test" });
    const result = admitIdentity(db, identity({ email: "other@example.test" }), tokenOf(link));
    expect(result).toEqual({ ok: false, reason: "email_mismatch" });
    expect(db.select().from(users).all()).toHaveLength(1);
  });

  it("accepts a bound invite regardless of email case", () => {
    const { link } = createInvite(db, adminActor(), { role: "grader", boundEmail: "Bound.Person@Example.test" });
    const result = admitIdentity(db, identity({ email: "BOUND.person@example.TEST" }), tokenOf(link));
    expect(result).toMatchObject({ ok: true, via: "invite" });
    expect(db.select().from(users).where(eq(users.email, "bound.person@example.test")).get()).toBeTruthy();
  });

  it("does not let a deactivated user in through a fresh invite", () => {
    const actor = adminActor();
    insertUser(db, "grader", { email: "gone@example.test", active: false });
    const { link } = createInvite(db, actor, { role: "grader" });
    expect(admitIdentity(db, identity({ email: "gone@example.test" }), tokenOf(link))).toEqual({
      ok: false,
      reason: "deactivated",
    });
  });

  it("refuses cleanly and rolls back the new user if the invite claim loses a race", () => {
    const { link } = createInvite(db, adminActor(), { role: "grader" });
    db.run(sql`CREATE TRIGGER lose_race BEFORE UPDATE ON invites BEGIN SELECT RAISE(IGNORE); END`);
    const result = admitIdentity(db, identity({ email: "racer@example.test" }), tokenOf(link));
    expect(result).toEqual({ ok: false, reason: "invite_used" });
    expect(db.select().from(users).where(eq(users.email, "racer@example.test")).get()).toBeUndefined();
    const refusal = db.select().from(auditLog).where(eq(auditLog.action, "auth.refused")).get()!;
    expect(refusal.meta).toMatchObject({ reason: "invite_used" });
  });

  it("audits every refusal with its reason", () => {
    const { link, invite } = createInvite(db, adminActor(), { role: "grader", boundEmail: "a@example.test" });
    admitIdentity(db, identity({ email: "b@example.test" }), tokenOf(link));
    const refusal = db.select().from(auditLog).where(eq(auditLog.action, "auth.refused")).get()!;
    expect(refusal.meta).toMatchObject({ reason: "email_mismatch", inviteId: invite.id });
  });
});

describe("invites and their creator's rights", () => {
  let db: Db;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
  });

  function twoAdmins() {
    const a = insertUser(db, "admin");
    const b = insertUser(db, "admin");
    return { a: { id: a.id, role: a.role }, b: { id: b.id, role: b.role } };
  }

  it("refuses an invite whose creator was deactivated behind the revocation", () => {
    const { a } = twoAdmins();
    const { link } = createInvite(db, a, { role: "admin" });
    db.update(users).set({ active: false }).where(eq(users.id, a.id)).run();
    expect(admitIdentity(db, identity(), tokenOf(link))).toEqual({ ok: false, reason: "invite_revoked" });
    expect(db.select().from(users).all()).toHaveLength(2);
  });

  it("refuses an invite whose creator is no longer an admin", () => {
    const { a } = twoAdmins();
    const { link } = createInvite(db, a, { role: "grader" });
    db.update(users).set({ role: "grader" }).where(eq(users.id, a.id)).run();
    expect(admitIdentity(db, identity(), tokenOf(link))).toEqual({ ok: false, reason: "invite_revoked" });
  });
});

describe("binding accounts to the Moodle identity", () => {
  let db: Db;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
  });

  const userByEmail = (email: string) => db.select().from(users).where(eq(users.email, email)).get();

  it("binds moodleUserId and username on first login and keeps them", () => {
    insertUser(db, "grader", { email: "g@example.test", username: "placeholder", moodleUserId: null });
    admitIdentity(db, identity({ email: "g@example.test", moodleUserId: 7001, username: "gfirst", fullName: "G First" }));
    expect(userByEmail("g@example.test")).toMatchObject({ moodleUserId: 7001, username: "gfirst", fullName: "G First" });
    admitIdentity(db, identity({ email: "g@example.test", moodleUserId: 7001, username: "renamed", fullName: "G Renamed" }));
    expect(userByEmail("g@example.test")).toMatchObject({ moodleUserId: 7001, username: "gfirst", fullName: "G Renamed" });
  });

  it("refuses a matching email with a different Moodle account, audited", () => {
    insertUser(db, "grader", { email: "g@example.test", moodleUserId: 7001, username: "gfirst" });
    const result = admitIdentity(db, identity({ email: "g@example.test", moodleUserId: 9999 }));
    expect(result).toEqual({ ok: false, reason: "identity_mismatch" });
    expect(userByEmail("g@example.test")?.moodleUserId).toBe(7001);
    const refusal = db.select().from(auditLog).where(eq(auditLog.action, "auth.refused")).get();
    expect(refusal?.meta).toMatchObject({ reason: "identity_mismatch" });
  });

  it("binds the bootstrap admin on first login and refuses a different account later", () => {
    admitIdentity(db, identity({ email: BOOTSTRAP_EMAIL, moodleUserId: 42 }));
    expect(userByEmail(BOOTSTRAP_EMAIL)?.moodleUserId).toBe(42);
    expect(admitIdentity(db, identity({ email: BOOTSTRAP_EMAIL, moodleUserId: 43 }))).toEqual({ ok: false, reason: "identity_mismatch" });
  });

  it("refuses an invite for a Moodle account already bound to another user", () => {
    const admin = insertUser(db, "admin");
    insertUser(db, "grader", { email: "first@example.test", moodleUserId: 5555 });
    const { link } = createInvite(db, { id: admin.id, role: "admin" }, { role: "grader" });
    const result = admitIdentity(db, identity({ email: "second@example.test", moodleUserId: 5555 }), tokenOf(link));
    expect(result).toEqual({ ok: false, reason: "identity_mismatch" });
    expect(userByEmail("second@example.test")).toBeUndefined();
  });

  describe("Microsoft login that differs from the Moodle profile email", () => {
    const LOGIN = "uni.id@example.test";
    const adminActor = () => {
      const admin = insertUser(db, "admin");
      return { id: admin.id, role: admin.role };
    };
    const login = (overrides: Parameters<typeof identity>[0] = {}) =>
      identity({ email: "profile.mail@example.test", username: LOGIN.toUpperCase(), ...overrides });

    it("bootstraps the configured admin when it equals the Moodle username", () => {
      process.env.ROSGRADER_BOOTSTRAP_ADMIN_EMAIL = LOGIN;
      expect(admitIdentity(db, login())).toMatchObject({ ok: true, via: "bootstrap" });
      expect(db.select().from(users).all()[0]).toMatchObject({ role: "admin", email: "profile.mail@example.test" });
    });

    it("admits an invite bound to the Moodle username", () => {
      const actor = adminActor();
      const { link } = createInvite(db, actor, { role: "grader", boundEmail: LOGIN });
      expect(admitIdentity(db, login(), tokenOf(link))).toMatchObject({ ok: true, via: "invite" });
    });

    it("still refuses an invite bound to neither the profile email nor the username", () => {
      const actor = adminActor();
      const { link } = createInvite(db, actor, { role: "grader", boundEmail: "someone.else@example.test" });
      expect(admitIdentity(db, login(), tokenOf(link))).toEqual({ ok: false, reason: "email_mismatch" });
    });

    it("admits an existing user whose stored email is the Moodle username", () => {
      const existing = insertUser(db, "grader", { email: LOGIN });
      expect(admitIdentity(db, login())).toMatchObject({ ok: true, via: "existing", userId: existing.id });
    });
  });
});
