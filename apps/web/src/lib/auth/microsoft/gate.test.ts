import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db/db";
import { auditLog, invites, users } from "@/lib/db/schema";
import { BOOTSTRAP_EMAIL, insertUser, memoryDb, testEnv, legacyInvite } from "@/test/helpers";
import { setActive, setUserUpn } from "../users";
import { admitMicrosoftIdentity } from "./gate";
import type { MicrosoftIdentity } from "./oidc";

const TENANT = "11111111-2222-4333-8444-555555555555";
let seq = 0;

function ms(overrides: Partial<MicrosoftIdentity> = {}): MicrosoftIdentity {
  seq += 1;
  return { oid: `0000000${seq}-aaaa-4bbb-8ccc-dddddddddddd`, tid: TENANT, upn: `person${seq}@example.test`, email: `person${seq}@example.test`, name: `Person ${seq}`, ...overrides };
}

const tokenOf = (link: string) => link.split("/invite/")[1];

function msAudits(db: Db) {
  return db.select().from(auditLog).all().filter((a) => a.action === "login.microsoft");
}

describe("admitMicrosoftIdentity (the invite-only gate for Microsoft sign-in)", () => {
  let db: Db;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
  });

  function admin(overrides: Partial<typeof users.$inferInsert> = {}) {
    const row = insertUser(db, "admin", { adminSince: new Date(1000), ...overrides });
    return { id: row.id, role: row.role };
  }

  it("bootstraps the first admin by UPN and binds the Microsoft account", () => {
    const id = ms({ upn: BOOTSTRAP_EMAIL, email: "tayyab.other@example.test", name: "Boot Strap" });
    const result = admitMicrosoftIdentity(db, id, null);
    expect(result).toMatchObject({ ok: true, via: "bootstrap" });
    const [user] = db.select().from(users).all();
    expect(user).toMatchObject({ role: "admin", active: true, msOid: id.oid, username: BOOTSTRAP_EMAIL, fullName: "Boot Strap", moodleUserId: null, encMoodleToken: null });
    expect(user.adminSince).toBeInstanceOf(Date);
    expect(msAudits(db)[0].meta).toMatchObject({ result: "success", via: "bootstrap" });
  });

  it("bootstraps by the email claim too", () => {
    expect(admitMicrosoftIdentity(db, ms({ email: BOOTSTRAP_EMAIL }), null)).toMatchObject({ ok: true, via: "bootstrap" });
  });

  it("never bootstraps once another admin exists, by UPN or email claim", () => {
    admin({ email: "someone.else@example.test" });
    expect(admitMicrosoftIdentity(db, ms({ upn: "x@example.test", email: BOOTSTRAP_EMAIL.toUpperCase() }), null)).toEqual({ ok: false, reason: "not_invited" });
    expect(admitMicrosoftIdentity(db, ms({ upn: BOOTSTRAP_EMAIL }), null)).toEqual({ ok: false, reason: "not_invited" });
    expect(db.select().from(users).all()).toHaveLength(1);
  });

  it("never links an existing user by the email claim alone (only the UPN links)", () => {
    const user = insertUser(db, "admin", { email: "target.admin@example.test", username: "target.admin", adminSince: new Date(1000) });
    const result = admitMicrosoftIdentity(db, ms({ upn: "attacker@example.test", email: "Target.Admin@example.test" }), null);
    expect(result).toEqual({ ok: false, reason: "not_invited" });
    expect(db.select().from(users).where(eq(users.id, user.id)).get()?.msOid).toBeNull();
  });

  it("never links a sign-in to an account whose stored email = UPN is unvouched (a Moodle profile email its owner chose)", () => {
    const squatter = insertUser(db, "grader", { email: "victim@example.test", username: "squatter", emailVouched: false });
    expect(admitMicrosoftIdentity(db, ms({ upn: "victim@example.test", email: "victim@example.test" }), null)).toEqual({ ok: false, reason: "not_invited" });
    expect(db.select().from(users).where(eq(users.id, squatter.id)).get()?.msOid).toBeNull();
    // the same account still matches by its username (a Moodle account whose username is the UPN)
    insertUser(db, "grader", { email: "profile@example.test", username: "own.upn@example.test", emailVouched: false });
    expect(admitMicrosoftIdentity(db, ms({ upn: "own.upn@example.test" }), null)).toMatchObject({ ok: true, via: "existing" });
  });

  it("an unvouched Moodle account whose email is the UPN: refused, but the admin sees how to fix it; setting the UPN lets them in", () => {
    const admin = insertUser(db, "admin", { adminSince: new Date(1000) });
    const user = insertUser(db, "grader", { email: "moodle.grader@example.test", username: "mgrader", fullName: "Moodle Grader", emailVouched: false });
    const id = ms({ upn: "Moodle.Grader@example.test", email: "moodle.grader@example.test" });
    expect(admitMicrosoftIdentity(db, id, null)).toEqual({ ok: false, reason: "not_invited" });
    expect(db.select().from(auditLog).all().find((a) => a.action === "auth.ms_upn_needed")).toMatchObject({
      actorId: null,
      target: `user:${user.id}`,
      meta: {
        upn: "moodle.grader@example.test",
        name: "Moodle Grader",
        microsoftName: id.name,
        hint: "Check that this user really is moodle.grader@example.test (compare the names) before setting their TalTech username (UPN) in Admin → Users — the email was set by the account's owner.",
      },
    });
    setUserUpn(db, { id: admin.id, role: "admin" }, user.id, "moodle.grader@example.test", "moodle.grader@example.test");
    expect(admitMicrosoftIdentity(db, id, null)).toEqual({ ok: true, userId: user.id, via: "existing" });
  });

  it("the bootstrap-address exception: the username match wins, and a non-admin holding that email never links", () => {
    const boot = insertUser(db, "admin", { email: "boot.profile@example.test", username: BOOTSTRAP_EMAIL, emailVouched: false, adminSince: new Date(1000) });
    insertUser(db, "grader", { email: BOOTSTRAP_EMAIL, username: "squatter", emailVouched: false });
    expect(admitMicrosoftIdentity(db, ms({ upn: BOOTSTRAP_EMAIL }), null)).toEqual({ ok: true, userId: boot.id, via: "existing" });
    const other = memoryDb();
    insertUser(other, "admin", { email: "real.admin@example.test", adminSince: new Date(1000) });
    const squatter = insertUser(other, "grader", { email: BOOTSTRAP_EMAIL, username: "squatter2", emailVouched: false });
    expect(admitMicrosoftIdentity(other, ms({ upn: BOOTSTRAP_EMAIL }), null)).toEqual({ ok: false, reason: "not_invited" });
    expect(other.select().from(users).where(eq(users.id, squatter.id)).get()?.msOid).toBeNull();
  });

  it("no such note for a UPN nobody has", () => {
    insertUser(db, "admin", { adminSince: new Date(1000) });
    admitMicrosoftIdentity(db, ms({ upn: "stranger@example.test" }), null);
    expect(db.select().from(auditLog).all().find((a) => a.action === "auth.ms_upn_needed")).toBeUndefined();
  });

  it("an unvouched account whose email is the configured bootstrap address (operator-typed) still links by it", () => {
    const boot = insertUser(db, "admin", { email: BOOTSTRAP_EMAIL, username: "moodle.short", emailVouched: false, adminSince: new Date(1000) });
    expect(admitMicrosoftIdentity(db, ms({ upn: BOOTSTRAP_EMAIL.toUpperCase() }), null)).toEqual({ ok: true, userId: boot.id, via: "existing" });
  });

  it("matches an existing user by stored email = UPN, binds the object id (audited), then by the object id first", () => {
    const user = insertUser(db, "grader", { email: "first.last@example.test", username: "first.last" });
    const id = ms({ upn: "first.last@example.test", email: null });
    expect(admitMicrosoftIdentity(db, id, null)).toEqual({ ok: true, userId: user.id, via: "existing" });
    expect(db.select().from(users).where(eq(users.id, user.id)).get()?.msOid).toBe(id.oid);
    expect(db.select().from(auditLog).all().map((a) => a.action)).toContain("auth.ms_bound");
    // Renamed in Entra later: the bound object id still finds the account.
    expect(admitMicrosoftIdentity(db, { ...id, upn: "renamed@example.test", email: "renamed@example.test" }, null)).toEqual({ ok: true, userId: user.id, via: "existing" });
  });

  it("S33: an existing user's chosen name survives Microsoft sign-ins (only a new account takes Microsoft's name)", () => {
    const user = insertUser(db, "grader", { email: "chosen@example.test", username: "chosen@example.test", fullName: "Chosen Name" });
    const id = ms({ upn: "chosen@example.test", name: "Directory Name" });
    expect(admitMicrosoftIdentity(db, id, null)).toEqual({ ok: true, userId: user.id, via: "existing" });
    expect(admitMicrosoftIdentity(db, id, null)).toEqual({ ok: true, userId: user.id, via: "existing" });
    expect(db.select().from(users).where(eq(users.id, user.id)).get()).toMatchObject({ fullName: "Chosen Name", msOid: id.oid });
  });

  it("on binding, a user without a Moodle account keeps the UPN as username; a Moodle-bound user keeps theirs", () => {
    const loose = insertUser(db, "grader", { email: "loose@example.test", username: "legacy-name", moodleUserId: null });
    admitMicrosoftIdentity(db, ms({ upn: "loose@example.test" }), null);
    expect(db.select().from(users).where(eq(users.id, loose.id)).get()?.username).toBe("loose@example.test");
    const bound = insertUser(db, "grader", { email: "bound@example.test", username: "bound.moodle", moodleUserId: 6001 });
    admitMicrosoftIdentity(db, ms({ upn: "bound@example.test" }), null);
    expect(db.select().from(users).where(eq(users.id, bound.id)).get()?.username).toBe("bound.moodle");
  });

  it("matches the stored username (a Uni-ID user whose Moodle username is the UPN)", () => {
    const user = insertUser(db, "grader", { email: "profile.mail@example.test", username: "uni.id@example.test" });
    expect(admitMicrosoftIdentity(db, ms({ upn: "uni.id@example.test", email: "Uni.Id@Example.test" }), null)).toMatchObject({ ok: true, userId: user.id });
  });

  it("refuses an account already bound to another Microsoft account (identity_mismatch), changing nothing", () => {
    const user = insertUser(db, "grader", { email: "first.last@example.test", msOid: "99999999-aaaa-4bbb-8ccc-dddddddddddd" });
    expect(admitMicrosoftIdentity(db, ms({ upn: "first.last@example.test" }), null)).toEqual({ ok: false, reason: "identity_mismatch" });
    expect(db.select().from(users).where(eq(users.id, user.id)).get()?.msOid).toBe("99999999-aaaa-4bbb-8ccc-dddddddddddd");
    expect(msAudits(db)[0].meta).toMatchObject({ result: "refused", reason: "identity_mismatch" });
  });

  it("re-reads deactivation and governance state: a deactivated user is refused, a removed admin signs in as a grader", () => {
    const boss = admin();
    const target = insertUser(db, "grader", { email: "gone@example.test" });
    setActive(db, boss, target.id, false);
    expect(admitMicrosoftIdentity(db, ms({ upn: "gone@example.test" }), null)).toEqual({ ok: false, reason: "deactivated" });
    const demoted = insertUser(db, "grader", { email: "was.admin@example.test", adminSince: null });
    expect(admitMicrosoftIdentity(db, ms({ upn: "was.admin@example.test" }), null)).toMatchObject({ ok: true, userId: demoted.id });
    expect(db.select().from(users).where(eq(users.id, demoted.id)).get()?.role).toBe("grader");
  });

  it("an invite bound to the UPN creates the user with the invite's role and binds the object id", () => {
    const boss = admin();
    const { link, invite } = legacyInvite(db, boss, { role: "grader", boundEmail: "new.grader@example.test" });
    const id = ms({ upn: "new.grader@example.test", email: "n.grader@example.test" });
    expect(admitMicrosoftIdentity(db, id, tokenOf(link))).toMatchObject({ ok: true, via: "invite" });
    const user = db.select().from(users).where(eq(users.msOid, id.oid)).get()!;
    expect(user).toMatchObject({ role: "grader", email: "n.grader@example.test", username: "new.grader@example.test", invitedBy: boss.id, moodleUserId: null });
    expect(db.select().from(invites).where(eq(invites.id, invite.id)).get()?.usedBy).toBe(user.id);
  });

  it("an invite bound to the email claim works too; a bound invite for someone else is refused", () => {
    const boss = admin();
    const ok = legacyInvite(db, boss, { role: "admin", boundEmail: "mail@example.test" });
    expect(admitMicrosoftIdentity(db, ms({ upn: "upn@example.test", email: "mail@example.test" }), tokenOf(ok.link))).toMatchObject({ ok: true, via: "invite" });
    const other = legacyInvite(db, boss, { role: "grader", boundEmail: "bound@example.test" });
    expect(admitMicrosoftIdentity(db, ms(), tokenOf(other.link))).toEqual({ ok: false, reason: "email_mismatch" });
  });

  it("an invite whose email claim is another user's email is refused cleanly (no 500); the invite stays usable", () => {
    const boss = admin();
    const existing = insertUser(db, "grader", { email: "john.doe@example.test", username: "john.doe" });
    const { link, invite } = legacyInvite(db, boss, { role: "grader" });
    const id = ms({ upn: "jdoe@example.test", email: "john.doe@example.test" });
    expect(admitMicrosoftIdentity(db, id, tokenOf(link))).toEqual({ ok: false, reason: "identity_mismatch" });
    expect(db.select().from(invites).where(eq(invites.id, invite.id)).get()).toMatchObject({ usedBy: null, usedAt: null });
    expect(db.select().from(users).where(eq(users.id, existing.id)).get()?.msOid).toBeNull();
    expect(msAudits(db).at(-1)?.meta).toMatchObject({ result: "refused", reason: "email_taken", inviteId: invite.id });
    // The same invite still works for an account whose addresses are free.
    expect(admitMicrosoftIdentity(db, ms({ upn: "fresh@example.test", email: "fresh@example.test" }), tokenOf(link))).toMatchObject({ ok: true, via: "invite" });
  });

  it("bootstrapping by the email claim never collides with someone else's account either", () => {
    insertUser(db, "grader", { email: BOOTSTRAP_EMAIL, username: "someone" });
    expect(admitMicrosoftIdentity(db, ms({ upn: "other@example.test", email: BOOTSTRAP_EMAIL }), null)).toEqual({ ok: false, reason: "identity_mismatch" });
  });

  it("refuses everyone else with the generic not-invited reason and stores nothing but one audit entry", () => {
    admin();
    const before = db.select().from(users).all().length;
    expect(admitMicrosoftIdentity(db, ms({ upn: "stranger@example.test", email: "stranger@example.test" }), null)).toEqual({ ok: false, reason: "not_invited" });
    expect(admitMicrosoftIdentity(db, ms(), "bogus-invite-token-000000000000")).toEqual({ ok: false, reason: "not_invited" });
    expect(db.select().from(users).all()).toHaveLength(before);
    const entries = msAudits(db);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ actorId: null, target: "email:stranger@example.test" });
    expect(entries[0].meta).toMatchObject({ result: "refused", reason: "not_invited" });
  });

  it("a hand-off identity that differs from the typed email is allowed: the gate decides on Microsoft's identity and notes it", () => {
    const user = insertUser(db, "grader", { email: "real.account@example.test" });
    const result = admitMicrosoftIdentity(db, ms({ upn: "real.account@example.test" }), null, { loginHint: "typed.other@example.test" });
    expect(result).toEqual({ ok: true, userId: user.id, via: "existing" });
    expect(msAudits(db)[0].meta).toMatchObject({ result: "success", handoffEmailDiffers: true });
  });
});
