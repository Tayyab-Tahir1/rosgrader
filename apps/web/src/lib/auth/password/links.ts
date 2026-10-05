import { randomInt } from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { randomToken, sha256 } from "@/lib/crypto";
import type { Db } from "@/lib/db/db";
import { type PasswordToken, passwordTokens, userPasswords, type User, users } from "@/lib/db/schema";
import { enqueueMail } from "@/lib/mail/outbox";
import { assertAdmin, normalizeEmail } from "../authorize";
import { baseUrl } from "../invites";
import { destroyUserSessions } from "../session";
import { twoStepEnabled } from "../totp/enabled";
import { type Actor, DomainError } from "../types";
import { assertPasswordOk, findSignInUser, hasPassword, setPasswordHash, voidPasswordLinks } from "./accounts";
import { hashPassword } from "./hash";
import { loginKey, passwordLimiter } from "./limits";
import { queueSecurityNotice } from "./notice";

type Reader = Pick<Db, "select">;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export type LinkPurpose = "setup" | "reset";
export type LinkPreview = { status: "ok"; purpose: LinkPurpose; email: string; fullName: string; expiresAt: Date } | { status: "used" | "expired" | "unknown" };
export type UseLinkResult =
  | { ok: true; userId: number; purpose: LinkPurpose; twoStep: boolean }
  | { ok: false; reason: "used" | "expired" | "unknown" }
  | { ok: false; reason: "rate_limited"; retryAfterSec: number };

const HOUR_MS = 60 * 60 * 1000;
/** Admin-sent and bulk links (people may open their mail days later). */
const SENT_TTL_MS = 7 * 24 * HOUR_MS;
/** Self-service links: the person is waiting for the mail right now. */
const SELF_TTL_MS = HOUR_MS;
/** "Forgot password?" answers no faster than this (+ jitter), whether or not the account exists. */
const SETTLE_MS = 400;
const SETTLE_JITTER_MS = 100;

/**
 * Queue the link mail to the account's stored email, then void the user's older unused links and store the new one.
 * The mail goes first so an address the outbox refuses leaves no token behind.
 */
function issueLink(tx: Tx, user: User, purpose: LinkPurpose, ttlMs: number, actor: User | null, now: Date): void {
  const token = randomToken(32);
  const expiresAt = new Date(now.getTime() + ttlMs);
  const payload = { link: `${baseUrl()}/password/${token}`, purpose, email: user.email, expiresAt: expiresAt.toISOString(), actorName: actor?.fullName ?? null };
  enqueueMail(tx, user.email, "password_link", payload, { createdBy: actor?.id ?? null }, now);
  voidPasswordLinks(tx, user.id, now);
  tx.insert(passwordTokens).values({ userId: user.id, tokenHash: sha256(token), purpose, createdBy: actor?.id ?? null, createdAt: now, expiresAt }).run();
}

const purposeFor = (db: Reader, userId: number): LinkPurpose => (hasPassword(db, userId) ? "reset" : "setup");

function findToken(db: Reader, token: string): { row: PasswordToken; user: User } | undefined {
  if (!token) return undefined;
  return db.select({ row: passwordTokens, user: users }).from(passwordTokens).innerJoin(users, eq(users.id, passwordTokens.userId)).where(eq(passwordTokens.tokenHash, sha256(token))).get();
}

function statusOf(found: { row: PasswordToken; user: User } | undefined, now: Date): "ok" | "used" | "expired" | "unknown" {
  if (!found || !found.user.active) return "unknown";
  if (found.row.usedAt) return "used";
  if (found.row.expiresAt.getTime() <= now.getTime()) return "expired";
  return "ok";
}

/** What /password/<token> shows. */
export function previewPasswordLink(db: Reader, token: string, now: Date = new Date()): LinkPreview {
  const found = findToken(db, token);
  const status = statusOf(found, now);
  if (status !== "ok") return { status };
  return { status, purpose: found!.row.purpose, email: found!.user.email, fullName: found!.user.fullName, expiresAt: found!.row.expiresAt };
}

/**
 * Set the password through a link: policy check and hash first, then one IMMEDIATE transaction that claims the
 * token (still unused and unexpired, user still active), sets the password and signs the user out everywhere.
 */
