import { and, desc, eq, or, sql, TransactionRollbackError } from "drizzle-orm";
import { audit } from "@/lib/audit";
import type { Db } from "@/lib/db/db";
import { auditLog, type Role, type User, users } from "@/lib/db/schema";
import { normalizeEmail } from "../authorize";
import { checkInvite, claimInvite, isBootstrapCandidate, isBootstrapEmail, type Tx } from "../gate";
import type { AdmitResult, RefusalReason } from "../types";
import type { MicrosoftIdentity } from "./oidc";

/** The addresses this Microsoft account may have been invited or bootstrapped under: UPN first, then the email claim. */
export function microsoftLogins(identity: Pick<MicrosoftIdentity, "upn" | "email">): string[] {
  return [...new Set([identity.upn, identity.email].filter((v): v is string => Boolean(v)).map(normalizeEmail))];
}

interface Context {
  identity: MicrosoftIdentity;
  logins: string[];
  /** Audit target: the account's email, else its UPN. */
  email: string;
  loginHint?: string;
  now: Date;
}

function note(ctx: Context): Record<string, unknown> {
  return ctx.loginHint && !ctx.logins.includes(normalizeEmail(ctx.loginHint)) ? { handoffEmailDiffers: true } : {};
}

function refuse(tx: Pick<Db, "insert">, ctx: Context, reason: RefusalReason, inviteId?: number): AdmitResult {
  audit(tx, { actorId: null, action: "login.microsoft", target: `email:${ctx.email}`, meta: { result: "refused", reason, ...(inviteId ? { inviteId } : {}), ...note(ctx) } }, ctx.now);
  return { ok: false, reason };
}

/**
 * The email a new user would get already belongs to someone else (the UPN did not link them, so it is not the same
 * account): refuse instead of failing on the unique index. Audited as `email_taken`; nothing is claimed.
 */
function takenBy(tx: Tx, ctx: Context): User | undefined {
  // The UPN half is already covered: findUser looked for username = UPN and found no one.
  return tx.select().from(users).where(sql`lower(${users.email}) = ${ctx.email}`).get();
}

function refuseTaken(tx: Pick<Db, "insert">, ctx: Context, inviteId?: number): AdmitResult {
  audit(tx, { actorId: null, action: "login.microsoft", target: `email:${ctx.email}`, meta: { result: "refused", reason: "email_taken", ...(inviteId ? { inviteId } : {}), ...note(ctx) } }, ctx.now);
  return { ok: false, reason: "identity_mismatch" };
}

/**
 * S26b: no account matched, but an unvouched (Moodle-origin) one has the UPN as its email — not linked, since that
 * email was chosen by its owner. Tell the admin how to let them in: set that user's UPN (Admin → Users). Audited.
 */
function noteUpnNeeded(tx: Tx, ctx: Context, refused: AdmitResult): AdmitResult {
  const upn = normalizeEmail(ctx.identity.upn);
  const owner = tx
    .select({ id: users.id, fullName: users.fullName })
    .from(users)
    .where(and(sql`lower(${users.email}) = ${upn}`, eq(users.emailVouched, false)))
    .get();
  if (owner) {
    // the owner chose that email: it may be someone else's UPN, so the admin compares names before setting it
    const hint = `Check that this user really is ${upn} (compare the names) before setting their TalTech username (UPN) in Admin → Users — the email was set by the account's owner.`;
    audit(tx, { actorId: null, action: "auth.ms_upn_needed", target: `user:${owner.id}`, meta: { upn, name: owner.fullName, microsoftName: ctx.identity.name, hint } }, ctx.now);
  }
  return refused;
}

function admitted(tx: Tx, ctx: Context, userId: number, via: "bootstrap" | "existing" | "invite"): AdmitResult {
  audit(tx, { actorId: userId, action: "login.microsoft", target: `user:${userId}`, meta: { result: "success", via, ...note(ctx) } }, ctx.now);
  return { ok: true, userId, via };
}

/**
 * The user whose bound object id this is, else one whose stored email or username is the UPN. Never the `email` claim:
 * it is not verified for linking (it only counts where an admin chose the address — invites and the bootstrap admin).
 * The username first; the stored email links only when vouched, or for an admin whose email is the operator's
 * bootstrap address: a Moodle profile email is chosen by its owner, who could set it to someone else's UPN and have that
 * person's Microsoft sign-in land in their account (S26b).
 */
function findUser(tx: Tx, ctx: Context): User | undefined {
  const bound = tx.select().from(users).where(eq(users.msOid, ctx.identity.oid)).get();
  if (bound) return bound;
  const upn = normalizeEmail(ctx.identity.upn);
  const byUsername = tx.select().from(users).where(sql`lower(${users.username}) = ${upn}`).get();
  if (byUsername) return byUsername;
  const trusted = isBootstrapEmail(upn) ? or(eq(users.emailVouched, true), eq(users.role, "admin")) : eq(users.emailVouched, true);
  return tx.select().from(users).where(and(sql`lower(${users.email}) = ${upn}`, trusted)).get();
}

