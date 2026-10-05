import { and, eq, isNull, sql, TransactionRollbackError } from "drizzle-orm";
import { audit } from "@/lib/audit";
import type { Db } from "@/lib/db/db";
import { allocations, courses, type Invite, invites, pendingAllocations, pendingGraders, type Role, sheetGradings, tasks, type User, users } from "@/lib/db/schema";
import { moveLinksToUser } from "@/lib/history/responses/links";
import { noteAccountEmail } from "@/lib/history/responses/suggestions";
import { notify } from "@/lib/notify/notify";
import { normalizeEmail } from "./authorize";
import { findInviteByToken, inviteStatus } from "./invites";
import { moodleBindAllowed } from "./microsoft/moodle-binding";
import { identityLogins } from "./uniid/moodle-identity";
import type { AdmitResult, RefusalReason, VerifiedIdentity } from "./types";

export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * Refreshed on every login. The name is not: people choose their own (S33, Profile), so Moodle's is used only when
 * the account is created. Moodle tokens are not kept here: admins' go to `moodle_connections` (lib/moodle/access).
 */
function loginFields(now: Date) {
  return { lastLoginAt: now };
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

/**
 * A stored user whose email is one of the identity's logins (profile email first, then the Moodle username), else
 * whose stored username is the Moodle username (a user who joined through Microsoft keeps the UPN there).
 */
function findByLogin(tx: Tx, logins: readonly string[], moodleUsername: string): User | undefined {
  for (const login of logins) {
    const user = tx.select().from(users).where(sql`lower(${users.email}) = ${login}`).get();
    if (user) return user;
  }
  const name = moodleUsername.trim().toLowerCase();
  return name ? tx.select().from(users).where(sql`lower(${users.username}) = ${name}`).get() : undefined;
}

/** The operator typed this address as the bootstrap admin's (`ROSGRADER_BOOTSTRAP_ADMIN_EMAIL`): vouched, like a bound invite's. */
export function isBootstrapEmail(email: string): boolean {
  const configured = process.env.ROSGRADER_BOOTSTRAP_ADMIN_EMAIL;
  return Boolean(configured) && normalizeEmail(configured!) === normalizeEmail(email);
}

/** The configured bootstrap admin email is one of `logins` and no admin exists yet. */
export function isBootstrapCandidate(tx: Pick<Db, "select">, logins: readonly string[]): boolean {
  const configured = process.env.ROSGRADER_BOOTSTRAP_ADMIN_EMAIL;
  if (!configured || !logins.includes(normalizeEmail(configured))) return false;
  return !tx.select({ id: users.id }).from(users).where(eq(users.role, "admin")).get();
}

function refuse(tx: Tx, email: string, reason: RefusalReason, now: Date, inviteId?: number): AdmitResult {
  audit(tx, { actorId: null, action: "auth.refused", target: `email:${email}`, meta: { reason, ...(inviteId ? { inviteId } : {}) } }, now);
  return { ok: false, reason };
}

/**
 * A Microsoft-created user without a Moodle account signing in with Moodle: the Moodle username must be their UPN
 * (lib/auth/microsoft/moodle-binding), never just a matching profile email.
 */
function moodleNotTheirs(tx: Tx, user: User, identity: VerifiedIdentity, email: string, now: Date): AdmitResult {
  audit(tx, { actorId: null, action: "auth.refused", target: `email:${email}`, meta: { reason: "identity_mismatch", detail: "moodle_username", userId: user.id, moodleUserId: identity.moodleUserId } }, now);
  return { ok: false, reason: "identity_mismatch", useMicrosoft: true };
}

/** `emailVouched`: only when an admin typed this email on the invite; a Moodle profile email is editable by its owner. */
function insertUser(tx: Tx, identity: VerifiedIdentity, email: string, role: Role, now: Date, invitedBy?: number, emailVouched = false) {
  const [user] = tx
    .insert(users)
    .values({
      role,
      active: true,
      email,
      emailVouched,
      invitedBy: invitedBy ?? null,
      createdAt: now,
      adminSince: role === "admin" ? now : null,
      fullName: identity.fullName,
      ...loginFields(now),
      moodleUserId: identity.moodleUserId,
      username: identity.username,
    })
    .returning()
    .all();
  return user;
}

function bootstrap(tx: Tx, existing: User | undefined, identity: VerifiedIdentity, email: string, now: Date): AdmitResult {
  if (identityConflict(tx, existing, identity)) return refuse(tx, email, "identity_mismatch", now);
  if (existing && !moodleBindAllowed(existing, identity.username)) return moodleNotTheirs(tx, existing, identity, email, now);
  let userId: number;
  if (existing) {
    const adminSince = existing.role === "admin" && existing.adminSince ? existing.adminSince : now;
    const fields = { role: "admin" as const, active: true, adminSince, ...loginFields(now), ...bindFields(existing, identity) };
    tx.update(users).set(fields).where(eq(users.id, existing.id)).run();
    userId = existing.id;
  } else {
    userId = insertUser(tx, identity, email, "admin", now, undefined, isBootstrapEmail(email)).id;
  }
  audit(tx, { actorId: userId, action: "auth.bootstrap_admin", target: `user:${userId}` }, now);
  return { ok: true, userId, via: "bootstrap" };
}

function admitExisting(tx: Tx, user: User, identity: VerifiedIdentity, email: string, now: Date): AdmitResult {
  if (!user.active) return refuse(tx, email, "deactivated", now);
  if (identityConflict(tx, user, identity)) return refuse(tx, email, "identity_mismatch", now);
  if (!moodleBindAllowed(user, identity.username)) return moodleNotTheirs(tx, user, identity, email, now);
  tx.update(users).set({ ...loginFields(now), ...bindFields(user, identity) }).where(eq(users.id, user.id)).run();
  audit(tx, { actorId: user.id, action: "auth.login", target: `user:${user.id}` }, now);
  return { ok: true, userId: user.id, via: "existing" };
}

export type InviteCheck = { ok: true; invite: Invite } | { ok: false; reason: RefusalReason; inviteId?: number };

/** Is this invite token redeemable by an account with these logins (pending, creator still an active admin, bound email)? */
export function checkInvite(tx: Pick<Db, "select">, token: string, logins: readonly string[], now: Date): InviteCheck {
  const invite = findInviteByToken(tx, token);
  if (!invite) return { ok: false, reason: "not_invited" };
  const status = inviteStatus(invite, now);
  if (status !== "pending") {
    const reason = ({ revoked: "invite_revoked", used: "invite_used", expired: "invite_expired" } as const)[status];
    return { ok: false, reason, inviteId: invite.id };
  }
  const creator = tx.select({ role: users.role, active: users.active }).from(users).where(eq(users.id, invite.createdBy)).get();
  if (!creator || !creator.active || creator.role !== "admin") return { ok: false, reason: "invite_revoked", inviteId: invite.id };
  if (invite.boundEmail && !logins.includes(normalizeEmail(invite.boundEmail))) return { ok: false, reason: "email_mismatch", inviteId: invite.id };
  return { ok: true, invite };
}

/** Mark the invite used by `userId`; rolls the transaction back when someone else redeemed it first. */
export function claimInvite(tx: Tx, invite: Invite, userId: number, now: Date): void {
  const claimed = tx
    .update(invites)
    .set({ usedBy: userId, usedAt: now })
    .where(and(eq(invites.id, invite.id), isNull(invites.usedAt), isNull(invites.revokedAt)))
    .run();
  if (claimed.changes !== 1) {
    tx.rollback();
  }
  audit(tx, { actorId: userId, action: "invite.redeem", target: `invite:${invite.id}`, meta: { role: invite.role } }, now);
  if (invite.pendingGraderId !== null) claimPendingHistory(tx, invite, userId, now);
  // S26b: imported rows kept under exactly this account's email: theirs when the email is vouched for, else the admin
  // gets a link suggestion (a Moodle profile email can be set to someone else's sheet alias)
  const account = tx.select({ email: users.email, vouched: users.emailVouched }).from(users).where(eq(users.id, userId)).get();
  if (account?.email) noteAccountEmail(tx, userId, account.email, account.vouched, now);
  // S20: admins see the new user in their notifications (in-app only; emit only).
  notify(tx, { kind: "invite_accepted", userId, inviteId: invite.id }, now);
}

/**
 * S19: the invite was made for a workbook grader without an account. Inside the redeeming transaction, their rows
 * become the new user's allocations wherever nobody holds that student for that task yet; rows that clash with a
 * live allocation stay as history (`history.clash`). The name is then claimed (`history.claimed`, with counts).
 */
function claimPendingHistory(tx: Tx, invite: Invite, userId: number, now: Date): void {
  const pg = tx.select().from(pendingGraders).where(eq(pendingGraders.id, invite.pendingGraderId!)).get();
  if (!pg || pg.claimedBy !== null) {
    audit(tx, { actorId: userId, action: "history.claim_skipped", target: `invite:${invite.id}`, meta: { pendingGraderId: invite.pendingGraderId, claimedBy: pg?.claimedBy ?? null } }, now);
    return;
  }
  // only live work moves: rows of removed tasks or archived courses stay as history
  const rows = tx
    .select({ id: pendingAllocations.id, taskId: pendingAllocations.taskId, studentId: pendingAllocations.studentId })
    .from(pendingAllocations)
    .innerJoin(tasks, eq(tasks.id, pendingAllocations.taskId))
    .innerJoin(courses, eq(courses.id, tasks.courseId))
    .where(and(eq(pendingAllocations.pendingGraderId, pg.id), isNull(tasks.removedAt), eq(courses.status, "active")))
    .all();
  let moved = 0;
  let clashes = 0;
  for (const row of rows) {
    const live = tx
      .select({ graderId: allocations.graderId })
      .from(allocations)
      .where(and(eq(allocations.taskId, row.taskId), eq(allocations.studentId, row.studentId)))
      .get();
    if (live) {
      clashes += 1;
      audit(tx, { actorId: userId, action: "history.clash", target: `task:${row.taskId}/student:${row.studentId}`, meta: { pendingGraderId: pg.id, excelName: pg.excelName, heldBy: live.graderId } }, now);
      continue;
    }
    tx.insert(allocations).values({ taskId: row.taskId, studentId: row.studentId, graderId: userId, assignedBy: invite.createdBy, assignedAt: now }).run();
    tx.delete(pendingAllocations).where(eq(pendingAllocations.id, row.id)).run();
    moved += 1;
  }
  // S26: their imported responses-sheet gradings become the user's (history only, every task)
  const sheetRows = tx.update(sheetGradings).set({ graderUserId: userId, pendingGraderId: null, updatedAt: now }).where(eq(sheetGradings.pendingGraderId, pg.id)).run().changes;
  // S26b: and the sheet emails an admin linked to the name
  const links = moveLinksToUser(tx, pg.id, userId);
  tx.update(pendingGraders).set({ claimedBy: userId, claimedAt: now }).where(eq(pendingGraders.id, pg.id)).run();
  audit(tx, { actorId: userId, action: "history.claimed", target: `user:${userId}`, meta: { pendingGraderId: pg.id, excelName: pg.excelName, moved, clashes, sheetGradings: sheetRows, links, inviteId: invite.id } }, now);
}

function redeemInvite(tx: Tx, token: string, identity: VerifiedIdentity, email: string, logins: readonly string[], now: Date): AdmitResult {
  const checked = checkInvite(tx, token, logins, now);
  if (!checked.ok) return refuse(tx, email, checked.reason, now, checked.inviteId);
  const { invite } = checked;
  if (identityConflict(tx, undefined, identity)) return refuse(tx, email, "identity_mismatch", now, invite.id);
  const vouched = invite.boundEmail !== null && normalizeEmail(invite.boundEmail) === email;
  const user = insertUser(tx, identity, email, invite.role, now, invite.createdBy, vouched);
  claimInvite(tx, invite, user.id, now);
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
        const existing = findByLogin(tx, logins, identity.username);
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
