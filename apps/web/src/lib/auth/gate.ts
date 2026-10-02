import { and, eq, isNull, sql, TransactionRollbackError } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { encrypt } from "@/lib/crypto";
import type { Db } from "@/lib/db/db";
import { invites, type Role, type User, users } from "@/lib/db/schema";
import { normalizeEmail } from "./authorize";
import { findInviteByToken, inviteStatus } from "./invites";
import { identityLogins } from "./uniid/moodle-identity";
import type { AdmitResult, RefusalReason, VerifiedIdentity } from "./types";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** Refreshed on every login. */
function loginFields(identity: VerifiedIdentity, now: Date) {
  return {
    fullName: identity.fullName,
    lastLoginAt: now,
    ...(identity.moodleToken ? { encMoodleToken: encrypt(identity.moodleToken) } : {}),
  };
}

/** The Moodle account binding is written on first login and never overwritten afterwards. */
function bindFields(user: User | undefined, identity: VerifiedIdentity) {
  return user?.moodleUserId == null ? { moodleUserId: identity.moodleUserId, username: identity.username } : {};
}

/** True when the identity's Moodle account differs from the bound one, or is bound to another user. */
function identityConflict(tx: Tx, user: User | undefined, identity: VerifiedIdentity): boolean {
  if (user?.moodleUserId != null && user.moodleUserId !== identity.moodleUserId) return true;
  const owner = tx.select({ id: users.id }).from(users).where(eq(users.moodleUserId, identity.moodleUserId)).get();
  return owner !== undefined && owner.id !== user?.id;
}

/** A stored user whose email is one of the identity's logins (profile email first, then the Moodle username). */
function findByLogin(tx: Tx, logins: readonly string[]): User | undefined {
  for (const login of logins) {
    const user = tx.select().from(users).where(sql`lower(${users.email}) = ${login}`).get();
    if (user) return user;
  }
  return undefined;
}

function isBootstrapCandidate(tx: Tx, logins: readonly string[]): boolean {
  const configured = process.env.ROSGRADER_BOOTSTRAP_ADMIN_EMAIL;
  if (!configured || !logins.includes(normalizeEmail(configured))) return false;
  return !tx.select({ id: users.id }).from(users).where(eq(users.role, "admin")).get();
}

function refuse(tx: Tx, email: string, reason: RefusalReason, now: Date, inviteId?: number): AdmitResult {
  audit(tx, { actorId: null, action: "auth.refused", target: `email:${email}`, meta: { reason, ...(inviteId ? { inviteId } : {}) } }, now);
  return { ok: false, reason };
}

function insertUser(tx: Tx, identity: VerifiedIdentity, email: string, role: Role, now: Date, invitedBy?: number) {
  const [user] = tx
    .insert(users)
    .values({
      role,
      active: true,
      email,
      invitedBy: invitedBy ?? null,
      createdAt: now,
      adminSince: role === "admin" ? now : null,
      ...loginFields(identity, now),
      moodleUserId: identity.moodleUserId,
      username: identity.username,
    })
    .returning()
    .all();
  return user;
}

function bootstrap(tx: Tx, existing: User | undefined, identity: VerifiedIdentity, email: string, now: Date): AdmitResult {
  if (identityConflict(tx, existing, identity)) return refuse(tx, email, "identity_mismatch", now);
  let userId: number;
  if (existing) {
    const adminSince = existing.role === "admin" && existing.adminSince ? existing.adminSince : now;
    const fields = { role: "admin" as const, active: true, adminSince, ...loginFields(identity, now), ...bindFields(existing, identity) };
    tx.update(users).set(fields).where(eq(users.id, existing.id)).run();
    userId = existing.id;
  } else {
    userId = insertUser(tx, identity, email, "admin", now).id;
  }
  audit(tx, { actorId: userId, action: "auth.bootstrap_admin", target: `user:${userId}` }, now);
  return { ok: true, userId, via: "bootstrap" };
}

function admitExisting(tx: Tx, user: User, identity: VerifiedIdentity, email: string, now: Date): AdmitResult {
  if (!user.active) return refuse(tx, email, "deactivated", now);
  if (identityConflict(tx, user, identity)) return refuse(tx, email, "identity_mismatch", now);
  tx.update(users).set({ ...loginFields(identity, now), ...bindFields(user, identity) }).where(eq(users.id, user.id)).run();
  audit(tx, { actorId: user.id, action: "auth.login", target: `user:${user.id}` }, now);
  return { ok: true, userId: user.id, via: "existing" };
}

function redeemInvite(tx: Tx, token: string, identity: VerifiedIdentity, email: string, logins: readonly string[], now: Date): AdmitResult {
  const invite = findInviteByToken(tx, token);
  if (!invite) return refuse(tx, email, "not_invited", now);
  const status = inviteStatus(invite, now);
  if (status !== "pending") {
    const reason = ({ revoked: "invite_revoked", used: "invite_used", expired: "invite_expired" } as const)[status];
    return refuse(tx, email, reason, now, invite.id);
  }
  const creator = tx.select({ role: users.role, active: users.active }).from(users).where(eq(users.id, invite.createdBy)).get();
  if (!creator || !creator.active || creator.role !== "admin") {
    return refuse(tx, email, "invite_revoked", now, invite.id);
  }
  if (invite.boundEmail && !logins.includes(normalizeEmail(invite.boundEmail))) {
    return refuse(tx, email, "email_mismatch", now, invite.id);
  }
  if (identityConflict(tx, undefined, identity)) return refuse(tx, email, "identity_mismatch", now, invite.id);
  const user = insertUser(tx, identity, email, invite.role, now, invite.createdBy);
  const claimed = tx
    .update(invites)
    .set({ usedBy: user.id, usedAt: now })
    .where(and(eq(invites.id, invite.id), isNull(invites.usedAt), isNull(invites.revokedAt)))
    .run();
  if (claimed.changes !== 1) {
    tx.rollback();
  }
  audit(tx, { actorId: user.id, action: "invite.redeem", target: `invite:${invite.id}`, meta: { role: invite.role } }, now);
  return { ok: true, userId: user.id, via: "invite" };
}

/**
 * Login gate (PLAN §3 "Admins & access"): bootstrap admin → active user → valid invite → refuse. An account matches
 * by its Moodle profile email or its Moodle username (Microsoft's login can differ from the profile email).
 * Runs in one IMMEDIATE transaction so an invite can be redeemed only once, even under concurrency.
 */
export function admitIdentity(db: Db, identity: VerifiedIdentity, inviteToken?: string | null, now: Date = new Date()): AdmitResult {
  const email = normalizeEmail(identity.email);
  const logins = identityLogins(identity);
  try {
    return db.transaction(
      (tx) => {
        const existing = findByLogin(tx, logins);
        if (isBootstrapCandidate(tx, logins)) return bootstrap(tx, existing, identity, email, now);
        if (existing) return admitExisting(tx, existing, identity, email, now);
        if (inviteToken) return redeemInvite(tx, inviteToken, identity, email, logins, now);
        return refuse(tx, email, "not_invited", now);
      },
      { behavior: "immediate" },
    );
  } catch (error) {
    if (error instanceof TransactionRollbackError) {
      return db.transaction((tx) => refuse(tx, email, "invite_used", now));
    }
    throw error;
  }
}
