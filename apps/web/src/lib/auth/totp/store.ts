import { and, eq, gt, isNull, lt, or } from "drizzle-orm";
import { encode } from "uqr";
import { audit } from "@/lib/audit";
import { decrypt, encrypt } from "@/lib/crypto";
import type { Db } from "@/lib/db/db";
import { auditLog, type User, users, userTotp } from "@/lib/db/schema";
import { enqueueMail } from "@/lib/mail/outbox";
import { activeAdmins, seniorAdminId } from "../admin-rules";
import { assertAdmin } from "../authorize";
import { baseUrl } from "../invites";
import { recordSignIn, storedPassword, voidPasswordLinks } from "../password/accounts";
import { passwordFingerprint, verifyPassword } from "../password/hash";
import { passwordLimiter } from "../password/limits";
import { queueSecurityNotice } from "../password/notice";
import type { PendingTwoStep } from "../password/step-cookie";
import { type Actor, DomainError } from "../types";
import { twoStepEnabled } from "./enabled";
import { generateSecret, groupSecret, otpauthUri, verifyTotp } from "./totp";

export { twoStepEnabled };

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export interface TwoStepSetup {
  /** Grouped for typing ("ABCD EFGH …"). */
  secret: string;
  uri: string;
  /** QR modules (uqr `encode(uri).data`). */
  qr: boolean[][];
}

export type TwoStepSignIn = { ok: true; userId: number } | { ok: false; reason: "wrong_code" | "expired" | "rate_limited"; retryAfterSec?: number };

/** Right after a password is created (the /welcome offer), setting up two-step needs no password for this long. */
const WELCOME_WINDOW_MS = 15 * 60 * 1000;
/** A setup that was never confirmed stops counting after a day (the daily cleanup also clears it). */
const PENDING_TTL_MS = 24 * 60 * 60 * 1000;

function activeUser(db: Pick<Db, "select">, userId: number): User {
  const user = db.select().from(users).where(eq(users.id, userId)).get();
  if (!user || !user.active) throw new DomainError("not_active", "Your account is not active.");
  return user;
}

/** Checks the password for a sensitive two-step change (limited like sign-in attempts, per user). */
async function assertPassword(userId: number, hash: string, password: string | undefined, now: Date): Promise<void> {
  if (!password) throw new DomainError("password_required", "Enter your password.");
  if (passwordLimiter("reauth").take(`user:${userId}`, now.getTime()) > 0) throw new DomainError("rate_limited", "Too many tries. Wait a few minutes and try again.");
  if (!(await verifyPassword(password, hash))) throw new DomainError("wrong_password", "Your password is not right.");
}

/** Start (or restart) adding an authenticator. An existing one stays active until the new code confirms. */
export async function beginTwoStepSetup(db: Db, actor: Actor, input: { password?: string }, now: Date = new Date()): Promise<TwoStepSetup> {
  const user = activeUser(db, actor.id);
  const stored = storedPassword(db, user.id);
  if (!stored) throw new DomainError("no_password", "Create a password first.");
  const inWelcome = now.getTime() - stored.setAt.getTime() <= WELCOME_WINDOW_MS;
  if (twoStepEnabled(db, user.id) || !inWelcome) await assertPassword(user.id, stored.hash, input.password, now);
  const secret = generateSecret();
  const pending = { pendingEncSecret: encrypt(secret), pendingAt: now };
  db.insert(userTotp).values({ userId: user.id, ...pending }).onConflictDoUpdate({ target: userTotp.userId, set: pending }).run();
  const uri = otpauthUri(secret, user.email);
  return { secret: groupSecret(secret), uri, qr: encode(uri).data };
}

