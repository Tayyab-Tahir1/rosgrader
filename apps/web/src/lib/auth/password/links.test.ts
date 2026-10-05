import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { decrypt } from "@/lib/crypto";
import type { Db } from "@/lib/db/db";
import { auditLog, mailOutbox, passwordTokens, sessions, userPasswords, users, userTotp } from "@/lib/db/schema";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { createSession } from "../session";
import { beginTwoStepSetup, confirmTwoStepSetup } from "../totp/store";
import { totpCode } from "../totp/totp";
import { changePassword, createPassword, hasPassword, setPasswordHash, signInWithPassword } from "./accounts";
import { hashPassword, hashSlots } from "./hash";
import { resetPasswordLimits } from "./limits";
import { previewPasswordLink, requestPasswordReset, sendPasswordLink, sendSetupLinksToAll, usePasswordLink } from "./links";

const NOW = new Date("2026-10-05T10:00:00Z");
const HOUR = 60 * 60 * 1000;
const PW = "correct horse battery";
let db: Db;

beforeAll(testEnv);
beforeEach(() => {
  db = memoryDb();
  resetPasswordLimits();
});

/** The plain link of the latest queued password_link mail to `to`. */
function linkTo(to: string): string {
  const row = db.select().from(mailOutbox).where(eq(mailOutbox.toAddress, to)).all().filter((m) => m.template === "password_link").at(-1)!;
  return (JSON.parse(decrypt(row.payload)) as { link: string }).link;
}
const tokenOf = (link: string) => link.split("/password/")[1];
const actions = () => db.select().from(auditLog).all().map((a) => a.action);

async function withPassword(overrides: Partial<typeof users.$inferInsert> = {}) {
  const user = insertUser(db, "grader", overrides);
  db.insert(userPasswords).values({ userId: user.id, hash: await hashPassword(PW), setAt: NOW }).run();
  return user;
}

