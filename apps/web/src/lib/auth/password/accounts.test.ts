import { and, eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sha256 } from "@/lib/crypto";
import type { Db } from "@/lib/db/db";
import { auditLog, mailOutbox, sessions, userPasswords, users, userTotp } from "@/lib/db/schema";
import { insertUser, memoryDb, testEnv } from "@/test/helpers";
import { createSession } from "../session";
import { changePassword, createPassword, findSignInUser, hasPassword, setPasswordHash, signInStatus, signInWithPassword, usersWithoutPassword } from "./accounts";
import { hashPassword, passwordFingerprint } from "./hash";
import { resetPasswordLimits } from "./limits";

const NOW = new Date("2026-10-05T10:00:00Z");
const PW = "correct horse battery";
let db: Db;

beforeAll(testEnv);
beforeEach(() => {
  db = memoryDb();
  resetPasswordLimits();
});

async function withPassword(overrides: Partial<typeof users.$inferInsert> = {}, password = PW) {
  const user = insertUser(db, "grader", overrides);
  db.insert(userPasswords).values({ userId: user.id, hash: await hashPassword(password), setAt: NOW }).run();
  return user;
}

const auditOf = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action)).all();
const sign = (login: string, password = PW, clientKey = "1.2.3.4") => signInWithPassword(db, { login, password, clientKey }, NOW);

describe("findSignInUser", () => {
  it("matches the email first, then a unique username, active users only", async () => {
    const a = insertUser(db, "grader", { email: "Jane.Doe@example.test", username: "jdoe" });
    insertUser(db, "grader", { email: "other@example.test", username: "dup" });
    insertUser(db, "grader", { email: "third@example.test", username: "DUP" });
    const gone = insertUser(db, "grader", { email: "gone@example.test", username: "gone", active: false });
    expect(findSignInUser(db, " jane.doe@EXAMPLE.test ")?.id).toBe(a.id);
    expect(findSignInUser(db, "JDOE")?.id).toBe(a.id);
    expect(findSignInUser(db, "dup")).toBeUndefined();
    expect(findSignInUser(db, "gone@example.test")).toBeUndefined();
    expect(findSignInUser(db, "gone")).toBeUndefined();
    expect(gone.id).toBeGreaterThan(0);
    expect(findSignInUser(db, "")).toBeUndefined();
  });
});

describe("signInWithPassword", () => {
  it("signs in by email or username and reports the fingerprint, stamping lastLoginAt without two-step", async () => {
    const user = await withPassword({ email: "jane@example.test", username: "jane.doe@taltech.example.test" });
    const byEmail = await sign("JANE@example.test");
    const stored = db.select().from(userPasswords).where(eq(userPasswords.userId, user.id)).get()!;
    expect(byEmail).toEqual({ ok: true, userId: user.id, twoStep: false, fingerprint: passwordFingerprint(stored.hash) });
    expect(await sign("jane.doe@taltech.example.test")).toMatchObject({ ok: true, userId: user.id });
    expect(db.select().from(users).where(eq(users.id, user.id)).get()!.lastLoginAt).toEqual(NOW);
    expect(auditOf("login.password").map((a) => a.meta)).toEqual([{ result: "ok" }, { result: "ok" }]);
  });

  it("gives the same answer for an unknown login, an inactive user, no password and a wrong password, never logging the typed text", async () => {
    await withPassword({ email: "jane@example.test" });
    await withPassword({ email: "gone@example.test", active: false });
    insertUser(db, "grader", { email: "nopw@example.test" });
    const results = [await sign("nobody@example.test"), await sign("gone@example.test"), await sign("nopw@example.test"), await sign("jane@example.test", "wrong password!!")];
    for (const r of results) expect(r).toEqual({ ok: false, reason: "invalid" });
    const failures = auditOf("login.password");
    expect(failures).toHaveLength(4);
    for (const f of failures) {
      expect(f.actorId).toBeNull();
      expect(f.target).toMatch(/^login:[0-9a-f]{12}$/);
      expect(f.meta).toEqual({ result: "failed" });
    }
    // item 10: a keyed hash, not a plain sha256 an attacker could test guesses against; stable per login
    expect(failures[0].target).not.toBe(`login:${sha256("nobody@example.test").slice(0, 12)}`);
    await sign("nobody@example.test");
    expect(auditOf("login.password").at(-1)?.target).toBe(failures[0].target);
    expect(JSON.stringify(failures)).not.toMatch(/nobody|wrong password/);
  });

  it("does not stamp lastLoginAt when two-step is on (that waits for the code)", async () => {
    const user = await withPassword({ email: "jane@example.test" });
    db.insert(userTotp).values({ userId: user.id, encSecret: "x", enabledAt: NOW }).run();
    expect(await sign("jane@example.test")).toMatchObject({ ok: true, twoStep: true });
    expect(db.select().from(users).where(eq(users.id, user.id)).get()!.lastLoginAt).toBeNull();
    expect(auditOf("login.password")).toHaveLength(0);
  });

  it("rate-limits per account (10) and per client (20) before hashing", async () => {
    await withPassword({ email: "jane@example.test" });
    for (let i = 0; i < 10; i++) await sign("jane@example.test", "wrong password!!", `c${i}`);
    const limited = await sign("jane@example.test", PW, "fresh");
    expect(limited).toMatchObject({ ok: false, reason: "rate_limited" });
    expect((limited as { retryAfterSec: number }).retryAfterSec).toBeGreaterThan(0);
    for (let i = 0; i < 20; i++) await sign(`x${i}@example.test`, PW, "busy");
    expect(await sign("y@example.test", PW, "busy")).toMatchObject({ ok: false, reason: "rate_limited" });
  }, 20_000);

  it("re-hashes a password stored with old parameters after a successful sign-in", async () => {
    const { scryptSync } = await import("node:crypto");
    const salt = Buffer.alloc(16, 3);
    const old = `scrypt$14$8$1$${salt.toString("base64url")}$${scryptSync(PW, salt, 32, { N: 2 ** 14, r: 8, p: 1 }).toString("base64url")}`;
    const user = insertUser(db, "grader", { email: "jane@example.test" });
    db.insert(userPasswords).values({ userId: user.id, hash: old, setAt: NOW }).run();
    expect(await sign("jane@example.test")).toMatchObject({ ok: true });
    expect(db.select().from(userPasswords).where(eq(userPasswords.userId, user.id)).get()!.hash).toMatch(/^scrypt\$15\$8\$3\$/);
  });
});

