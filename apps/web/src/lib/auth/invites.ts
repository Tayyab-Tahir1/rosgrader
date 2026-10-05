import { and, asc, desc, eq, exists, gt, inArray, isNotNull, isNull, lte, notExists, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { audit } from "@/lib/audit";
import { randomToken, sha256 } from "@/lib/crypto";
import type { Db } from "@/lib/db/db";
import { cancelQueuedMail, enqueueMail } from "@/lib/mail/outbox";
import { auditLog, type Invite, invites, type PendingGrader, pendingAllocations, pendingGraders, type Role, ROLES, users } from "@/lib/db/schema";
import { assertAdmin, normalizeEmail } from "./authorize";
import { type Actor, DomainError } from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_INVITE_DAYS = 7;
export const MAX_INVITE_DAYS = 30;
/** S33: the sign-in instructions new invites carry (email + password). Null on an invite = the old Uni-ID wording. */
export const INSTRUCTIONS = 2;

export type InviteStatus = "pending" | "used" | "expired" | "revoked";

export interface CreateInviteInput {
  role: Role;
  boundEmail?: string | null;
  expiresInDays?: number;
  /** S19: the workbook grader this person is; their history moves to them when they redeem the invite. */
  pendingGraderId?: number | null;
}

export interface InviteView {
  id: number;
  role: Role;
  boundEmail: string | null;
  status: InviteStatus;
  createdAt: Date;
  expiresAt: Date;
  usedAt: Date | null;
  revokedAt: Date | null;
  createdByName: string;
  usedByName: string | null;
}

export function inviteStatus(invite: Invite, now: Date = new Date()): InviteStatus {
  if (invite.revokedAt) return "revoked";
  if (invite.usedAt) return "used";
  if (invite.expiresAt.getTime() <= now.getTime()) return "expired";
  return "pending";
}

type Reader = Pick<Db, "select">;

/** A pending (unused, unrevoked, unexpired) invite already made for this workbook name, if any. */
function reservingInvite(tx: Reader, pendingGraderId: number, now: Date): Invite | undefined {
  return tx
    .select()
    .from(invites)
    .where(and(eq(invites.pendingGraderId, pendingGraderId), isNull(invites.usedAt), isNull(invites.revokedAt), gt(invites.expiresAt, now)))
    .get();
}

/** Refuse a workbook name that does not exist, was already claimed, or has an open invite. */
function assertPendingAvailable(tx: Reader, pendingGraderId: number | null | undefined, now: Date): number | null {
  if (pendingGraderId === null || pendingGraderId === undefined) return null;
  if (!Number.isInteger(pendingGraderId) || pendingGraderId <= 0) throw new DomainError("pending_not_found", "Excel grader name not found");
  const pg = tx.select().from(pendingGraders).where(eq(pendingGraders.id, pendingGraderId)).get();
  if (!pg) throw new DomainError("pending_not_found", "Excel grader name not found");
  if (pg.claimedBy !== null) throw new DomainError("pending_claimed", `${pg.excelName}'s history was already claimed.`);
  if (reservingInvite(tx, pg.id, now)) throw new DomainError("pending_reserved", `An open invite is already waiting for ${pg.excelName}. Revoke it first.`);
  return pg.id;
}

/** Workbook graders of the course an invite can be made for: unclaimed and without an open invite. Admin only. */
export function availablePendingGraders(db: Db, actor: Actor, courseId: number, now: Date = new Date()): PendingGrader[] {
  assertAdmin(db, actor);
  const open = db
    .select({ id: invites.id })
    .from(invites)
    .where(and(eq(invites.pendingGraderId, pendingGraders.id), isNull(invites.usedAt), isNull(invites.revokedAt), gt(invites.expiresAt, now)));
  // a name whose rows were all taken over by a real user (it matched them on a re-import) has nothing left to claim
  const rows = db.select({ id: pendingAllocations.id }).from(pendingAllocations).where(eq(pendingAllocations.pendingGraderId, pendingGraders.id));
  return db
    .select()
    .from(pendingGraders)
    .where(and(eq(pendingGraders.courseId, courseId), isNull(pendingGraders.claimedBy), notExists(open), exists(rows)))
    .orderBy(asc(pendingGraders.excelName))
    .all();
}

/** userId → the workbook names they claimed (Admin → Users). */
export function claimedExcelNames(db: Reader): Map<number, string[]> {
  const out = new Map<number, string[]>();
  const rows = db.select().from(pendingGraders).where(isNotNull(pendingGraders.claimedBy)).orderBy(asc(pendingGraders.excelName)).all();
  for (const r of rows) out.set(r.claimedBy!, [...(out.get(r.claimedBy!) ?? []), r.excelName]);
  return out;
}

export function baseUrl(): string {
  return (process.env.ROSGRADER_BASE_URL || "http://localhost:3000").replace(/\/+$/, "");
}

function validate(input: CreateInviteInput): { days: number; boundEmail: string | null } {
  if (!ROLES.includes(input.role)) {
    throw new DomainError("invalid_role", `Unknown role: ${String(input.role)}`);
  }
  const days = input.expiresInDays ?? DEFAULT_INVITE_DAYS;
  if (!Number.isInteger(days) || days < 1 || days > MAX_INVITE_DAYS) {
    throw new DomainError("invalid_expiry", `Expiry must be 1–${MAX_INVITE_DAYS} days`);
  }
  const bound = input.boundEmail ? normalizeEmail(input.boundEmail) : "";
  if (bound && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(bound)) {
    throw new DomainError("invalid_email", "Bound email is not a valid address");
  }
  return { days, boundEmail: bound || null };
}

/** Create a single-use invite. The plain link is returned only here; the DB keeps its hash. */
export function createInvite(db: Db, actor: Actor, input: CreateInviteInput, now: Date = new Date()) {
  assertAdmin(db, actor);
  // S33: every invite names the person's sign-in email
  if (!input.boundEmail?.trim()) throw new DomainError("email_required", "Enter the person's email address.");
  const { days, boundEmail } = validate(input);
  const token = randomToken(32);
  const invite = db.transaction(
    (tx) => {
      assertNoAccountFor(tx, boundEmail!);
      const pendingGraderId = assertPendingAvailable(tx, input.pendingGraderId, now);
      const [row] = tx
        .insert(invites)
        .values({
          tokenHash: sha256(token),
          role: input.role,
          boundEmail,
          createdBy: actor.id,
          createdAt: now,
          expiresAt: new Date(now.getTime() + days * DAY_MS),
          pendingGraderId,
          instructions: INSTRUCTIONS,
        })
        .returning()
        .all();
      audit(tx, { actorId: actor.id, action: "invite.create", target: `invite:${row.id}`, meta: { role: row.role, boundEmail, days, pendingGraderId } }, now);
      return row;
    },
    { behavior: "immediate" },
  );
  return { invite, link: `${baseUrl()}/invite/${token}` };
}

export interface EmailedInviteInput {
  role: Role;
  /** Required: the invite is bound to this address and the link is mailed to it. */
  email: string;
  expiresInDays?: number;
  /** Shown in the mail ("ROSGrader (IAS0220 · 2026 Autumn)"); null = no course context. */
  courseName?: string | null;
  pendingGraderId?: number | null;
}

/** Queue the invitation mail inside the caller's transaction; the plain link only ever lives in the encrypted payload. */
function queueInviteMail(tx: Pick<Db, "insert" | "select">, actor: Actor, invite: Invite, link: string, courseName: string | null, now: Date): number {
  const inviter = tx.select({ name: users.fullName }).from(users).where(eq(users.id, actor.id)).get();
  const id = enqueueMail(
    tx,
    invite.boundEmail!,
    "invite",
    { link, courseName, inviterName: inviter?.name ?? "An admin", role: invite.role, expiresAt: invite.expiresAt.toISOString(), email: invite.boundEmail! },
    { createdBy: actor.id },
    now,
  );
  return id!;
}

/** Accounts are unique across email and username (S33): refuse when any user holds this value as either. */
function assertNoAccountFor(tx: Pick<Db, "select">, email: string): void {
  const value = normalizeEmail(email);
  const existing = tx.select({ id: users.id }).from(users).where(or(sql`lower(${users.email}) = ${value}`, sql`lower(${users.username}) = ${value}`)).get();
  if (existing) throw new DomainError("already_a_user", "That person already has an account.");
}

/**
 * Create a single-use invite bound to `email` and queue the mail with the one-time link (both in one transaction).
 * The link is also returned so the admin can still copy it as a fallback.
 */
export function createEmailedInvite(db: Db, actor: Actor, input: EmailedInviteInput, now: Date = new Date()) {
  assertAdmin(db, actor);
  if (!input.email?.trim()) throw new DomainError("email_required", "Enter the invitee's email to send the invitation.");
  const { days, boundEmail } = validate({ role: input.role, boundEmail: input.email, expiresInDays: input.expiresInDays });
  const token = randomToken(32);
  const link = `${baseUrl()}/invite/${token}`;
  const invite = db.transaction(
    (tx) => {
      assertNoAccountFor(tx, boundEmail!);
      const pendingGraderId = assertPendingAvailable(tx, input.pendingGraderId, now);
      const [row] = tx
        .insert(invites)
        .values({ tokenHash: sha256(token), role: input.role, boundEmail, createdBy: actor.id, createdAt: now, expiresAt: new Date(now.getTime() + days * DAY_MS), pendingGraderId, instructions: INSTRUCTIONS })
        .returning()
        .all();
      const mailId = queueInviteMail(tx, actor, row, link, input.courseName ?? null, now);
      audit(tx, { actorId: actor.id, action: "invite.create", target: `invite:${row.id}`, meta: { role: row.role, boundEmail, days, emailed: true, mail: mailId, pendingGraderId } }, now);
      return row;
    },
    { behavior: "immediate" },
  );
  return { invite, link };
}

/**
 * Resend an unused email-bound invite: the old link is revoked and a new token is issued and mailed.
 * Used invites cannot be resent; revoked invites stay revoked.
 */
export function resendInvite(db: Db, actor: Actor, inviteId: number, courseName: string | null = null, now: Date = new Date()) {
  assertAdmin(db, actor);
  const token = randomToken(32);
  const link = `${baseUrl()}/invite/${token}`;
  const invite = db.transaction(
    (tx) => {
      const old = tx.select().from(invites).where(eq(invites.id, inviteId)).get();
      if (!old) throw new DomainError("not_found", "Invite not found");
      if (old.usedAt) throw new DomainError("invite_used", "Invite was already used");
      if (old.revokedAt) throw new DomainError("invite_revoked", "That invite was revoked. Create a new one instead.");
      if (!old.boundEmail) throw new DomainError("email_required", "This invite isn't tied to an email address, so it can't be resent. Create a new emailed invite.");
      if (inviteStatus(old, now) === "pending") tx.update(invites).set({ revokedAt: now }).where(eq(invites.id, old.id)).run();
      assertNoAccountFor(tx, old.boundEmail);
      // the old invite is revoked above, so the name it was made for is free again for the new one
      const pendingGraderId = assertPendingAvailable(tx, old.pendingGraderId, now);
      const [row] = tx
        .insert(invites)
        .values({ tokenHash: sha256(token), role: old.role, boundEmail: old.boundEmail, createdBy: actor.id, createdAt: now, expiresAt: new Date(now.getTime() + DEFAULT_INVITE_DAYS * DAY_MS), pendingGraderId, instructions: INSTRUCTIONS })
        .returning()
        .all();
      const mailId = queueInviteMail(tx, actor, row, link, courseName, now);
      audit(tx, { actorId: actor.id, action: "invite.resend", target: `invite:${row.id}`, meta: { replaces: old.id, role: row.role, boundEmail: row.boundEmail, mail: mailId } }, now);
      return row;
    },
    { behavior: "immediate" },
  );
  return { invite, link };
}

export function listInvites(db: Db, actor: Actor, now: Date = new Date()): InviteView[] {
  assertAdmin(db, actor);
  const creator = alias(users, "creator");
  const redeemer = alias(users, "redeemer");
  return db
    .select({ invite: invites, createdByName: creator.fullName, usedByName: redeemer.fullName })
    .from(invites)
    .innerJoin(creator, eq(creator.id, invites.createdBy))
    .leftJoin(redeemer, eq(redeemer.id, invites.usedBy))
    .orderBy(desc(invites.createdAt), desc(invites.id))
    .all()
    .map(({ invite, createdByName, usedByName }) => ({
      id: invite.id,
      role: invite.role,
      boundEmail: invite.boundEmail,
      status: inviteStatus(invite, now),
      createdAt: invite.createdAt,
      expiresAt: invite.expiresAt,
      usedAt: invite.usedAt,
      revokedAt: invite.revokedAt,
      createdByName,
      usedByName,
    }));
}

export function revokeInvite(db: Db, actor: Actor, inviteId: number, now: Date = new Date()): void {
  db.transaction(
    (tx) => {
      assertAdmin(tx, actor);
      const invite = tx.select().from(invites).where(eq(invites.id, inviteId)).get();
      if (!invite) throw new DomainError("not_found", "Invite not found");
      if (invite.usedAt) throw new DomainError("invite_used", "Invite was already used");
      if (invite.revokedAt) return;
      tx.update(invites).set({ revokedAt: now }).where(eq(invites.id, inviteId)).run();
      audit(tx, { actorId: actor.id, action: "invite.revoke", target: `invite:${inviteId}` }, now);
    },
    { behavior: "immediate" },
  );
}

export function findInviteByToken(db: Pick<Db, "select">, token: string): Invite | undefined {
  if (!token) return undefined;
  return db.select().from(invites).where(eq(invites.tokenHash, sha256(token))).get();
}

/** Public preview for the /invite/[token] page: role, inviter and status only. */
export function previewInvite(db: Db, token: string, now: Date = new Date()) {
  const invite = findInviteByToken(db, token);
  if (!invite) return null;
  const inviter = db.select().from(users).where(eq(users.id, invite.createdBy)).get();
  const creatorValid = inviter?.active === true && inviter.role === "admin";
  const status = inviteStatus(invite, now);
  return {
    role: invite.role,
    invitedByName: inviter?.fullName ?? "an admin",
    status: status === "pending" && !creatorValid ? ("revoked" as const) : status,
    boundEmail: invite.boundEmail,
    expiresAt: invite.expiresAt,
    /** S33: the linked workbook grader's Excel name, to prefill the accept form. */
    suggestedName: invite.pendingGraderId === null ? null : (db.select({ name: pendingGraders.excelName }).from(pendingGraders).where(eq(pendingGraders.id, invite.pendingGraderId)).get()?.name ?? null),
  };
}

/** Revoked or expired at `now` (never pending, never used). */
const finished = (now: Date) => and(isNull(invites.usedAt), or(isNotNull(invites.revokedAt), lte(invites.expiresAt, now)));

/** Cancel the still-queued mails of these invites (their ids are in the create/resend audit entries). */
function cancelInviteMail(tx: Pick<Db, "select" | "delete">, inviteIds: readonly number[]): void {
  if (inviteIds.length === 0) return;
  const entries = tx
    .select({ meta: auditLog.meta })
    .from(auditLog)
    .where(and(inArray(auditLog.action, ["invite.create", "invite.resend"]), inArray(auditLog.target, inviteIds.map((id) => `invite:${id}`))))
    .all();
  for (const { meta } of entries) if (typeof meta?.mail === "number") cancelQueuedMail(tx, meta.mail);
}

/** S33: delete a revoked or expired invite (the audit log keeps its history). Pending → `invite_active`, used → `invite_used`. */
export function deleteInvite(db: Db, actor: Actor, inviteId: number, now: Date = new Date()): void {
  db.transaction(
    (tx) => {
      assertAdmin(tx, actor);
      const invite = tx.select().from(invites).where(eq(invites.id, inviteId)).get();
      if (!invite) throw new DomainError("not_found", "Invite not found");
      const status = inviteStatus(invite, now);
      if (status === "used") throw new DomainError("invite_used", "A used invite stays in the list as a record.");
      if (status === "pending") throw new DomainError("invite_active", "Revoke the invite before deleting it.");
      cancelInviteMail(tx, [invite.id]);
      tx.delete(invites).where(and(eq(invites.id, invite.id), finished(now))).run();
      audit(tx, { actorId: actor.id, action: "invite.delete", target: `invite:${invite.id}`, meta: { status, role: invite.role, boundEmail: invite.boundEmail } }, now);
    },
    { behavior: "immediate" },
  );
}

/** S33: delete every revoked or expired invite; returns how many. */
export function clearFinishedInvites(db: Db, actor: Actor, now: Date = new Date()): number {
  return db.transaction(
    (tx) => {
      assertAdmin(tx, actor);
      const ids = tx.select({ id: invites.id }).from(invites).where(finished(now)).all().map((r) => r.id);
      if (ids.length === 0) return 0;
      cancelInviteMail(tx, ids);
      const removed = tx.delete(invites).where(and(inArray(invites.id, ids), finished(now))).run().changes;
      audit(tx, { actorId: actor.id, action: "invite.clear", target: "invites", meta: { count: removed } }, now);
      return removed;
    },
    { behavior: "immediate" },
  );
}

const pendingNow = (now: Date) => and(isNull(invites.usedAt), isNull(invites.revokedAt), gt(invites.expiresAt, now));

/**
 * S33: resend every pending email-bound invite that went out with the old Uni-ID wording (each gets a new link; the
 * old one dies). Invites with today's instructions are left alone (an admin may have just pasted that link). Unbound
 * pending invites are only counted: they can't be mailed and must be revoked and made again. An invite whose email now
 * belongs to an account is skipped.
 */
export function resendPendingInvites(db: Db, actor: Actor, courseName: string | null, now: Date = new Date()): { sent: number; unbound: number } {
  assertAdmin(db, actor);
  const pending = db.select({ id: invites.id, boundEmail: invites.boundEmail, instructions: invites.instructions }).from(invites).where(pendingNow(now)).orderBy(asc(invites.id)).all();
  let sent = 0;
  for (const invite of pending.filter((i) => i.boundEmail && i.instructions === null)) {
    try {
      resendInvite(db, actor, invite.id, courseName, now);
      sent += 1;
    } catch (error) {
      if (!(error instanceof DomainError)) throw error;
    }
  }
  const unbound = pending.length - pending.filter((i) => i.boundEmail).length;
  audit(db, { actorId: actor.id, action: "invite.resend_bulk", target: "invites", meta: { sent, unbound } }, now);
  return { sent, unbound };
}

/**
 * S33, Admin → Users "Move to passwords" card: `old` = pending bound invites sent with the old Uni-ID wording (what
 * "Resend them" re-mails), `unbound` = pending invites without an email.
 */
export function pendingInviteSummary(db: Reader, now: Date = new Date()): { old: number; unbound: number } {
  const rows = db.select({ boundEmail: invites.boundEmail, instructions: invites.instructions }).from(invites).where(pendingNow(now)).all();
  return { old: rows.filter((r) => r.boundEmail && r.instructions === null).length, unbound: rows.filter((r) => !r.boundEmail).length };
}
