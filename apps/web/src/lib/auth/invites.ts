import { desc, eq } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { audit } from "@/lib/audit";
import { randomToken, sha256 } from "@/lib/crypto";
import type { Db } from "@/lib/db/db";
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
