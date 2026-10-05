import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db/db";
import { auditLog, mailOutbox, userPasswords, users, userTotp } from "@/lib/db/schema";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { hashPassword, passwordFingerprint } from "../password/hash";
import { resetPasswordLimits } from "../password/limits";
import { adminResetTwoStep, beginTwoStepSetup, completeTwoStepSignIn, confirmTwoStepSetup, disableTwoStep, twoStepEnabled } from "./store";
import { base32Decode, totpCode } from "./totp";

const NOW = new Date("2026-10-05T10:00:00Z");
const LATER = new Date(NOW.getTime() + 60 * 60 * 1000);
const PW = "correct horse battery";
let db: Db;

beforeAll(testEnv);
beforeEach(() => {
  db = memoryDb();
  resetPasswordLimits();
});

async function person(role: "admin" | "grader" = "grader", setAt = NOW, overrides: Partial<typeof users.$inferInsert> = {}) {
  const user = insertUser(db, role, overrides);
  db.insert(userPasswords).values({ userId: user.id, hash: await hashPassword(PW), setAt }).run();
  return { user, actor: { id: user.id, role } };
}

const rawSecret = (grouped: string) => grouped.replace(/\s/g, "");
const actions = () => db.select().from(auditLog).all().map((a) => a.action);
const mails = () => db.select().from(mailOutbox).all().map((m) => [m.toAddress, m.template]);

async function enable(actor: { id: number; role: "admin" | "grader" }, at = NOW) {
  const setup = await beginTwoStepSetup(db, actor, { password: PW }, at);
  expect(confirmTwoStepSetup(db, actor, totpCode(rawSecret(setup.secret), at), at)).toEqual({ ok: true });
  return rawSecret(setup.secret);
}

describe("two-step setup", () => {
  it("offers a QR and key, turns on after a right code, and sends a security notice", async () => {
    const { user, actor } = await person();
    const setup = await beginTwoStepSetup(db, actor, {}, NOW);
    expect(setup.secret).toMatch(/^([A-Z2-7]{4} ){7}[A-Z2-7]{4}$/);
    expect(base32Decode(setup.secret)).toHaveLength(20);
    expect(setup.uri).toContain(`secret=${rawSecret(setup.secret)}`);
    expect(setup.qr.length).toBeGreaterThan(20);
    expect(setup.qr[0]).toHaveLength(setup.qr.length);
    expect(twoStepEnabled(db, user.id)).toBe(false);
    expect(confirmTwoStepSetup(db, actor, "000000", NOW)).toEqual({ ok: false, reason: "wrong_code" });
    expect(confirmTwoStepSetup(db, actor, totpCode(rawSecret(setup.secret), NOW), NOW)).toEqual({ ok: true });
    expect(twoStepEnabled(db, user.id)).toBe(true);
    const row = db.select().from(userTotp).where(eq(userTotp.userId, user.id)).get()!;
    expect(row.encSecret).not.toContain(rawSecret(setup.secret));
    expect(row.pendingEncSecret).toBeNull();
    expect(row.lastUsedStep).toBe(Math.floor(NOW.getTime() / 30_000));
    expect(actions()).toContain("twostep.enable");
    expect(mails()).toEqual([[user.email, "security_notice"]]);
  });

  it("needs the password after the 15-minute welcome window and whenever two-step is already on", async () => {
    const { actor } = await person("grader", new Date(NOW.getTime() - 16 * 60 * 1000));
    await expect(beginTwoStepSetup(db, actor, {}, NOW)).rejects.toMatchObject({ code: "password_required" });
    await expect(beginTwoStepSetup(db, actor, { password: "wrong password!!" }, NOW)).rejects.toMatchObject({ code: "wrong_password" });
    await enable(actor);
    await expect(beginTwoStepSetup(db, actor, {}, LATER)).rejects.toMatchObject({ code: "password_required" });
    // changing the authenticator keeps the old one until the new code confirms
    const next = await beginTwoStepSetup(db, actor, { password: PW }, LATER);
    expect(twoStepEnabled(db, actor.id)).toBe(true);
    expect(confirmTwoStepSetup(db, actor, totpCode(rawSecret(next.secret), LATER), LATER)).toEqual({ ok: true });
    expect(actions()).toContain("twostep.change");
  });

  it("refuses a user without a password, a confirm without a setup, and too many wrong codes", async () => {
    const nopw = insertUser(db, "grader");
    await expect(beginTwoStepSetup(db, { id: nopw.id, role: "grader" }, {}, NOW)).rejects.toMatchObject({ code: "no_password" });
    const { actor } = await person();
    expect(confirmTwoStepSetup(db, actor, "123456", NOW)).toEqual({ ok: false, reason: "no_setup" });
    await beginTwoStepSetup(db, actor, {}, NOW);
    // the no_setup try above counted too: 10 per user per 15 min
    for (let i = 0; i < 8; i++) confirmTwoStepSetup(db, actor, "000000", NOW);
    expect(confirmTwoStepSetup(db, actor, "000000", NOW)).toEqual({ ok: false, reason: "wrong_code" });
    expect(confirmTwoStepSetup(db, actor, "000000", NOW)).toEqual({ ok: false, reason: "rate_limited" });
  });

  it("turns off only with the password", async () => {
    const { user, actor } = await person();
    await enable(actor);
    await expect(disableTwoStep(db, actor, "wrong password!!", NOW)).rejects.toMatchObject({ code: "wrong_password" });
    await disableTwoStep(db, actor, PW, NOW);
    expect(twoStepEnabled(db, user.id)).toBe(false);
    expect(actions()).toContain("twostep.disable");
    expect(mails().filter(([, t]) => t === "security_notice")).toHaveLength(2);
  });
});