/** The first right code from the app makes the pending secret the active one. */
export function confirmTwoStepSetup(db: Db, actor: Actor, code: string, now: Date = new Date()): { ok: true } | { ok: false; reason: "wrong_code" | "no_setup" | "rate_limited" } {
  const user = activeUser(db, actor.id);
  if (passwordLimiter("setupConfirm").take(`user:${user.id}`, now.getTime()) > 0) return { ok: false, reason: "rate_limited" };
  const row = db.select().from(userTotp).where(eq(userTotp.userId, user.id)).get();
  if (!row?.pendingEncSecret || !row.pendingAt || now.getTime() - row.pendingAt.getTime() > PENDING_TTL_MS) return { ok: false, reason: "no_setup" };
  let secret: string;
  try {
    secret = decrypt(row.pendingEncSecret);
  } catch {
    return { ok: false, reason: "no_setup" };
  }
  const step = verifyTotp(secret, code, now, null);
  if (step === null) return { ok: false, reason: "wrong_code" };
  return db.transaction(
    (tx) => {
      const wasOn = twoStepEnabled(tx, user.id);
      const moved = tx
        .update(userTotp)
        .set({ encSecret: row.pendingEncSecret, enabledAt: now, pendingEncSecret: null, pendingAt: null, lastUsedStep: step })
        .where(and(eq(userTotp.userId, user.id), eq(userTotp.pendingEncSecret, row.pendingEncSecret!)))
        .run();
      if (moved.changes !== 1) return { ok: false as const, reason: "no_setup" as const };
      voidPasswordLinks(tx, user.id, now);
      audit(tx, { actorId: user.id, action: wasOn ? "twostep.change" : "twostep.enable", target: `user:${user.id}` }, now);
      queueSecurityNotice(tx, user.id, "twostep_on", null, now);
      return { ok: true as const };
    },
    { behavior: "immediate" },
  );
}

/** Profile → Turn off two-step (password required). */
export async function disableTwoStep(db: Db, actor: Actor, password: string, now: Date = new Date()): Promise<void> {
  const user = activeUser(db, actor.id);
  const stored = storedPassword(db, user.id);
  if (!stored) throw new DomainError("no_password", "Create a password first.");
  await assertPassword(user.id, stored.hash, password, now);
  db.transaction(
    (tx) => {
      const wasOn = twoStepEnabled(tx, user.id);
      tx.delete(userTotp).where(eq(userTotp.userId, user.id)).run();
      if (!wasOn) return;
      audit(tx, { actorId: user.id, action: "twostep.disable", target: `user:${user.id}` }, now);
      queueSecurityNotice(tx, user.id, "twostep_off", null, now);
    },
    { behavior: "immediate" },
  );
}

/** Tell every other active admin (not the actor, not the target) that an admin's two-step was reset. */
function notifyAdminReset(tx: Tx, actor: User, target: User, now: Date): void {
  const link = `${baseUrl()}/admin/users`;
  for (const admin of activeAdmins(tx)) {
    if (admin.id === actor.id || admin.id === target.id) continue;
    const to = tx.select({ email: users.email }).from(users).where(eq(users.id, admin.id)).get()?.email;
    if (to) enqueueMail(tx, to, "admin_twostep_reset", { actorName: actor.fullName, targetName: target.fullName, link }, { createdBy: actor.id }, now);
  }
}

/**
 * Admin → Users → Reset two-step (a lost phone). Any admin may reset a grader's; only the senior admin may reset
 * another admin's (the S14 Set-UPN rule); nobody resets their own here (Profile).
 */