describe("S33 fix round 1: limiters", () => {
  it("item 4: a client over its limit is refused before the per-account limiter counts anything", async () => {
    await withPassword({ email: "jane@example.test" });
    for (let i = 0; i < 20; i++) await sign(`other${i}@example.test`, "wrong password!!", "busy");
    for (let i = 0; i < 15; i++) expect(await sign("jane@example.test", "wrong password!!", "busy")).toMatchObject({ reason: "rate_limited" });
    expect(await sign("jane@example.test", PW, "elsewhere")).toMatchObject({ ok: true });
  }, 20_000);

  it("item 5: only failures count against an account, so its owner's successes never lock it", async () => {
    await withPassword({ email: "jane@example.test" });
    for (let i = 0; i < 12; i++) expect(await sign("jane@example.test", PW, `c${i}`)).toMatchObject({ ok: true });
  }, 20_000);

  it("R2: concurrent wrong guesses cannot get past the per-account limit of 10", async () => {
    await withPassword({ email: "jane@example.test" });
    const results = await Promise.all(Array.from({ length: 22 }, (_, i) => sign("jane@example.test", "wrong password!!", `c${i}`)));
    expect(results.filter((r) => !r.ok && r.reason === "invalid")).toHaveLength(10);
    expect(results.filter((r) => !r.ok && r.reason === "rate_limited")).toHaveLength(12);
  }, 20_000);

  it("item 6: failures typed as `user:<id>` do not block that user's Profile re-authentication", async () => {
    const user = await withPassword({ email: "jane@example.test" });
    for (let i = 0; i < 11; i++) await sign(`user:${user.id}`, "wrong password!!", `c${i}`);
    await changePassword(db, { id: user.id, role: user.role }, { current: PW, next: "another good one", keepSessionToken: null }, NOW);
  }, 20_000);

  it("item 2: a full hash queue answers rate_limited instead of waiting", async () => {
    await withPassword({ email: "jane@example.test" });
    const flood = Array.from({ length: 22 }, (_, i) => hashPassword(`flood password ${i}`));
    expect(await sign("jane@example.test")).toEqual({ ok: false, reason: "rate_limited", retryAfterSec: 5 });
    await Promise.all(flood);
  }, 20_000);
});

