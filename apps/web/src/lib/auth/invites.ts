import { desc, eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { audit } from "@/lib/audit";
import { randomToken, sha256 } from "@/lib/crypto";
import type { Db } from "@/lib/db/db";
import { enqueueMail } from "@/lib/mail/outbox";
import { type Invite, invites, type Role, ROLES, users } from "@/lib/db/schema";
import { assertAdmin, normalizeEmail } from "./authorize";
import { type Actor, DomainError } from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_INVITE_DAYS = 7;
export const MAX_INVITE_DAYS = 30;

export type InviteStatus = "pending" | "used" | "expired" | "revoked";

export interface CreateInviteInput {
  role: Role;
  boundEmail?: string | null;
  expiresInDays?: number;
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
  const { days, boundEmail } = validate(input);
  const token = randomToken(32);
  const invite = db.transaction((tx) => {
    const [row] = tx
      .insert(invites)
      .values({
        tokenHash: sha256(token),
        role: input.role,
        boundEmail,
        createdBy: actor.id,
        createdAt: now,
        expiresAt: new Date(now.getTime() + days * DAY_MS),
      })
      .returning()
      .all();
    audit(tx, { actorId: actor.id, action: "invite.create", target: `invite:${row.id}`, meta: { role: row.role, boundEmail, days } }, now);
    return row;
  });
  return { invite, link: `${baseUrl()}/invite/${token}` };
}

export interface EmailedInviteInput {
  role: Role;
  /** Required: the invite is bound to this address and the link is mailed to it. */
  email: string;
  expiresInDays?: number;
  /** Shown in the mail ("ROSGrader (IAS0220 · 2026 Autumn)"); null = no course context. */
  courseName?: string | null;
}

/** Queue the invitation mail inside the caller's transaction; the plain link only ever lives in the encrypted payload. */
function queueInviteMail(tx: Pick<Db, "insert" | "select">, actor: Actor, invite: Invite, link: string, courseName: string | null, now: Date): number {
  const inviter = tx.select({ name: users.fullName }).from(users).where(eq(users.id, actor.id)).get();
  const id = enqueueMail(
    tx,
    invite.boundEmail!,
    "invite",
    { link, courseName, inviterName: inviter?.name ?? "An admin", role: invite.role, expiresAt: invite.expiresAt.toISOString() },
    { createdBy: actor.id },
    now,
  );
  return id!;
}

function assertNoAccountFor(tx: Pick<Db, "select">, email: string): void {
  const existing = tx.select({ id: users.id }).from(users).where(sql`lower(${users.email}) = ${email}`).get();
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
      const [row] = tx
        .insert(invites)
        .values({ tokenHash: sha256(token), role: input.role, boundEmail, createdBy: actor.id, createdAt: now, expiresAt: new Date(now.getTime() + days * DAY_MS) })
        .returning()
        .all();
      const mailId = queueInviteMail(tx, actor, row, link, input.courseName ?? null, now);
      audit(tx, { actorId: actor.id, action: "invite.create", target: `invite:${row.id}`, meta: { role: row.role, boundEmail, days, emailed: true, mail: mailId } }, now);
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
      const [row] = tx
        .insert(invites)
        .values({ tokenHash: sha256(token), role: old.role, boundEmail: old.boundEmail, createdBy: actor.id, createdAt: now, expiresAt: new Date(now.getTime() + DEFAULT_INVITE_DAYS * DAY_MS) })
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
  };
}
