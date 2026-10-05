import { or, sql, TransactionRollbackError } from "drizzle-orm";
import { audit } from "@/lib/audit";
import type { Db } from "@/lib/db/db";
import { type Invite, users } from "@/lib/db/schema";
import { normalizeEmail } from "./authorize";
import { checkInvite, claimInvite, type Tx } from "./gate";
import { findInviteByToken } from "./invites";
import { normalizeFullName } from "./name";
import { assertPasswordOk, setPasswordHash, voidPasswordLinks } from "./password/accounts";
import { hashPassword } from "./password/hash";
import { passwordLimiter } from "./password/limits";
import { queueSecurityNotice } from "./password/notice";
import type { RefusalReason } from "./types";

export type AcceptResult =
  | { ok: true; userId: number }
  | { ok: false; reason: "unknown" | "used" | "expired" | "revoked" | "no_email" | "already_a_user" }
  | { ok: false; reason: "rate_limited"; retryAfterSec: number };
type Refusal = Exclude<Extract<AcceptResult, { ok: false }>, { reason: "rate_limited" }>;

const REASONS: Partial<Record<RefusalReason, Refusal["reason"]>> = { invite_used: "used", invite_expired: "expired", invite_revoked: "revoked" };

/** An existing account already holds this value as its email or its username (accounts are unique across both). */
export function accountHolding(tx: Pick<Db, "select">, value: string): boolean {
  const v = normalizeEmail(value);
  return tx.select({ id: users.id }).from(users).where(or(sql`lower(${users.email}) = ${v}`, sql`lower(${users.username}) = ${v}`)).get() !== undefined;
}

/** Is this invite redeemable right now? Run before hashing (fix item 2) and again inside the transaction. */
function precheck(db: Pick<Db, "select">, token: string, now: Date): { ok: true; invite: Invite; email: string } | Refusal {
  const invite = findInviteByToken(db, token);
  if (!invite?.boundEmail) return { ok: false, reason: invite ? "no_email" : "unknown" };
  const email = normalizeEmail(invite.boundEmail);
  const checked = checkInvite(db, token, [email], now);
  if (!checked.ok) return { ok: false, reason: REASONS[checked.reason] ?? "unknown" };
  if (accountHolding(db, email)) return { ok: false, reason: "already_a_user" };
  return { ok: true, invite: checked.invite, email };
}

function redeem(tx: Tx, token: string, fullName: string, hash: string, now: Date): AcceptResult {
  const checked = precheck(tx, token, now);
  if (!checked.ok) return checked;
  const { email } = checked;
  const role = checked.invite.role;
  const [user] = tx
    .insert(users)
    .values({ role, active: true, email, username: email, fullName, emailVouched: true, invitedBy: checked.invite.createdBy, adminSince: role === "admin" ? now : null, moodleUserId: null, createdAt: now, lastLoginAt: now })
    .returning({ id: users.id })
    .all();
  setPasswordHash(tx, user.id, hash, now);
  voidPasswordLinks(tx, user.id, now);
  claimInvite(tx, checked.invite, user.id, now);
  audit(tx, { actorId: user.id, action: "password.create", target: `user:${user.id}`, meta: { via: "invite" } }, now);
  queueSecurityNotice(tx, user.id, "password_created", null, now);
  return { ok: true, userId: user.id };
}

/**
 * S33: redeem an invite by creating the account with a password (the invite page). The invite is checked first (a
 * dead invite costs no hash), then the name and password are checked and hashed; then one IMMEDIATE transaction re-checks the invite and creates the user. A concurrent redeem
 * rolls back to `used`. A weak password or bad name throws DomainError. The caller signs the person in and kicks the
 * mail worker.
 */
export async function acceptInvite(db: Db, token: string, input: { fullName: string; password: string; clientKey?: string }, now: Date = new Date()): Promise<AcceptResult> {
  if (input.clientKey !== undefined) {
    const wait = passwordLimiter("inviteClient").take(input.clientKey, now.getTime());
    if (wait > 0) return { ok: false, reason: "rate_limited", retryAfterSec: wait };
  }
  const fullName = normalizeFullName(input.fullName);
  const checked = precheck(db, token, now);
  if (!checked.ok) return checked;
  assertPasswordOk(input.password, { email: checked.email, fullName });
  const hash = await hashPassword(input.password);
  try {
    return db.transaction((tx) => redeem(tx, token, fullName, hash, now), { behavior: "immediate" });
  } catch (error) {
    if (error instanceof TransactionRollbackError) return { ok: false, reason: "used" };
    throw error;
  }
}