/** Was the username this sign-in linked by set by an admin (Admin → Users), not by the user's own sign-ins? */
function adminSetUpn(tx: Tx, user: User): boolean {
  const last = tx
    .select({ meta: auditLog.meta })
    .from(auditLog)
    .where(and(eq(auditLog.action, "user.username_set"), eq(auditLog.target, `user:${user.id}`)))
    .orderBy(desc(auditLog.id))
    .get();
  return (last?.meta as { to?: string } | null)?.to === user.username.toLowerCase();
}

/**
 * Stamp the sign-in and bind the object id on the first Microsoft sign-in (audited); it is never overwritten. A user
 * without a Moodle account also keeps the UPN as username: a later Moodle binding must match it (moodle-binding.ts).
 * The name is not refreshed: people choose their own (S33, Profile); Microsoft's is used only for a new account.
 */
function touch(tx: Tx, ctx: Context, user: User, extra: Partial<typeof users.$inferInsert> = {}): void {
  const bind = user.msOid === null ? { msOid: ctx.identity.oid, ...(user.moodleUserId === null ? { username: ctx.identity.upn } : {}) } : {};
  tx.update(users).set({ lastLoginAt: ctx.now, ...bind, ...extra }).where(eq(users.id, user.id)).run();
  if (user.msOid === null) {
    const meta = { via: "microsoft", ...(adminSetUpn(tx, user) ? { viaAdminSetUpn: true } : {}) };
    audit(tx, { actorId: user.id, action: "auth.ms_bound", target: `user:${user.id}`, meta }, ctx.now);
  }
}

function insertUser(tx: Tx, ctx: Context, role: Role, invitedBy?: number): User {
  return tx
    .insert(users)
    .values({
      role,
      active: true,
      email: ctx.email,
      // the tenant-pinned directory's email, not one the user can edit (S26b)
      emailVouched: true,
      username: ctx.identity.upn,
      fullName: ctx.identity.name,
      msOid: ctx.identity.oid,
      invitedBy: invitedBy ?? null,
      createdAt: ctx.now,
      lastLoginAt: ctx.now,
      adminSince: role === "admin" ? ctx.now : null,
    })
    .returning()
    .get();
}

function decide(tx: Tx, ctx: Context, inviteToken: string | null): AdmitResult {
  const existing = findUser(tx, ctx);
  if (existing?.msOid && existing.msOid !== ctx.identity.oid) return refuse(tx, ctx, "identity_mismatch");
  if (isBootstrapCandidate(tx, ctx.logins)) {
    if (!existing) {
      if (takenBy(tx, ctx)) return refuseTaken(tx, ctx);
      return admitted(tx, ctx, insertUser(tx, ctx, "admin").id, "bootstrap");
    }
    const adminSince = existing.role === "admin" && existing.adminSince ? existing.adminSince : ctx.now;
    touch(tx, ctx, existing, { role: "admin", active: true, adminSince });
    audit(tx, { actorId: existing.id, action: "auth.bootstrap_admin", target: `user:${existing.id}` }, ctx.now);
    return admitted(tx, ctx, existing.id, "bootstrap");
  }
  if (existing) {
    if (!existing.active) return refuse(tx, ctx, "deactivated");
    touch(tx, ctx, existing);
    return admitted(tx, ctx, existing.id, "existing");
  }
  // refusals below: no account matched, so an unvouched owner of the UPN gets an admin-visible note (S26b)
  if (!inviteToken) return noteUpnNeeded(tx, ctx, refuse(tx, ctx, "not_invited"));
  const checked = checkInvite(tx, inviteToken, ctx.logins, ctx.now);
  if (!checked.ok) return noteUpnNeeded(tx, ctx, refuse(tx, ctx, checked.reason, checked.inviteId));
  if (takenBy(tx, ctx)) return noteUpnNeeded(tx, ctx, refuseTaken(tx, ctx, checked.invite.id));
  const user = insertUser(tx, ctx, checked.invite.role, checked.invite.createdBy);
  claimInvite(tx, checked.invite, user.id, ctx.now);
  return admitted(tx, ctx, user.id, "invite");
}

/**
 * Login gate for a verified Microsoft identity (PLAN §3 "Admins & access", "Sign in with Microsoft"): the user bound to
 * this object id → a user whose email or username is the UPN (then the object id is bound) → the bootstrap admin
 * (UPN or email) while no admin exists → a valid invite (UPN or email) → refused. One IMMEDIATE transaction, like the Uni-ID gate.
 */
export function admitMicrosoftIdentity(
  db: Db,
  identity: MicrosoftIdentity,
  inviteToken: string | null,
  opts: { loginHint?: string } = {},
  now: Date = new Date(),
): AdmitResult {
  const logins = microsoftLogins(identity);
  const ctx: Context = { identity, logins, email: normalizeEmail(identity.email ?? identity.upn), loginHint: opts.loginHint, now };
  try {
    return db.transaction((tx) => decide(tx, ctx, inviteToken), { behavior: "immediate" });
  } catch (error) {
    if (error instanceof TransactionRollbackError) return db.transaction((tx) => refuse(tx, ctx, "invite_used"));
    throw error;
  }
}
