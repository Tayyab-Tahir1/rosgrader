import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db/db";
import { auditLog, invites, mailOutbox, sessions, users } from "@/lib/db/schema";
import { renderQueued } from "@/lib/mail/outbox";
import { identity, insertUser, memoryDb, testEnv } from "@/test/helpers";
import { admitIdentity } from "./gate";
import { createInvite } from "./invites";
import { createSession } from "./session";
import { AccessDeniedError, type Actor, DomainError } from "./types";
import { admitMicrosoftIdentity } from "./microsoft/gate";
import { changeRole, listUsers, setActive, setGraderCode, setUserGraderCode, setUserUpn } from "./users";

describe("user administration", () => {
  let db: Db;
  let admin: Actor;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
    const u = insertUser(db, "admin");
    admin = { id: u.id, role: "admin" };
  });

  const roleOf = (id: number) => db.select().from(users).where(eq(users.id, id)).get()?.role;
  const activeOf = (id: number) => db.select().from(users).where(eq(users.id, id)).get()?.active;

  it("promotes and demotes users and audits the change", () => {
    const g = insertUser(db, "grader");
    changeRole(db, admin, g.id, "admin");
    expect(roleOf(g.id)).toBe("admin");
    changeRole(db, admin, g.id, "grader");
    expect(roleOf(g.id)).toBe("grader");
    const actions = db.select().from(auditLog).all().map((a) => a.action);
    expect(actions.filter((a) => a === "user.role")).toHaveLength(2);
  });

  it("never demotes the last active admin", () => {
    expect(() => changeRole(db, admin, admin.id, "grader")).toThrow(DomainError);
    expect(roleOf(admin.id)).toBe("admin");
  });

  it("never deactivates the last active admin", () => {
    expect(() => setActive(db, admin, admin.id, false)).toThrow(/last active admin/);
    expect(activeOf(admin.id)).toBe(true);
  });

  it("ignores inactive admins when counting admins", () => {
    insertUser(db, "admin", { active: false });
    expect(() => changeRole(db, admin, admin.id, "grader")).toThrow(DomainError);
  });

  it("allows demoting an admin while another active admin remains", () => {
    const second = insertUser(db, "admin");
    changeRole(db, admin, second.id, "grader");
    expect(roleOf(second.id)).toBe("grader");
  });

  it("deactivates a grader, revoking their sessions, and reactivates them", () => {
    const g = insertUser(db, "grader");
    createSession(db, g.id);
    setActive(db, admin, g.id, false);
    expect(activeOf(g.id)).toBe(false);
    expect(db.select().from(sessions).where(eq(sessions.userId, g.id)).all()).toHaveLength(0);
    setActive(db, admin, g.id, true);
    expect(activeOf(g.id)).toBe(true);
  });

  it("rejects unknown users", () => {
    expect(() => setActive(db, admin, 9999, false)).toThrow(/not found/);
  });

  it("forbids graders from calling admin functions", () => {
    const g = insertUser(db, "grader");
    const other = insertUser(db, "grader");
    const grader: Actor = { id: g.id, role: "grader" };
    expect(() => changeRole(db, grader, g.id, "admin")).toThrow(AccessDeniedError);
    expect(() => setActive(db, grader, other.id, false)).toThrow(AccessDeniedError);
    expect(() => listUsers(db, grader)).toThrow(AccessDeniedError);
    expect(roleOf(g.id)).toBe("grader");
  });

  it("lists users without secrets", () => {
    insertUser(db, "grader", { encMoodleToken: "v1.secret" });
    const list = listUsers(db, admin);
    expect(list).toHaveLength(2);
    expect(JSON.stringify(list)).not.toContain("v1.secret");
  });
});

describe("setGraderCode", () => {
  let db: Db;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
  });

  it("lets a user set their own grader code and audits it", () => {
    const g = insertUser(db, "grader");
    setGraderCode(db, { id: g.id, role: "grader" }, "  GA-01 ");
    expect(db.select().from(users).where(eq(users.id, g.id)).get()?.graderCode).toBe("GA-01");
    expect(db.select().from(auditLog).all().map((a) => a.action)).toContain("user.grader_code");
  });

  it("rejects empty or malformed codes", () => {
    const g = insertUser(db, "grader");
    expect(() => setGraderCode(db, { id: g.id, role: "grader" }, "")).toThrow(DomainError);
    expect(() => setGraderCode(db, { id: g.id, role: "grader" }, "has space")).toThrow(DomainError);
    expect(() => setGraderCode(db, { id: g.id, role: "grader" }, "x".repeat(33))).toThrow(DomainError);
  });

  it("refuses inactive users", () => {
    const g = insertUser(db, "grader", { active: false });
    expect(() => setGraderCode(db, { id: g.id, role: "grader" }, "GA")).toThrow(AccessDeniedError);
  });
});

