import { and, asc, eq, isNull, ne, sql } from "drizzle-orm";
import { audit } from "@/lib/audit";
import type { Db } from "@/lib/db/db";
import { invites, type Role, ROLES, users } from "@/lib/db/schema";
import { assertAdmin } from "./authorize";
import { destroyUserSessions } from "./session";
import { AccessDeniedError, type Actor, DomainError } from "./types";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export interface UserView {
  id: number;
  role: Role;
  active: boolean;
  email: string;
  fullName: string;
  username: string;
  graderCode: string | null;
  createdAt: Date;
  lastLoginAt: Date | null;
}

function loadTarget(tx: Tx, userId: number) {
  const target = tx.select().from(users).where(eq(users.id, userId)).get();
  if (!target) throw new DomainError("not_found", "User not found");
  return target;
}

/** Throws unless another active admin remains besides `userId`. */
function assertNotLastAdmin(tx: Tx, userId: number): void {
  const other = tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, "admin"), eq(users.active, true), ne(users.id, userId)))
    .get();
  if (!other) {
    throw new DomainError("last_admin", "The last active admin cannot be demoted or deactivated");
  }
}

/** An invite carries its creator's authority: when they stop being an active admin, their unused invites die. */
function revokeInvitesOf(tx: Tx, actorId: number, ownerId: number, reason: string, now: Date): void {
  const result = tx
    .update(invites)
    .set({ revokedAt: now })
    .where(and(eq(invites.createdBy, ownerId), isNull(invites.usedAt), isNull(invites.revokedAt)))
    .run();
  if (result.changes > 0) {
    audit(tx, { actorId, action: "invite.revoke_by_owner_change", target: `user:${ownerId}`, meta: { count: result.changes, reason } }, now);
  }
}

export function changeRole(db: Db, actor: Actor, userId: number, role: Role, now: Date = new Date()): void {
  if (!ROLES.includes(role)) throw new DomainError("invalid_role", `Unknown role: ${String(role)}`);
  db.transaction(
    (tx) => {
      assertAdmin(tx, actor);
      const target = loadTarget(tx, userId);
      if (target.role === role) return;
      if (target.role === "admin" && target.active) assertNotLastAdmin(tx, userId);
      tx.update(users).set({ role }).where(eq(users.id, userId)).run();
      if (target.role === "admin") revokeInvitesOf(tx, actor.id, userId, "demoted", now);
      audit(tx, { actorId: actor.id, action: "user.role", target: `user:${userId}`, meta: { from: target.role, to: role } }, now);
    },
    { behavior: "immediate" },
  );
}

export function setActive(db: Db, actor: Actor, userId: number, active: boolean, now: Date = new Date()): void {
  db.transaction(
    (tx) => {
      assertAdmin(tx, actor);
      const target = loadTarget(tx, userId);
      if (target.active === active) return;
      if (!active && target.role === "admin") assertNotLastAdmin(tx, userId);
      tx.update(users).set({ active }).where(eq(users.id, userId)).run();
      if (!active) {
        destroyUserSessions(tx, userId);
        revokeInvitesOf(tx, actor.id, userId, "deactivated", now);
      }
      audit(tx, { actorId: actor.id, action: active ? "user.activate" : "user.deactivate", target: `user:${userId}` }, now);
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
      graderCode: users.graderCode,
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
