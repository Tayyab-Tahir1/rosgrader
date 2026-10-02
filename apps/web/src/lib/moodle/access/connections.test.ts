import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { decrypt } from "@/lib/crypto";
import type { Db } from "@/lib/db/db";
import { auditLog, moodleConnections, users } from "@/lib/db/schema";
import type { ResolvedIdentity } from "@/lib/auth/uniid/moodle-identity";
import { stepDown } from "@/lib/auth/governance";
import { changeRole, setActive } from "@/lib/auth/users";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { connectionView, disconnectMoodle, markAccessExpired, markAccessOk, ownAccess, saveConnection } from "./connections";

const NOW = new Date("2026-10-02T09:00:00Z");

function resolved(overrides: Partial<ResolvedIdentity["identity"]> = {}): ResolvedIdentity {
  return {
    identity: { moodleUserId: 7001, username: "admin.one", email: "admin.one@example.test", fullName: "Admin One", moodleToken: "tok-admin-one", ...overrides },
    capabilities: { checkedAt: NOW.toISOString(), available: ["core_webservice_get_site_info"], missing: ["mod_assign_save_grade"] },
    mobileService: true,
  };
}

describe("Moodle connections", () => {
  let db: Db;
  beforeEach(() => {
    testEnv();
    db = memoryDb();
  });

  it("stores an admin's own Moodle access encrypted, binds the Moodle account and audits it", () => {
    const admin = insertUser(db, "admin", { email: "admin.one@example.test", username: "admin.one@example.test", moodleUserId: null });
    expect(saveConnection(db, admin.id, resolved(), "paste", NOW)).toEqual({ ok: true });
    const row = db.select().from(moodleConnections).get()!;
    expect(row).toMatchObject({ userId: admin.id, moodleUserId: 7001, username: "admin.one", status: "ok", connectedAt: NOW, lastOkAt: NOW });
    expect(row.encToken).not.toContain("tok-admin-one");
    expect(decrypt(row.encToken)).toBe("tok-admin-one");
    expect(db.select().from(users).where(eq(users.id, admin.id)).get()?.moodleUserId).toBe(7001);
    expect(ownAccess(db, admin.id)).toEqual({ userId: admin.id, token: "tok-admin-one" });
    const entry = db.select().from(auditLog).all().find((a) => a.action === "moodle.connect");
    expect(entry?.meta).toEqual({ via: "paste", moodleUserId: 7001 });
    expect(JSON.stringify(db.select().from(auditLog).all())).not.toContain("tok-admin-one");
  });

  it("matches the same person by Moodle username too (Microsoft's login can be the Moodle username)", () => {
    const admin = insertUser(db, "admin", { email: "first.last@example.test", username: "uni.id@example.test" });
    expect(saveConnection(db, admin.id, resolved({ username: "uni.id@example.test", email: "other@example.test" }), "relay", NOW)).toEqual({ ok: true });
  });

  it("refuses a Moodle account of somebody else (no shared or borrowed access)", () => {
    const admin = insertUser(db, "admin", { email: "admin.one@example.test", username: "admin.one" });
    expect(saveConnection(db, admin.id, resolved({ username: "someone.else", email: "someone.else@example.test" }), "paste", NOW)).toEqual({ ok: false, reason: "not_same_person" });
    expect(db.select().from(moodleConnections).all()).toHaveLength(0);
    const refused = db.select().from(auditLog).all().find((a) => a.action === "moodle.connect_refused");
    expect(refused?.meta).toMatchObject({ reason: "not_same_person" });
  });

  it("a Microsoft-created admin connects only the Moodle account whose username is their UPN, not a colliding profile email", () => {
    const admin = insertUser(db, "admin", { email: "ms.admin@example.test", username: "ms.upn@example.test", msOid: "00000001-aaaa-4bbb-8ccc-dddddddddddd", moodleUserId: null });
    expect(saveConnection(db, admin.id, resolved({ username: "attacker", email: "ms.admin@example.test" }), "paste", NOW)).toEqual({ ok: false, reason: "identity_mismatch" });
    expect(db.select().from(users).where(eq(users.id, admin.id)).get()?.moodleUserId).toBeNull();
    expect(db.select().from(auditLog).all().find((a) => a.action === "moodle.connect_refused")?.meta).toMatchObject({ reason: "identity_mismatch" });
    expect(saveConnection(db, admin.id, resolved({ username: "ms.upn", email: "ms.admin@example.test" }), "paste", NOW)).toEqual({ ok: false, reason: "identity_mismatch" });
    // Moodle profile email different from the stored one: the username = UPN alone makes it the same person.
    expect(saveConnection(db, admin.id, resolved({ username: "MS.UPN@example.test", email: "elsewhere@example.test" }), "paste", NOW)).toEqual({ ok: true });
    expect(db.select().from(users).where(eq(users.id, admin.id)).get()?.moodleUserId).toBe(7001);
  });

  it("refuses a different Moodle account than the one already bound to the user", () => {
    const admin = insertUser(db, "admin", { email: "admin.one@example.test", username: "admin.one", moodleUserId: 9999 });
    expect(saveConnection(db, admin.id, resolved(), "paste", NOW)).toEqual({ ok: false, reason: "not_same_person" });
  });

  it("refuses a Moodle account that is bound to another ROSGrader user", () => {
    insertUser(db, "grader", { email: "twin@example.test", moodleUserId: 7001 });
    const admin = insertUser(db, "admin", { email: "admin.one@example.test", username: "admin.one" });
    expect(saveConnection(db, admin.id, resolved(), "paste", NOW)).toEqual({ ok: false, reason: "moodle_account_taken" });
  });

  it("is for admins only: a grader's Moodle access is never kept", () => {
    const grader = insertUser(db, "grader", { email: "admin.one@example.test" });
    expect(saveConnection(db, grader.id, resolved(), "relay", NOW)).toEqual({ ok: false, reason: "not_admin" });
    expect(db.select().from(moodleConnections).all()).toHaveLength(0);
  });

  it("reconnecting replaces the token and clears an expired state", () => {
    const admin = insertUser(db, "admin", { email: "admin.one@example.test" });
    saveConnection(db, admin.id, resolved(), "paste", NOW);
    markAccessExpired(db, admin.id, NOW);
    expect(ownAccess(db, admin.id)).toBeNull();
    const later = new Date(NOW.getTime() + 60_000);
    saveConnection(db, admin.id, resolved({ moodleToken: "tok-new" }), "paste", later);
    expect(ownAccess(db, admin.id)).toEqual({ userId: admin.id, token: "tok-new" });
    expect(db.select().from(moodleConnections).all()).toHaveLength(1);
    expect(connectionView(db, admin.id)).toMatchObject({ status: "ok", connectedAt: later, lastOkAt: later, moodleUserId: 7001 });
  });

  it("a success records the time; expiry is audited once and sticks until the admin reconnects", () => {
    const admin = insertUser(db, "admin", { email: "admin.one@example.test" });
    saveConnection(db, admin.id, resolved(), "paste", NOW);
    const later = new Date(NOW.getTime() + 5 * 60_000);
    markAccessOk(db, admin.id, later);
    expect(connectionView(db, admin.id)?.lastOkAt).toEqual(later);
    markAccessExpired(db, admin.id, NOW);
    markAccessExpired(db, admin.id, NOW);
    expect(db.select().from(auditLog).all().filter((a) => a.action === "moodle.access_expired")).toHaveLength(1);
    markAccessOk(db, admin.id, new Date(later.getTime() + 1));
    expect(connectionView(db, admin.id)).toMatchObject({ status: "expired", lastOkAt: later });
  });

  it("disconnecting deletes the token and is audited; a deactivated admin's access is not used", () => {
    const admin = insertUser(db, "admin", { email: "admin.one@example.test" });
    saveConnection(db, admin.id, resolved(), "paste", NOW);
    db.update(users).set({ active: false }).where(eq(users.id, admin.id)).run();
    expect(ownAccess(db, admin.id)).toBeNull();
    db.update(users).set({ active: true }).where(eq(users.id, admin.id)).run();
    disconnectMoodle(db, { id: admin.id, role: "admin" }, NOW);
    expect(db.select().from(moodleConnections).all()).toHaveLength(0);
    expect(db.select().from(auditLog).all().map((a) => a.action)).toContain("moodle.disconnect");
  });

  it.each([
    ["steps down to grader", "demoted", (db: Db, id: number) => stepDown(db, { id, role: "admin" }, "grader", NOW)],
    ["deactivates themselves", "removed", (db: Db, id: number) => setActive(db, { id, role: "admin" }, id, false, NOW)],
  ] as const)("an admin who %s loses the Moodle connection (audited); re-promotion does not revive the old token", (_label, reason, remove) => {
    const boss = insertUser(db, "admin", { email: "boss@example.test", adminSince: new Date(1000) });
    const admin = insertUser(db, "admin", { email: "admin.one@example.test", adminSince: new Date(2000) });
    saveConnection(db, admin.id, resolved(), "paste", NOW);
    remove(db, admin.id);
    expect(db.select().from(moodleConnections).all()).toHaveLength(0);
    expect(db.select().from(auditLog).all().find((a) => a.action === "moodle.disconnect")?.meta).toEqual({ reason });
    const bossActor = { id: boss.id, role: "admin" as const };
    if (reason === "removed") setActive(db, bossActor, admin.id, true, NOW);
    changeRole(db, bossActor, admin.id, "admin", NOW);
    expect(ownAccess(db, admin.id)).toBeNull();
    expect(db.select().from(moodleConnections).all()).toHaveLength(0);
  });

  it("deactivating a grader leaves no connection behind either (graders never had one)", () => {
    const boss = insertUser(db, "admin", { email: "boss@example.test" });
    const grader = insertUser(db, "grader", { email: "grader.one@example.test" });
    setActive(db, { id: boss.id, role: "admin" }, grader.id, false, NOW);
    expect(db.select().from(auditLog).all().filter((a) => a.action === "moodle.disconnect")).toHaveLength(0);
  });
});
