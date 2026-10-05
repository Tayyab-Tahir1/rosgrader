import { and, asc, eq, ne, sql } from "drizzle-orm";
import { audit } from "@/lib/audit";
import type { Db } from "@/lib/db/db";
import { type MoodleCapabilities, type Role, ROLES, users } from "@/lib/db/schema";
import { applyAdminRemoval, assertMayRemoveAdmin, revokeInvitesOf, type Tx } from "./admin-rules";
import { activeAdmins } from "./admin-rules";
import { assertAdmin } from "./authorize";
import { normalizeFullName } from "./name";
import { baseUrl } from "./invites";
import { enqueueMail } from "@/lib/mail/outbox";
import { resolveOpenProposals } from "./governance";
import { dropConnection } from "@/lib/moodle/access/connections";
import { destroyUserSessions } from "./session";
import { AccessDeniedError, type Actor, DomainError } from "./types";

export interface UserView {
  id: number;
  role: Role;
  active: boolean;
  email: string;
  fullName: string;
  username: string;
  /** Linked to a Microsoft account (the object id itself is never shown). */
  msBound: boolean;
  graderCode: string | null;
  adminSince: Date | null;
  moodleCapabilities: MoodleCapabilities | null;
  createdAt: Date;
  lastLoginAt: Date | null;
}

function loadTarget(tx: Tx, userId: number) {
  const target = tx.select().from(users).where(eq(users.id, userId)).get();
  if (!target) throw new DomainError("not_found", "User not found");
  return target;
}

/**
 * Change a user's role. Promotion stamps `adminSince`. Demoting an active admin follows admin governance:
 * yourself = stepping down (not if last admin); someone else = senior of exactly two admins, else a proposal.
 */
export function changeRole(db: Db, actor: Actor, userId: number, role: Role, now: Date = new Date()): void {
  if (!ROLES.includes(role)) throw new DomainError("invalid_role", `Unknown role: ${String(role)}`);
  db.transaction(
    (tx) => {
      assertAdmin(tx, actor);
      const target = loadTarget(tx, userId);
      if (target.role === role) return;
      if (target.role === "admin" && target.active) {
        if (target.id !== actor.id) assertMayRemoveAdmin(tx, actor.id);
        applyAdminRemoval(tx, actor.id, userId, "demote", now);
      } else {
        tx.update(users)
          .set({ role, adminSince: role === "admin" ? now : null })
          .where(eq(users.id, userId))
          .run();
        if (target.role === "admin") revokeInvitesOf(tx, actor.id, userId, "demoted", now);
      }
      audit(tx, { actorId: actor.id, action: "user.role", target: `user:${userId}`, meta: { from: target.role, to: role } }, now);
      resolveOpenProposals(tx, now);
    },
    { behavior: "immediate" },
  );
}

/** (De)activate a user. Any admin may deactivate graders; deactivating an admin follows admin governance. */
export function setActive(db: Db, actor: Actor, userId: number, active: boolean, now: Date = new Date()): void {
  db.transaction(
    (tx) => {
      assertAdmin(tx, actor);
      const target = loadTarget(tx, userId);
      if (target.active === active) return;
      if (!active && target.role === "admin") {
        if (target.id !== actor.id) assertMayRemoveAdmin(tx, actor.id);
        applyAdminRemoval(tx, actor.id, userId, "remove", now);
      } else {
        // A deactivated (former) admin always comes back as a grader; admin rights need a fresh promotion.
        const revert = active && target.role === "admin" ? { role: "grader" as const, adminSince: null } : {};
        tx.update(users).set({ active, ...revert }).where(eq(users.id, userId)).run();
        if (!active) {
          destroyUserSessions(tx, userId);
          dropConnection(tx, actor.id, userId, "deactivated", now);
          revokeInvitesOf(tx, actor.id, userId, "deactivated", now);
        }
      }
      audit(tx, { actorId: actor.id, action: active ? "user.activate" : "user.deactivate", target: `user:${userId}` }, now);
      resolveOpenProposals(tx, now);
    },
    { behavior: "immediate" },
  );
}

export function listUsers(db: Db, actor: Actor): UserView[] {
  assertAdmin(db, actor);
  return db
    .select({
      id: users.id,
      role: users.role,
      active: users.active,
      email: users.email,
      fullName: users.fullName,
      username: users.username,
      msBound: sql<boolean>`${users.msOid} is not null`.mapWith(Boolean),
      graderCode: users.graderCode,
      adminSince: users.adminSince,
      moodleCapabilities: users.moodleCapabilities,
      createdAt: users.createdAt,
      lastLoginAt: users.lastLoginAt,
    })
    .from(users)
    .orderBy(asc(users.fullName))
    .all();
}

const GRADER_CODE = /^[A-Za-z0-9_-]{1,32}$/;

function applyGraderCode(tx: Tx, actorId: number, targetId: number, code: string, now: Date): void {
  const taken = tx
    .select({ id: users.id })
    .from(users)
    .where(and(sql`lower(${users.graderCode}) = ${code.toLowerCase()}`, ne(users.id, targetId)))
    .get();
  if (taken) throw new DomainError("code_taken", "That grader code is already used by someone else.");
  const target = loadTarget(tx, targetId);
  tx.update(users).set({ graderCode: code }).where(eq(users.id, targetId)).run();
  audit(tx, { actorId, action: "user.grader_code", target: `user:${targetId}`, meta: { from: target.graderCode, to: code } }, now);
}