describe("revoking a former admin's invites", () => {
  let db: Db;
  let admin: Actor;
  let other: Actor;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
    const u = insertUser(db, "admin");
    const o = insertUser(db, "admin");
    admin = { id: u.id, role: "admin" };
    other = { id: o.id, role: "admin" };
  });

  const pendingBy = (id: number) =>
    db.select().from(invites).where(eq(invites.createdBy, id)).all().filter((i) => !i.revokedAt && !i.usedAt);

  it("revokes unused invites when their creator is deactivated, and audits it", () => {
    createInvite(db, other, { role: "admin" });
    createInvite(db, other, { role: "grader" });
    createInvite(db, admin, { role: "grader" });
    setActive(db, admin, other.id, false);
    expect(pendingBy(other.id)).toHaveLength(0);
    expect(pendingBy(admin.id)).toHaveLength(1);
    const entry = db.select().from(auditLog).where(eq(auditLog.action, "invite.revoke_by_owner_change")).get();
    expect(entry?.meta).toMatchObject({ count: 2, reason: "deactivated" });
  });

  it("revokes unused invites when their creator is demoted to grader", () => {
    createInvite(db, other, { role: "grader" });
    changeRole(db, admin, other.id, "grader");
    expect(pendingBy(other.id)).toHaveLength(0);
  });

  it("leaves used invites untouched", () => {
    const { link } = createInvite(db, other, { role: "grader" });
    admitIdentity(db, identity(), link.split("/invite/")[1]);
    setActive(db, admin, other.id, false);
    const [row] = db.select().from(invites).where(eq(invites.createdBy, other.id)).all();
    expect(row.usedAt).toBeInstanceOf(Date);
    expect(row.revokedAt).toBeNull();
  });
});

describe("grader code ownership", () => {
  let db: Db;
  let admin: Actor;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
    const u = insertUser(db, "admin");
    admin = { id: u.id, role: "admin" };
  });

  const codeOf = (id: number) => db.select().from(users).where(eq(users.id, id)).get()?.graderCode;

  it("is set once by a grader; later changes are refused", () => {
    const g = insertUser(db, "grader");
    const grader: Actor = { id: g.id, role: "grader" };
    setGraderCode(db, grader, "GA");
    expect(() => setGraderCode(db, grader, "GB")).toThrow(expect.objectContaining({ code: "code_locked" }));
    expect(codeOf(g.id)).toBe("GA");
  });

  it("refuses a code another user already holds, case-insensitively", () => {
    const a = insertUser(db, "grader");
    const b = insertUser(db, "grader");
    setGraderCode(db, { id: a.id, role: "grader" }, "GA");
    expect(() => setGraderCode(db, { id: b.id, role: "grader" }, "ga")).toThrow(expect.objectContaining({ code: "code_taken" }));
    expect(codeOf(b.id)).toBeNull();
  });

  it("enforces uniqueness in the database too", () => {
    insertUser(db, "grader", { graderCode: "GX" });
    expect(() => insertUser(db, "grader", { graderCode: "gx" })).toThrow(/UNIQUE/);
  });

  it("lets an admin change anyone's code, audited with the old and new value", () => {
    const g = insertUser(db, "grader");
    setGraderCode(db, { id: g.id, role: "grader" }, "GA");
    setUserGraderCode(db, admin, g.id, "GZ");
    expect(codeOf(g.id)).toBe("GZ");
    const entry = db.select().from(auditLog).where(eq(auditLog.action, "user.grader_code")).all().at(-1);
    expect(entry?.meta).toMatchObject({ from: "GA", to: "GZ" });
    expect(entry?.actorId).toBe(admin.id);
  });

  it("lets an admin change their own code more than once", () => {
    setGraderCode(db, admin, "AD");
    setGraderCode(db, admin, "AE");
    expect(codeOf(admin.id)).toBe("AE");
  });

  it("keeps setUserGraderCode admin-only", () => {
    const g = insertUser(db, "grader");
    const other = insertUser(db, "grader");
    expect(() => setUserGraderCode(db, { id: g.id, role: "grader" }, other.id, "GQ")).toThrow(AccessDeniedError);
  });
});

