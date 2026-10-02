import { and, asc, eq, isNull, lt, ne, sql } from "drizzle-orm";
import { audit } from "@/lib/audit";
import type { Db } from "@/lib/db/db";
import { invites, type RemovalAction, type User, users } from "@/lib/db/schema";
import { dropConnection } from "@/lib/moodle/access/connections";
import { destroyUserSessions } from "./session";
import { DomainError } from "./types";

export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

const adminSinceOrCreated = sql`coalesce(${users.adminSince}, ${users.createdAt})`;

/**
 * Active admins, most senior first (earliest adminSince; accounts older than governance fall back to createdAt).
 * With `before`, only those who were already admins strictly before that instant (proposal electorates).
 */
export function activeAdmins(tx: Pick<Db, "select">, before?: Date): Pick<User, "id" | "fullName">[] {
  return tx
    .select({ id: users.id, fullName: users.fullName })
    .from(users)
    .where(and(eq(users.role, "admin"), eq(users.active, true), before ? lt(adminSinceOrCreated, before.getTime()) : undefined))
    .orderBy(asc(adminSinceOrCreated), asc(users.id))
    .all();
}

export function seniorAdminId(tx: Pick<Db, "select">): number | null {
  return activeAdmins(tx)[0]?.id ?? null;
}

/** Throws unless another active admin remains besides `userId`. */
export function assertNotLastAdmin(tx: Pick<Db, "select">, userId: number): void {
  const other = tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, "admin"), eq(users.active, true), ne(users.id, userId)))
    .get();
  if (!other) {
    throw new DomainError("last_admin", "The last active admin cannot be demoted or deactivated");
  }
}

/**
 * Admin governance: an admin may remove/demote another active admin directly only when exactly two admins are
 * active and the actor is the senior one. Everything else goes through a proposal and vote.
 */
export function assertMayRemoveAdmin(tx: Pick<Db, "select">, actorId: number): void {
  const admins = activeAdmins(tx);
  if (admins.length === 2 && admins[0].id === actorId) return;
  if (admins.length === 2) {
    throw new DomainError("senior_only", "With two admins, only the senior admin can remove or demote the other.");
  }
  throw new DomainError("proposal_required", "Removing or demoting another admin needs a proposal and a vote of the other admins.");
}

/** An invite carries its creator's authority: when they stop being an active admin, their unused invites die. */
export function revokeInvitesOf(tx: Tx, actorId: number, ownerId: number, reason: string, now: Date): void {
  const result = tx
    .update(invites)
    .set({ revokedAt: now })
    .where(and(eq(invites.createdBy, ownerId), isNull(invites.usedAt), isNull(invites.revokedAt)))
    .run();
  if (result.changes > 0) {
    audit(tx, { actorId, action: "invite.revoke_by_owner_change", target: `user:${ownerId}`, meta: { count: result.changes, reason } }, now);
  }
}

/**
 * Take admin rights away: demote to grader, or remove (deactivate **and** revert to grader, so a later
 * reactivation brings back a grader). Seniority never survives either. Kills the target's sessions, revokes their
 * unused invites, honours the last-admin rule. Callers check who may do it and write their own audit entry.
 */
export function applyAdminRemoval(tx: Tx, actorId: number, targetId: number, action: RemovalAction, now: Date): void {
  assertNotLastAdmin(tx, targetId);
  tx.update(users)
    .set({ role: "grader", adminSince: null, ...(action === "remove" ? { active: false } : {}) })
    .where(eq(users.id, targetId))
    .run();
  destroyUserSessions(tx, targetId);
  dropConnection(tx, actorId, targetId, action === "demote" ? "demoted" : "removed", now);
  revokeInvitesOf(tx, actorId, targetId, action === "demote" ? "demoted" : "deactivated", now);
}