describe("completeTwoStepSignIn", () => {
  it("accepts a right code once (no replay) and stamps the sign-in", async () => {
    const { user, actor } = await person();
    const secret = await enable(actor, new Date(NOW.getTime() - 120_000));
    const pending = { userId: user.id, fingerprint: passwordFingerprint(db.select().from(userPasswords).get()!.hash) };
    expect(completeTwoStepSignIn(db, pending, "000000", NOW)).toEqual({ ok: false, reason: "wrong_code" });
    const code = totpCode(secret, NOW);
    expect(completeTwoStepSignIn(db, pending, code, NOW)).toEqual({ ok: true, userId: user.id });
    expect(completeTwoStepSignIn(db, pending, code, NOW)).toEqual({ ok: false, reason: "wrong_code" });
    expect(db.select().from(users).where(eq(users.id, user.id)).get()!.lastLoginAt).toEqual(NOW);
    const logins = db.select().from(auditLog).where(eq(auditLog.action, "login.password")).all().map((a) => a.meta);
    expect(logins).toEqual([{ result: "two_step_failed" }, { result: "ok" }, { result: "two_step_replay" }]);
  });

  it("expires when the password changed, two-step was turned off, or the user was deactivated", async () => {
    const { user, actor } = await person();
    const secret = await enable(actor, new Date(NOW.getTime() - 120_000));
    const fingerprint = passwordFingerprint(db.select().from(userPasswords).get()!.hash);
    expect(completeTwoStepSignIn(db, { userId: user.id, fingerprint: "0000000000000000" }, totpCode(secret, NOW), NOW)).toEqual({ ok: false, reason: "expired" });
    db.update(users).set({ active: false }).where(eq(users.id, user.id)).run();
    expect(completeTwoStepSignIn(db, { userId: user.id, fingerprint }, totpCode(secret, NOW), NOW)).toEqual({ ok: false, reason: "expired" });
    db.update(users).set({ active: true }).where(eq(users.id, user.id)).run();
    db.delete(userTotp).run();
    expect(completeTwoStepSignIn(db, { userId: user.id, fingerprint }, totpCode(secret, NOW), NOW)).toEqual({ ok: false, reason: "expired" });
  });

  it("allows 5 codes per user per 5 minutes", async () => {
    const { user, actor } = await person();
    await enable(actor, new Date(NOW.getTime() - 120_000));
    const pending = { userId: user.id, fingerprint: passwordFingerprint(db.select().from(userPasswords).get()!.hash) };
    for (let i = 0; i < 5; i++) completeTwoStepSignIn(db, pending, "000000", NOW);
    expect(completeTwoStepSignIn(db, pending, "000000", NOW)).toMatchObject({ ok: false, reason: "rate_limited" });
  });
});