describe("setUserUpn (Admin → Users: TalTech username for Microsoft linking)", () => {
  let db: Db;
  let admin: Actor;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
    admin = { id: insertUser(db, "admin", { email: "senior@example.test", fullName: "Senior Admin", adminSince: new Date(1000) }).id, role: "admin" };
  });
  const usernameOf = (id: number) => db.select().from(users).where(eq(users.id, id)).get()?.username;
  const signIn = (upn: string, oid = "00000009-aaaa-4bbb-8ccc-dddddddddddd") => ({ oid, tid: "11111111-2222-4333-8444-555555555555", upn, email: null, name: "Someone" });
  const upnMails = () => db.select().from(mailOutbox).all().filter((m) => m.template === "admin_upn_set");

  it("an admin sets a grader's UPN (typed twice, normalised, audited); the next Microsoft sign-in links by it, audited viaAdminSetUpn", () => {
    const user = insertUser(db, "grader", { email: "profile.mail@example.test", username: "legacy" });
    setUserUpn(db, admin, user.id, "  John.Doe@Example.test ", "john.doe@example.test");
    expect(usernameOf(user.id)).toBe("john.doe@example.test");
    expect(db.select().from(auditLog).all().find((a) => a.action === "user.username_set")).toMatchObject({ actorId: admin.id, target: `user:${user.id}`, meta: { from: "legacy", to: "john.doe@example.test" } });
    expect(admitMicrosoftIdentity(db, signIn("john.doe@example.test"), null)).toEqual({ ok: true, userId: user.id, via: "existing" });
    expect(db.select().from(auditLog).all().find((a) => a.action === "auth.ms_bound")?.meta).toEqual({ via: "microsoft", viaAdminSetUpn: true });
  });

  it("a user who links by their own stored email carries no viaAdminSetUpn", () => {
    const user = insertUser(db, "grader", { email: "self.linked@example.test" });
    admitMicrosoftIdentity(db, signIn("self.linked@example.test"), null);
    expect(db.select().from(auditLog).all().find((a) => a.action === "auth.ms_bound" && a.target === `user:${user.id}`)?.meta).toEqual({ via: "microsoft" });
  });

  it("refuses the reviewer's takeover: a junior admin can't set the senior's UPN to their own and sign in as them", () => {
    const junior = insertUser(db, "admin", { email: "junior@example.test", username: "junior", adminSince: new Date(2000) });
    const juniorActor: Actor = { id: junior.id, role: "admin" };
    expect(() => setUserUpn(db, juniorActor, admin.id, "junior.upn@example.test", "junior.upn@example.test")).toThrow(expect.objectContaining({ code: "admin_upn_self_only" }));
    expect(usernameOf(admin.id)).not.toBe("junior.upn@example.test");
    expect(admitMicrosoftIdentity(db, signIn("junior.upn@example.test"), null)).toEqual({ ok: false, reason: "not_invited" });
    // Also for a deactivated former admin's row while their role is still admin: the rule doesn't depend on counts.
    expect(() => setUserUpn(db, admin, junior.id, "x@example.test", "x@example.test")).toThrow(expect.objectContaining({ code: "admin_upn_self_only" }));
  });

  it("an admin sets their own UPN; every other active admin is told through the outbox, not the actor", () => {
    const other = insertUser(db, "admin", { email: "other.admin@example.test", adminSince: new Date(2000) });
    insertUser(db, "admin", { email: "inactive.admin@example.test", active: false, adminSince: new Date(3000) });
    insertUser(db, "grader", { email: "a.grader@example.test" });
    setUserUpn(db, admin, admin.id, "senior.upn@example.test", "SENIOR.UPN@example.test");
    expect(usernameOf(admin.id)).toBe("senior.upn@example.test");
    const mails = upnMails();
    expect(mails.map((m) => m.toAddress)).toEqual([other.email]);
    expect(renderQueued(mails[0]).text).toContain("Senior Admin set the TalTech username of Senior Admin to senior.upn@example.test");
  });

  it("refuses a mismatched confirmation, users already linked to Microsoft, invalid values, and a UPN another user has", () => {
    const user = insertUser(db, "grader");
    expect(() => setUserUpn(db, admin, user.id, "a@example.test", "b@example.test")).toThrow(expect.objectContaining({ code: "upn_mismatch" }));
    const bound = insertUser(db, "grader", { msOid: "00000008-aaaa-4bbb-8ccc-dddddddddddd" });
    expect(() => setUserUpn(db, admin, bound.id, "x@example.test", "x@example.test")).toThrow(expect.objectContaining({ code: "ms_bound" }));
    for (const bad of ["", "no-at-sign", "a b@example.test", `${"x".repeat(250)}@example.test`]) {
      expect(() => setUserUpn(db, admin, user.id, bad, bad)).toThrow(expect.objectContaining({ code: "invalid_upn" }));
    }
    insertUser(db, "grader", { email: "taken.mail@example.test", username: "taken.upn@example.test" });
    expect(() => setUserUpn(db, admin, user.id, "TAKEN.UPN@example.test", "taken.upn@example.test")).toThrow(expect.objectContaining({ code: "upn_taken" }));
    expect(() => setUserUpn(db, admin, user.id, "taken.mail@example.test", "taken.mail@example.test")).toThrow(expect.objectContaining({ code: "upn_taken" }));
    expect(db.select().from(auditLog).all().filter((a) => a.action === "user.username_set")).toHaveLength(0);
    expect(upnMails()).toHaveLength(0);
  });

  it("is admin-only, and listUsers says who is linked without showing the object id", () => {
    const grader = insertUser(db, "grader");
    expect(() => setUserUpn(db, { id: grader.id, role: "grader" }, grader.id, "g@example.test", "g@example.test")).toThrow(AccessDeniedError);
    insertUser(db, "grader", { msOid: "00000007-aaaa-4bbb-8ccc-dddddddddddd" });
    const list = listUsers(db, admin);
    expect(list.filter((u) => u.msBound)).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain("00000007-aaaa");
  });
});