describe("createPassword / changePassword", () => {
  it("item 8: creating a password signs out the user's other sessions, keeping this one", async () => {
    const user = insertUser(db, "grader", { email: "jane@example.test" });
    const mine = createSession(db, user.id, { now: NOW });
    createSession(db, user.id, { now: NOW });
    await createPassword(db, { id: user.id, role: user.role }, PW, NOW, mine.token);
    expect(db.select().from(sessions).where(eq(sessions.userId, user.id)).all().map((s) => s.id)).toEqual([sha256(mine.token)]);
  });

  it("creates a password once, checks the policy, and sends a security notice", async () => {
    const user = insertUser(db, "grader", { email: "jane@example.test", fullName: "Jane Doe" });
    const actor = { id: user.id, role: user.role };
    await expect(createPassword(db, actor, "short", NOW)).rejects.toMatchObject({ code: "weak_password" });
    expect(hasPassword(db, user.id)).toBe(false);
    await createPassword(db, actor, PW, NOW);
    expect(hasPassword(db, user.id)).toBe(true);
    await expect(createPassword(db, actor, PW, NOW)).rejects.toMatchObject({ code: "password_exists" });
    expect(auditOf("password.create")).toHaveLength(1);
    expect(db.select().from(mailOutbox).all().map((m) => [m.toAddress, m.template])).toEqual([["jane@example.test", "security_notice"]]);
  });

  it("changes the password only with the right current one, keeps this session and signs out the others", async () => {
    const user = await withPassword({ email: "jane@example.test" });
    const actor = { id: user.id, role: user.role };
    const mine = createSession(db, user.id, { now: NOW });
    createSession(db, user.id, { now: NOW });
    const other = insertUser(db, "grader");
    createSession(db, other.id, { now: NOW });
    await expect(changePassword(db, actor, { current: "wrong password!!", next: "another good one", keepSessionToken: mine.token }, NOW)).rejects.toMatchObject({ code: "wrong_password" });
    await expect(changePassword(db, actor, { current: PW, next: PW, keepSessionToken: mine.token }, NOW)).rejects.toMatchObject({ code: "same_password" });
    await expect(changePassword(db, actor, { current: PW, next: "tiny", keepSessionToken: mine.token }, NOW)).rejects.toMatchObject({ code: "weak_password" });
    await changePassword(db, actor, { current: PW, next: "another good one", keepSessionToken: mine.token }, NOW);
    expect(db.select().from(sessions).where(eq(sessions.userId, user.id)).all().map((s) => s.id)).toEqual([sha256(mine.token)]);
    expect(db.select().from(sessions).where(eq(sessions.userId, other.id)).all()).toHaveLength(1);
    expect(await sign("jane@example.test", "another good one")).toMatchObject({ ok: true });
    expect(auditOf("password.change")).toHaveLength(1);
    expect(db.select().from(mailOutbox).where(and(eq(mailOutbox.template, "security_notice"))).all()).toHaveLength(1);
  });

  it("refuses a change when the password changed after the current one was checked", async () => {
    const user = await withPassword({ email: "jane@example.test" });
    const actor = { id: user.id, role: user.role };
    const racing = changePassword(db, actor, { current: PW, next: "another good one", keepSessionToken: null }, NOW);
    setPasswordHash(db, user.id, await hashPassword("a third password"), new Date(NOW.getTime() + 1));
    await expect(racing).rejects.toMatchObject({ code: "changed_meanwhile" });
  });

  it("refuses a deactivated actor and one without a password", async () => {
    const gone = await withPassword({ active: false });
    await expect(createPassword(db, { id: gone.id, role: "grader" }, PW, NOW)).rejects.toMatchObject({ code: "not_active" });
    const nopw = insertUser(db, "grader");
    await expect(changePassword(db, { id: nopw.id, role: "grader" }, { current: PW, next: "another good one", keepSessionToken: null }, NOW)).rejects.toMatchObject({ code: "no_password" });
  });
});

describe("signInStatus / usersWithoutPassword", () => {
  it("reports password and two-step per user and counts active users without a password", async () => {
    const a = await withPassword();
    const b = insertUser(db, "grader");
    insertUser(db, "grader", { active: false });
    db.insert(userTotp).values({ userId: a.id, encSecret: "x", enabledAt: NOW }).run();
    db.insert(userTotp).values({ userId: b.id, pendingEncSecret: "y", pendingAt: NOW }).run();
    const status = signInStatus(db, [a.id, b.id]);
    expect(status.get(a.id)).toEqual({ password: true, twoStep: true });
    expect(status.get(b.id)).toEqual({ password: false, twoStep: false });
    expect(signInStatus(db, []).size).toBe(0);
    expect(usersWithoutPassword(db)).toBe(1);
    // round 3 L8: the viewer is left out, as sendSetupLinksToAll does
    expect(usersWithoutPassword(db, b.id)).toBe(0);
    expect(usersWithoutPassword(db, a.id)).toBe(1);
  });
});