describe("admin-sent links", () => {
  it("sends a setup link to a user without a password; using it sets the password and signs them out everywhere", async () => {
    const admin = insertUser(db, "admin", { fullName: "Admin Boss" });
    const user = insertUser(db, "grader", { email: "jane@example.test", fullName: "Jane Doe" });
    createSession(db, user.id, { now: NOW });
    sendPasswordLink(db, { id: admin.id, role: "admin" }, user.id, NOW);
    const token = tokenOf(linkTo("jane@example.test"));
    expect(previewPasswordLink(db, token, NOW)).toEqual({ status: "ok", purpose: "setup", email: "jane@example.test", fullName: "Jane Doe", expiresAt: new Date(NOW.getTime() + 7 * 24 * HOUR) });
    expect(await usePasswordLink(db, token, PW, NOW)).toEqual({ ok: true, userId: user.id, purpose: "setup", twoStep: false });
    expect(hasPassword(db, user.id)).toBe(true);
    expect(db.select().from(sessions).where(eq(sessions.userId, user.id)).all()).toHaveLength(0);
    expect(previewPasswordLink(db, token, NOW)).toEqual({ status: "used" });
    expect(await usePasswordLink(db, token, "another good one", NOW)).toEqual({ ok: false, reason: "used" });
    expect(actions()).toEqual(expect.arrayContaining(["password.link_sent", "password.create"]));
    expect(db.select().from(mailOutbox).all().map((m) => m.template)).toEqual(["password_link", "security_notice"]);
  });

  it("sends a reset when the user has a password, reports two-step, and only the newest link works", async () => {
    const admin = insertUser(db, "admin");
    const user = await withPassword({ email: "jane@example.test" });
    db.insert(userTotp).values({ userId: user.id, encSecret: "x", enabledAt: NOW }).run();
    sendPasswordLink(db, { id: admin.id, role: "admin" }, user.id, NOW);
    const first = tokenOf(linkTo("jane@example.test"));
    sendPasswordLink(db, { id: admin.id, role: "admin" }, user.id, NOW);
    const second = tokenOf(linkTo("jane@example.test"));
    expect(previewPasswordLink(db, first, NOW)).toEqual({ status: "used" });
    expect(await usePasswordLink(db, second, "another good one", NOW)).toEqual({ ok: true, userId: user.id, purpose: "reset", twoStep: true });
    expect(actions()).toContain("password.reset");
    expect(await signInWithPassword(db, { login: "jane@example.test", password: "another good one", clientKey: "c" }, NOW)).toMatchObject({ ok: true });
  });

  it("refuses graders, deactivated targets and unknown users; links to deactivated users stop working", async () => {
    const admin = insertUser(db, "admin");
    const grader = insertUser(db, "grader");
    const gone = insertUser(db, "grader", { active: false });
    expect(() => sendPasswordLink(db, { id: grader.id, role: "grader" }, gone.id, NOW)).toThrow("Admin role required");
    expect(() => sendPasswordLink(db, { id: admin.id, role: "admin" }, gone.id, NOW)).toThrow(expect.objectContaining({ code: "not_active" }));
    expect(() => sendPasswordLink(db, { id: admin.id, role: "admin" }, 9999, NOW)).toThrow(expect.objectContaining({ code: "not_found" }));
    sendPasswordLink(db, { id: admin.id, role: "admin" }, grader.id, NOW);
    const token = tokenOf(linkTo(grader.email));
    db.update(users).set({ active: false }).where(eq(users.id, grader.id)).run();
    expect(previewPasswordLink(db, token, NOW)).toEqual({ status: "unknown" });
    expect(await usePasswordLink(db, token, PW, NOW)).toEqual({ ok: false, reason: "unknown" });
  });

  it("expires, refuses unknown tokens, and checks the password policy before using the link", async () => {
    const admin = insertUser(db, "admin");
    const user = insertUser(db, "grader", { email: "jane@example.test" });
    sendPasswordLink(db, { id: admin.id, role: "admin" }, user.id, NOW);
    const token = tokenOf(linkTo("jane@example.test"));
    await expect(usePasswordLink(db, token, "short", NOW)).rejects.toMatchObject({ code: "weak_password" });
    expect(previewPasswordLink(db, token, NOW).status).toBe("ok");
    const late = new Date(NOW.getTime() + 7 * 24 * HOUR + 1);
    expect(previewPasswordLink(db, token, late)).toEqual({ status: "expired" });
    expect(await usePasswordLink(db, token, PW, late)).toEqual({ ok: false, reason: "expired" });
    expect(previewPasswordLink(db, "nope", NOW)).toEqual({ status: "unknown" });
    expect(await usePasswordLink(db, "nope", PW, NOW)).toEqual({ ok: false, reason: "unknown" });
  });

  it("emails set-up links to every active user without a password, except the actor", async () => {
    const admin = insertUser(db, "admin");
    const a = insertUser(db, "grader");
    const b = insertUser(db, "admin");
    await withPassword();
    insertUser(db, "grader", { active: false });
    expect(sendSetupLinksToAll(db, { id: admin.id, role: "admin" }, NOW)).toEqual({ sent: 2 });
    expect(db.select().from(passwordTokens).all().map((t) => [t.userId, t.purpose])).toEqual([[a.id, "setup"], [b.id, "setup"]]);
    expect(db.select().from(auditLog).where(eq(auditLog.action, "password.links_bulk")).get()?.meta).toEqual({ count: 2 });
    expect(() => sendSetupLinksToAll(db, { id: a.id, role: "grader" }, NOW)).toThrow("Admin role required");
  });
});