export async function usePasswordLink(db: Db, token: string, password: string, now: Date = new Date(), clientKey?: string): Promise<UseLinkResult> {
  if (clientKey !== undefined) {
    const wait = passwordLimiter("linkClient").take(clientKey, now.getTime());
    if (wait > 0) return { ok: false, reason: "rate_limited", retryAfterSec: wait };
  }
  // the status is checked before any hash: a used, expired or unknown link costs nothing (fix item 2)
  const found = findToken(db, token);
  const status = statusOf(found, now);
  if (status !== "ok") return { ok: false, reason: status };
  const { user } = found!;
  assertPasswordOk(password, user);
  const hash = await hashPassword(password);
  return db.transaction(
    (tx): UseLinkResult => {
      const latest = findToken(tx, token);
      const current = statusOf(latest, now);
      if (current !== "ok") return { ok: false, reason: current };
      const claimed = tx
        .update(passwordTokens)
        .set({ usedAt: now })
        .where(and(eq(passwordTokens.id, latest!.row.id), isNull(passwordTokens.usedAt), gt(passwordTokens.expiresAt, now)))
        .run();
      if (claimed.changes !== 1) return { ok: false, reason: "used" };
      // a reset whenever they already have a password by now, whatever the link was issued as (fix item 1)
      const hadPassword = hasPassword(tx, user.id);
      const purpose: LinkPurpose = hadPassword ? "reset" : "setup";
      setPasswordHash(tx, user.id, hash, now);
      voidPasswordLinks(tx, user.id, now);
      destroyUserSessions(tx, user.id);
      audit(tx, { actorId: user.id, action: hadPassword ? "password.reset" : "password.create", target: `user:${user.id}`, meta: { via: "link", purpose, issuedAs: latest!.row.purpose } }, now);
      queueSecurityNotice(tx, user.id, hadPassword ? "password_changed" : "password_created", null, now);
      return { ok: true, userId: user.id, purpose, twoStep: twoStepEnabled(tx, user.id) };
    },
    { behavior: "immediate" },
  );
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Self-service "Forgot password?": mails a 1-hour link (reset, or setup for an account without a password) to the
 * stored email of an active account found by email or username. It never reveals whether the account exists: the
 * limiters are silent and the answer always takes at least ~400 ms. The caller kicks the mail worker.
 */
export async function requestPasswordReset(db: Db, input: { login: string; clientKey: string }, now: Date = new Date()): Promise<void> {
  const started = Date.now();
  const login = normalizeEmail(input.login);
  const limited = passwordLimiter("forgotClient").take(input.clientKey, now.getTime()) > 0 || passwordLimiter("forgotLogin").take(loginKey(login), now.getTime()) > 0;
  try {
    const user = limited ? undefined : findSignInUser(db, login);
    if (user) {
      db.transaction(
        (tx) => {
          const purpose = purposeFor(tx, user.id);
          issueLink(tx, user, purpose, SELF_TTL_MS, null, now);
          audit(tx, { actorId: null, action: "password.link_sent", target: `user:${user.id}`, meta: { purpose, self: true } }, now);
        },
        { behavior: "immediate" },
      );
    }
  } catch (error) {
    // the answer must not differ when something fails for an existing account (fix item 7): log the class only
    console.error(`[password] self-service link not issued: ${error instanceof Error ? error.name : "unknown error"}`);
  }
  await sleep(Math.max(0, SETTLE_MS + randomInt(SETTLE_JITTER_MS) - (Date.now() - started)));
}

/** Admin → Users → Send password link: setup or reset (whichever fits), 7 days, to the account's own email. */
export function sendPasswordLink(db: Db, actor: Actor, userId: number, now: Date = new Date()): void {
  db.transaction(
    (tx) => {
      const admin = assertAdmin(tx, actor);
      const target = tx.select().from(users).where(eq(users.id, userId)).get();
      if (!target) throw new DomainError("not_found", "That user no longer exists.");
      if (!target.active) throw new DomainError("not_active", "That account is deactivated.");
      const purpose = purposeFor(tx, target.id);
      issueLink(tx, target, purpose, SENT_TTL_MS, admin, now);
      audit(tx, { actorId: admin.id, action: "password.link_sent", target: `user:${target.id}`, meta: { purpose } }, now);
    },
    { behavior: "immediate" },
  );
}

/** Admin → Users → "Email set-up links": every active user without a password except the actor. */
export function sendSetupLinksToAll(db: Db, actor: Actor, now: Date = new Date()): { sent: number } {
  return db.transaction(
    (tx) => {
      const admin = assertAdmin(tx, actor);
      const targets = tx
        .select({ user: users })
        .from(users)
        .leftJoin(userPasswords, eq(userPasswords.userId, users.id))
        .where(and(eq(users.active, true), isNull(userPasswords.userId)))
        .orderBy(users.id)
        .all()
        .map((r) => r.user)
        .filter((u) => u.id !== admin.id);
      let sent = 0;
      for (const target of targets) {
        try {
          issueLink(tx, target, "setup", SENT_TTL_MS, admin, now);
          sent += 1;
        } catch (error) {
          // an address the outbox refuses is skipped (nothing was written for it); anything else aborts
          if (!(error instanceof DomainError)) throw error;
        }
      }
      audit(tx, { actorId: admin.id, action: "password.links_bulk", target: "users", meta: { count: sent } }, now);
      return { sent };
    },
    { behavior: "immediate" },
  );
}
