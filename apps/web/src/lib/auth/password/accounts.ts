import { and, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { createHash, createHmac } from "node:crypto";
import { sha256 } from "@/lib/crypto";
import type { Db } from "@/lib/db/db";
import { passwordTokens, type User, userPasswords, users, userTotp } from "@/lib/db/schema";
import { normalizeEmail } from "../authorize";
import { destroyOtherSessions } from "../session";
import { twoStepEnabled } from "../totp/enabled";
import { type Actor, DomainError } from "../types";
import { hashPassword, needsRehash, passwordFingerprint, verifyDummy, verifyPassword } from "./hash";
import { loginKey, passwordLimiter } from "./limits";
import { queueSecurityNotice } from "./notice";
import { passwordProblem } from "./policy";

type Reader = Pick<Db, "select">;

export type PasswordSignIn =
  | { ok: true; userId: number; twoStep: boolean; fingerprint: string }
  | { ok: false; reason: "invalid" | "rate_limited"; retryAfterSec?: number };

/**
 * The account a typed login names: its stored email, else its username when exactly one user has it. Active users
 * only (an inactive email match does not fall through to someone else's username).
 */
export function findSignInUser(db: Reader, login: string): User | undefined {
  const value = normalizeEmail(login);
  if (!value) return undefined;
  const byEmail = db.select().from(users).where(sql`lower(${users.email}) = ${value}`).get();
  if (byEmail) return byEmail.active ? byEmail : undefined;
  const byName = db.select().from(users).where(sql`lower(${users.username}) = ${value}`).limit(2).all();
  return byName.length === 1 && byName[0].active ? byName[0] : undefined;
}

export function storedPassword(db: Reader, userId: number): { hash: string; setAt: Date } | undefined {
  return db.select({ hash: userPasswords.hash, setAt: userPasswords.setAt }).from(userPasswords).where(eq(userPasswords.userId, userId)).get();
}

export function hasPassword(db: Reader, userId: number): boolean {
  return storedPassword(db, userId) !== undefined;
}

/** Insert or replace the stored hash (inside the caller's transaction). */
export function setPasswordHash(tx: Pick<Db, "insert">, userId: number, hash: string, now: Date): void {
  tx.insert(userPasswords).values({ userId, hash, setAt: now }).onConflictDoUpdate({ target: userPasswords.userId, set: { hash, setAt: now } }).run();
}

/** Throws `weak_password` with the policy's message. */
export function assertPasswordOk(password: string, who: { email: string; fullName?: string | null }): void {
  const problem = passwordProblem(password, who);
  if (problem) throw new DomainError("weak_password", problem);
}

function auditKey(): Buffer {
  const raw = process.env.ROSGRADER_SECRET_KEY;
  if (!raw) throw new Error("ROSGRADER_SECRET_KEY is not set");
  return createHash("sha256").update("login-audit:").update(Buffer.from(raw, "base64")).digest();
}

/** A failed login is audited under a keyed hash of the typed login: stable for correlation, not testable offline. */
const loginTarget = (login: string) => `login:${createHmac("sha256", auditKey()).update(login).digest("hex").slice(0, 12)}`;

/**
 * Fix item 1: any password change or two-step change voids every unused set-up/reset link of the user, so an old
 * link can never set a password around the second step.
 */
export function voidPasswordLinks(tx: Pick<Db, "update">, userId: number, now: Date): void {
  tx.update(passwordTokens).set({ usedAt: now }).where(and(eq(passwordTokens.userId, userId), isNull(passwordTokens.usedAt))).run();
}

function failed(db: Db, login: string, now: Date): PasswordSignIn {
  audit(db, { actorId: null, action: "login.password", target: loginTarget(login), meta: { result: "failed" } }, now);
  return { ok: false, reason: "invalid" };
}

const BUSY_RETRY_SEC = 5;

/** Stamp a completed sign-in (no second step, or after the code). */
export function recordSignIn(db: Pick<Db, "update" | "insert">, userId: number, now: Date): void {
  db.update(users).set({ lastLoginAt: now }).where(eq(users.id, userId)).run();
  audit(db, { actorId: userId, action: "login.password", target: `user:${userId}`, meta: { result: "ok" } }, now);
}

/**
 * The password step of signing in. An unknown login, an inactive user, no password and a wrong password all give
 * the same answer after one scrypt verify. The limiters run first, so a limited request costs no hash.
 */
export async function signInWithPassword(db: Db, input: { login: string; password: string; clientKey: string }, now: Date = new Date()): Promise<PasswordSignIn> {
  const login = normalizeEmail(input.login);
  // the client limit first: a limited client costs nothing and counts against no account (fix item 4)
  const clientWait = passwordLimiter("signInClient").take(input.clientKey, now.getTime());
  if (clientWait > 0) return { ok: false, reason: "rate_limited", retryAfterSec: clientWait };
  // Only failures count against an account (fix item 5), so its owner's own sign-ins never lock it. The hit is taken
  // now, before the hash, so concurrent guesses can't all pass the check (round 2 R2), and handed back on success.
  const perLogin = passwordLimiter("signInLogin");
  const key = loginKey(login);
  const loginWait = perLogin.take(key, now.getTime());
  if (loginWait > 0) return { ok: false, reason: "rate_limited", retryAfterSec: loginWait };
  let result: PasswordSignIn;
  try {
    result = await checkPassword(db, login, input.password, now);
  } catch (error) {
    perLogin.release(key, now.getTime());
    if (error instanceof DomainError && error.code === "busy") return { ok: false, reason: "rate_limited", retryAfterSec: BUSY_RETRY_SEC };
    throw error;
  }
  if (result.ok) perLogin.release(key, now.getTime());
  return result;
}

/** The password step proper (after the limiters): one scrypt verify whatever the outcome. */
async function checkPassword(db: Db, login: string, password: string, now: Date): Promise<PasswordSignIn> {
  const user = findSignInUser(db, login);
  const stored = user ? storedPassword(db, user.id) : undefined;
  if (!user || !stored) {
    await verifyDummy(password);
    return failed(db, login, now);
  }
  if (!(await verifyPassword(password, stored.hash))) return failed(db, login, now);
  let hash = stored.hash;
  if (needsRehash(hash)) {
    const fresh = await hashPassword(password);
    const changed = db.update(userPasswords).set({ hash: fresh }).where(and(eq(userPasswords.userId, user.id), eq(userPasswords.hash, stored.hash))).run();
    if (changed.changes === 1) hash = fresh;
  }
  const twoStep = twoStepEnabled(db, user.id);
  if (!twoStep) recordSignIn(db, user.id, now);
  return { ok: true, userId: user.id, twoStep, fingerprint: passwordFingerprint(hash) };
}

function activeUser(db: Reader, actor: Actor): User {
  const user = db.select().from(users).where(eq(users.id, actor.id)).get();
  if (!user || !user.active) throw new DomainError("not_active", "Your account is not active.");
  return user;
}

/**
 * Profile → Create password, for a signed-in user who has none yet (no current password to check). Signs out the
 * user's other sessions, keeping `keepSessionToken`'s (fix item 8).
 */
export async function createPassword(db: Db, actor: Actor, password: string, now: Date = new Date(), keepSessionToken: string | null = null): Promise<void> {
  const user = activeUser(db, actor);
  if (hasPassword(db, user.id)) throw new DomainError("password_exists", "You already have a password. Use Change password.");
  assertPasswordOk(password, user);
  const hash = await hashPassword(password);
  db.transaction(
    (tx) => {
      activeUser(tx, actor);
      if (hasPassword(tx, user.id)) throw new DomainError("password_exists", "You already have a password. Use Change password.");
      setPasswordHash(tx, user.id, hash, now);
      voidPasswordLinks(tx, user.id, now);
      destroyOtherSessions(tx, user.id, keepSessionToken ? sha256(keepSessionToken) : null);
      audit(tx, { actorId: user.id, action: "password.create", target: `user:${user.id}`, meta: { via: "profile" } }, now);
      queueSecurityNotice(tx, user.id, "password_created", null, now);
    },
    { behavior: "immediate" },
  );
}

/** Profile → Change password: the current password is required; every other session of the user is signed out. */
export async function changePassword(db: Db, actor: Actor, input: { current: string; next: string; keepSessionToken: string | null }, now: Date = new Date()): Promise<void> {
  const user = activeUser(db, actor);
  const stored = storedPassword(db, user.id);
  if (!stored) throw new DomainError("no_password", "You don't have a password yet. Create one first.");
  if (passwordLimiter("reauth").take(`user:${user.id}`, now.getTime()) > 0) throw new DomainError("rate_limited", "Too many tries. Wait a few minutes and try again.");
  if (!(await verifyPassword(input.current, stored.hash))) throw new DomainError("wrong_password", "Your current password is not right.");
  if (input.next === input.current) throw new DomainError("same_password", "Choose a password different from your current one.");
  assertPasswordOk(input.next, user);
  const hash = await hashPassword(input.next);
  db.transaction(
    (tx) => {
      activeUser(tx, actor);
      const latest = storedPassword(tx, user.id);
      if (!latest || latest.setAt.getTime() !== stored.setAt.getTime() || latest.hash !== stored.hash) throw new DomainError("changed_meanwhile", "Your password was just changed elsewhere. Try again.");
      setPasswordHash(tx, user.id, hash, now);
      voidPasswordLinks(tx, user.id, now);
      destroyOtherSessions(tx, user.id, input.keepSessionToken ? sha256(input.keepSessionToken) : null);
      audit(tx, { actorId: user.id, action: "password.change", target: `user:${user.id}` }, now);
      queueSecurityNotice(tx, user.id, "password_changed", null, now);
    },
    { behavior: "immediate" },
  );
}

/** Admin → Users "Sign-in" column. */
export function signInStatus(db: Reader, userIds: readonly number[]): Map<number, { password: boolean; twoStep: boolean }> {
  const out = new Map<number, { password: boolean; twoStep: boolean }>();
  if (userIds.length === 0) return out;
  const withPassword = new Set(db.select({ id: userPasswords.userId }).from(userPasswords).where(inArray(userPasswords.userId, [...userIds])).all().map((r) => r.id));
  const withTwoStep = new Set(
    db
      .select({ id: userTotp.userId })
      .from(userTotp)
      .where(and(inArray(userTotp.userId, [...userIds]), isNotNull(userTotp.encSecret), isNotNull(userTotp.enabledAt)))
      .all()
      .map((r) => r.id),
  );
  for (const id of userIds) out.set(id, { password: withPassword.has(id), twoStep: withTwoStep.has(id) });
  return out;
}

/** Active users without a password, leaving out `excludeUserId` (the viewer, as `sendSetupLinksToAll` does). */
export function usersWithoutPassword(db: Reader, excludeUserId?: number): number {
  const [row] = db
    .select({ n: sql<number>`count(*)` })
    .from(users)
    .leftJoin(userPasswords, eq(userPasswords.userId, users.id))
    .where(and(eq(users.active, true), isNull(userPasswords.userId), excludeUserId === undefined ? undefined : ne(users.id, excludeUserId)))
    .all();
  return row?.n ?? 0;
}