function validCode(code: string): string {
  const value = code.trim();
  if (!GRADER_CODE.test(value)) throw new DomainError("invalid_code", "Use 1–32 letters, digits, - or _");
  return value;
}

/**
 * A user sets their own grader code (it attributes every grade in the responses sheet).
 * Graders set it once; afterwards only an admin can change it. Codes are unique, case-insensitively.
 */
export function setGraderCode(db: Db, actor: Actor, code: string, now: Date = new Date()): void {
  const value = validCode(code);
  db.transaction(
    (tx) => {
      const self = tx.select().from(users).where(eq(users.id, actor.id)).get();
      if (!self || !self.active) throw new AccessDeniedError("Active user required");
      if (self.graderCode && self.role !== "admin") {
        throw new DomainError("code_locked", "Your grader code is already set. Ask an admin to change it.");
      }
      applyGraderCode(tx, actor.id, actor.id, value, now);
    },
    { behavior: "immediate" },
  );
}

/** Admin-only: set or change any user's grader code. */
export function setUserGraderCode(db: Db, actor: Actor, userId: number, code: string, now: Date = new Date()): void {
  const value = validCode(code);
  db.transaction(
    (tx) => {
      assertAdmin(tx, actor);
      applyGraderCode(tx, actor.id, userId, value, now);
    },
    { behavior: "immediate" },
  );
}

const UPN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Admin-only: set a user's TalTech username (UPN) so their next Sign in with Microsoft links by it (the gate matches
 * the UPN against the stored email or username). Only while the user is not yet linked to a Microsoft account, and
 * only for graders or the admin's own account: setting another admin's UPN would let one admin sign in as another
 * and get around admin governance. Typed twice; normalised (trimmed, lower-case) and unique against every other user's
 * username and email. Audited, and every other active admin is told (outbox, Safe-mode gated like all mail).
 */
export function setUserUpn(db: Db, actor: Actor, userId: number, upn: string, confirm: string, now: Date = new Date()): void {
  const value = upn.trim().toLowerCase();
  if (value.length > 254 || !UPN.test(value)) throw new DomainError("invalid_upn", "A TalTech username looks like name@taltech.ee");
  if (confirm.trim().toLowerCase() !== value) throw new DomainError("upn_mismatch", "The two TalTech usernames don't match.");
  db.transaction(
    (tx) => {
      assertAdmin(tx, actor);
      const target = tx.select().from(users).where(eq(users.id, userId)).get();
      if (!target) throw new DomainError("not_found", "That user no longer exists.");
      if (target.role === "admin" && target.id !== actor.id) throw new DomainError("admin_upn_self_only", "An admin sets their own TalTech username.");
      if (target.msOid !== null) throw new DomainError("ms_bound", "This user is already linked to a Microsoft account.");
      if (target.username.toLowerCase() === value) return;
      const taken = tx
        .select({ id: users.id })
        .from(users)
        .where(and(ne(users.id, userId), sql`(lower(${users.username}) = ${value} or lower(${users.email}) = ${value})`))
        .get();
      if (taken) throw new DomainError("upn_taken", "That TalTech username belongs to another user.");
      tx.update(users).set({ username: value }).where(eq(users.id, userId)).run();
      audit(tx, { actorId: actor.id, action: "user.username_set", target: `user:${userId}`, meta: { from: target.username, to: value } }, now);
      notifyUpnSet(tx, actor.id, target, value, now);
    },
    { behavior: "immediate" },
  );
}

function notifyUpnSet(tx: Tx, actorId: number, target: { id: number; fullName: string }, upn: string, now: Date): void {
  const actorName = tx.select({ name: users.fullName }).from(users).where(eq(users.id, actorId)).get()?.name ?? "An admin";
  const link = `${baseUrl()}/admin/users`;
  for (const admin of activeAdmins(tx)) {
    if (admin.id === actorId) continue;
    const to = tx.select({ email: users.email }).from(users).where(eq(users.id, admin.id)).get()?.email;
    if (!to) continue;
    enqueueMail(tx, to, "admin_upn_set", { actorName, targetName: target.fullName, upn, link }, { dedupeKey: `upn.set:${target.id}:${upn}:${now.getTime()}:${admin.id}` }, now);
  }
}

/** S33: a person sets their own display name (Profile). Trimmed, inner whitespace collapsed, 2–100 characters. */
export function updateFullName(db: Db, actor: Actor, fullName: string, now: Date = new Date()): void {
  const name = normalizeFullName(fullName);
  db.transaction(
    (tx) => {
      const user = tx.select().from(users).where(eq(users.id, actor.id)).get();
      if (!user || !user.active) throw new DomainError("not_active", "Your account is not active.");
      if (user.fullName === name) return;
      tx.update(users).set({ fullName: name }).where(eq(users.id, user.id)).run();
      audit(tx, { actorId: user.id, action: "user.name", target: `user:${user.id}`, meta: { from: user.fullName, to: name } }, now);
    },
    { behavior: "immediate" },
  );
}