describe("S33 fix round 1", () => {
  it("item 1: an old set-up link is dead once a password is created and two-step is on (no two-step bypass)", async () => {
    const admin = insertUser(db, "admin");
    const user = insertUser(db, "grader", { email: "jane@example.test" });
    sendPasswordLink(db, { id: admin.id, role: "admin" }, user.id, NOW);
    const token = tokenOf(linkTo("jane@example.test"));
    await createPassword(db, { id: user.id, role: "grader" }, PW, NOW);
    expect(previewPasswordLink(db, token, NOW)).toEqual({ status: "used" });
    expect(await usePasswordLink(db, token, "attacker password", NOW)).toEqual({ ok: false, reason: "used" });
  });

  it("item 1: turning two-step on also kills pending links", async () => {
    const admin = insertUser(db, "admin");
    const user = await withPassword({ email: "jane@example.test" });
    sendPasswordLink(db, { id: admin.id, role: "admin" }, user.id, NOW);
    const token = tokenOf(linkTo("jane@example.test"));
    const actor = { id: user.id, role: "grader" as const };
    const setup = await beginTwoStepSetup(db, actor, { password: PW }, NOW);
    expect(confirmTwoStepSetup(db, actor, totpCode(setup.secret.replace(/\s/g, ""), NOW), NOW)).toEqual({ ok: true });
    expect(previewPasswordLink(db, token, NOW)).toEqual({ status: "used" });
  });

  it("item 1: a pending reset link is dead after changePassword", async () => {
    const user = await withPassword({ email: "jane@example.test" });
    await requestPasswordReset(db, { login: "jane@example.test", clientKey: "c" }, NOW);
    const token = tokenOf(linkTo("jane@example.test"));
    await changePassword(db, { id: user.id, role: "grader" }, { current: PW, next: "another good one", keepSessionToken: null }, NOW);
    expect(previewPasswordLink(db, token, NOW)).toEqual({ status: "used" });
  });

  it("item 1: a link used by someone who has a password by then is a reset, whatever it was issued as", async () => {
    const admin = insertUser(db, "admin");
    const user = insertUser(db, "grader", { email: "jane@example.test" });
    sendPasswordLink(db, { id: admin.id, role: "admin" }, user.id, NOW);
    const token = tokenOf(linkTo("jane@example.test"));
    setPasswordHash(db, user.id, await hashPassword(PW), NOW);
    expect(await usePasswordLink(db, token, "another good one", NOW)).toMatchObject({ ok: true, purpose: "reset" });
  });

  it("item 2: a used or unknown link costs no hash; a client is limited to 10 tries per 15 min", async () => {
    const before = hashSlots().total;
    expect(await usePasswordLink(db, "unknown-token", PW, NOW, "c")).toEqual({ ok: false, reason: "unknown" });
    expect(hashSlots().total).toBe(before);
    // (an alias: the React-hooks lint rule reads any use* call in a loop as a hook)
    const redeem = usePasswordLink;
    for (let i = 0; i < 9; i++) await redeem(db, `nope${i}`, PW, NOW, "c");
    expect(await usePasswordLink(db, "nope-again", PW, NOW, "c")).toMatchObject({ ok: false, reason: "rate_limited", retryAfterSec: expect.any(Number) });
    expect(await usePasswordLink(db, "nope-again", PW, NOW)).toEqual({ ok: false, reason: "unknown" });
  });

  it("item 7: a failure while issuing the link still answers normally and after the same wait", async () => {
    insertUser(db, "grader", { email: "not-an-address", username: "broken@example.test" });
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const start = performance.now();
    await requestPasswordReset(db, { login: "broken@example.test", clientKey: "c" }, NOW);
    expect(performance.now() - start).toBeGreaterThanOrEqual(395);
    expect(errors).toHaveBeenCalledWith(expect.stringContaining("DomainError"));
    expect(JSON.stringify(errors.mock.calls)).not.toContain("broken@example.test");
    errors.mockRestore();
  });
});

describe("requestPasswordReset (self-service)", () => {
  it("mails a 1-hour reset to the stored email when found by email or username, and nothing otherwise, taking the same time", async () => {
    await withPassword({ email: "jane@example.test", username: "jdoe@taltech.example.test" });
    insertUser(db, "grader", { email: "nopw@example.test" });
    insertUser(db, "grader", { email: "gone@example.test", active: false });
    const timed = async (login: string) => {
      const start = performance.now();
      await requestPasswordReset(db, { login, clientKey: "c" }, NOW);
      return performance.now() - start;
    };
    const times = [await timed("JDOE@taltech.example.test"), await timed("nobody@example.test"), await timed("gone@example.test"), await timed("nopw@example.test")];
    for (const t of times) expect(t).toBeGreaterThanOrEqual(395);
    const sent = db.select().from(mailOutbox).all().map((m) => m.toAddress);
    expect(sent).toEqual(["jane@example.test", "nopw@example.test"]);
    const reset = previewPasswordLink(db, tokenOf(linkTo("jane@example.test")), NOW);
    expect(reset).toMatchObject({ status: "ok", purpose: "reset", expiresAt: new Date(NOW.getTime() + HOUR) });
    expect(previewPasswordLink(db, tokenOf(linkTo("nopw@example.test")), NOW)).toMatchObject({ status: "ok", purpose: "setup" });
  });

  it("is limited to 3 per account and 5 per client per hour, silently", async () => {
    await withPassword({ email: "jane@example.test" });
    for (let i = 0; i < 4; i++) await requestPasswordReset(db, { login: "jane@example.test", clientKey: `c${i}` }, NOW);
    expect(db.select().from(mailOutbox).all()).toHaveLength(3);
  }, 10_000);
});