describe("fix item 3: code guessing", () => {
  it("allows 20 failed codes per user per 24 h, and mails one security notice per 24 h on the first failure", async () => {
    const { user, actor } = await person();
    const secret = await enable(actor, new Date(NOW.getTime() - 120_000));
    const pending = { userId: user.id, fingerprint: passwordFingerprint(db.select().from(userPasswords).get()!.hash) };
    const notices = () => db.select().from(mailOutbox).all().filter((m) => m.template === "security_notice").length;
    const before = notices();
    let at = NOW.getTime();
    for (let i = 0; i < 20; i++) {
      if (i % 4 === 0) at += 6 * 60_000;
      expect(completeTwoStepSignIn(db, pending, "000000", new Date(at))).toEqual({ ok: false, reason: "wrong_code" });
    }
    expect(notices()).toBe(before + 1);
    at += 6 * 60_000;
    expect(completeTwoStepSignIn(db, pending, totpCode(secret, new Date(at)), new Date(at))).toMatchObject({ ok: false, reason: "rate_limited", retryAfterSec: expect.any(Number) });
    const nextDay = new Date(NOW.getTime() + 25 * 3600_000);
    expect(completeTwoStepSignIn(db, pending, "000000", nextDay)).toEqual({ ok: false, reason: "wrong_code" });
    expect(notices()).toBe(before + 2);
  });
});

describe("re-submitted code (round 2 info)", () => {
  it("a code that was already accepted is refused without counting as a failure or sending a notice", async () => {
    const { user, actor } = await person();
    const secret = await enable(actor, new Date(NOW.getTime() - 120_000));
    const pending = { userId: user.id, fingerprint: passwordFingerprint(db.select().from(userPasswords).get()!.hash) };
    const code = totpCode(secret, NOW);
    expect(completeTwoStepSignIn(db, pending, code, NOW)).toEqual({ ok: true, userId: user.id });
    const notices = () => db.select().from(mailOutbox).all().filter((m) => m.template === "security_notice").length;
    const before = notices();
    let at = NOW.getTime();
    for (let i = 0; i < 25; i++) {
      at += 1000;
      expect(completeTwoStepSignIn(db, pending, code, new Date(Math.min(at, NOW.getTime() + 29_000)))).toEqual({ ok: false, reason: "wrong_code" });
      if (i % 4 === 3) resetPasswordLimits();
    }
    expect(notices()).toBe(before);
    expect(db.select().from(auditLog).all().filter((a) => (a.meta as { result?: string } | null)?.result === "two_step_failed")).toHaveLength(0);
  });
});

describe("adminResetTwoStep", () => {
  it("lets any admin reset a grader's two-step, never their own, and notifies the person", async () => {
    const { actor: admin } = await person("admin");
    const { user: grader, actor: graderActor } = await person("grader");
    await enable(graderActor);
    expect(() => adminResetTwoStep(db, graderActor, grader.id, NOW)).toThrow("Admin role required");
    expect(() => adminResetTwoStep(db, admin, admin.id, NOW)).toThrow(expect.objectContaining({ code: "self" }));
    adminResetTwoStep(db, admin, grader.id, NOW);
    expect(twoStepEnabled(db, grader.id)).toBe(false);
    expect(actions()).toContain("twostep.admin_reset");
    expect(mails().at(-1)).toEqual([grader.email, "security_notice"]);
  });

  it("only the senior admin resets another admin's, and the other admins are told", async () => {
    const { actor: senior } = await person("admin", NOW, { adminSince: new Date("2026-01-01") });
    const { user: junior, actor: juniorActor } = await person("admin", NOW, { adminSince: new Date("2026-03-01") });
    const { user: third, actor: thirdActor } = await person("admin", NOW, { adminSince: new Date("2026-05-01") });
    await enable(juniorActor);
    expect(() => adminResetTwoStep(db, thirdActor, junior.id, NOW)).toThrow(expect.objectContaining({ code: "not_allowed" }));
    adminResetTwoStep(db, senior, junior.id, NOW);
    expect(twoStepEnabled(db, junior.id)).toBe(false);
    expect(mails().slice(-2)).toEqual([[junior.email, "security_notice"], [third.email, "admin_twostep_reset"]]);
  });

  it("refuses a deactivated user and one without two-step", async () => {
    const { actor: admin } = await person("admin");
    const { user: gone, actor: goneActor } = await person("grader");
    await enable(goneActor);
    db.update(users).set({ active: false }).where(eq(users.id, gone.id)).run();
    expect(() => adminResetTwoStep(db, admin, gone.id, NOW)).toThrow(expect.objectContaining({ code: "not_active" }));
    const { user: plain } = await person("grader");
    expect(() => adminResetTwoStep(db, admin, plain.id, NOW)).toThrow(expect.objectContaining({ code: "not_enabled" }));
  });
});