export function adminResetTwoStep(db: Db, actor: Actor, userId: number, now: Date = new Date()): void {
  db.transaction(
    (tx) => {
      const admin = assertAdmin(tx, actor);
      if (userId === admin.id) throw new DomainError("self", "Use Profile to change your own two-step.");
      const target = tx.select().from(users).where(eq(users.id, userId)).get();
      if (!target) throw new DomainError("not_found", "That user no longer exists.");
      if (!target.active) throw new DomainError("not_active", "That account is deactivated.");
      if (target.role === "admin" && seniorAdminId(tx) !== admin.id) throw new DomainError("not_allowed", "Only the senior admin can reset another admin's two-step.");
      if (!twoStepEnabled(tx, target.id)) throw new DomainError("not_enabled", "Two-step is not on for this user.");
      tx.delete(userTotp).where(eq(userTotp.userId, target.id)).run();
      queueSecurityNotice(tx, target.id, "twostep_reset", admin.id, now);
      if (target.role === "admin") notifyAdminReset(tx, admin, target, now);
      audit(tx, { actorId: admin.id, action: "twostep.admin_reset", target: `user:${target.id}`, meta: { role: target.role } }, now);
    },
    { behavior: "immediate" },
  );
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A wrong code after a right password: counted against the daily cap (fix item 3), and the first one in 24 h mails
 * the person (their password may be known to someone else). The audit log keeps that once-a-day rule across restarts.
 */
function twoStepFailed(db: Db, userId: number, now: Date): TwoStepSignIn {
  passwordLimiter("codeDaily").record(`user:${userId}`, now.getTime());
  audit(db, { actorId: null, action: "login.password", target: `user:${userId}`, meta: { result: "two_step_failed" } }, now);
  const noticed = db
    .select({ id: auditLog.id })
    .from(auditLog)
    .where(and(eq(auditLog.action, "twostep.failed_notice"), eq(auditLog.target, `user:${userId}`), gt(auditLog.at, new Date(now.getTime() - DAY_MS))))
    .get();
  if (!noticed) {
    queueSecurityNotice(db, userId, "twostep_failed", null, now);
    audit(db, { actorId: null, action: "twostep.failed_notice", target: `user:${userId}` }, now);
  }
  return { ok: false, reason: "wrong_code" };
}

/** A re-submitted, already accepted code: not counted against the daily cap and no notice (round 2 info). */
function codeResent(db: Db, userId: number, now: Date): TwoStepSignIn {
  audit(db, { actorId: null, action: "login.password", target: `user:${userId}`, meta: { result: "two_step_replay" } }, now);
  return { ok: false, reason: "wrong_code" };
}

/**
 * The second step of a password sign-in. The pending sign-in is void when the user is no longer active, two-step
 * was turned off, or the password changed since the first step. A code is accepted once (`last_used_step`).
 */
export function completeTwoStepSignIn(db: Db, pending: PendingTwoStep, code: string, now: Date = new Date()): TwoStepSignIn {
  const wait = Math.max(passwordLimiter("codeDaily").blocked(`user:${pending.userId}`, now.getTime()), passwordLimiter("code").take(`user:${pending.userId}`, now.getTime()));
  if (wait > 0) return { ok: false, reason: "rate_limited", retryAfterSec: wait };
  const user = db.select().from(users).where(eq(users.id, pending.userId)).get();
  const stored = user?.active ? storedPassword(db, pending.userId) : undefined;
  const row = db.select().from(userTotp).where(eq(userTotp.userId, pending.userId)).get();
  if (!stored || passwordFingerprint(stored.hash) !== pending.fingerprint || !row?.encSecret || !row.enabledAt) return { ok: false, reason: "expired" };
  let secret: string;
  try {
    secret = decrypt(row.encSecret);
  } catch {
    return { ok: false, reason: "expired" };
  }
  const step = verifyTotp(secret, code, now, row.lastUsedStep);
  if (step === null) {
    // the code that was just accepted, sent again (a double submit): refused, but not a guess
    const resent = row.lastUsedStep !== null && verifyTotp(secret, code, now, row.lastUsedStep - 1) === row.lastUsedStep;
    return resent ? codeResent(db, pending.userId, now) : twoStepFailed(db, pending.userId, now);
  }
  const used = db
    .update(userTotp)
    .set({ lastUsedStep: step })
    .where(and(eq(userTotp.userId, pending.userId), or(isNull(userTotp.lastUsedStep), lt(userTotp.lastUsedStep, step))))
    .run();
  // a concurrent submit of the same code won the step
  if (used.changes !== 1) return codeResent(db, pending.userId, now);
  recordSignIn(db, pending.userId, now);
  return { ok: true, userId: pending.userId };
}
