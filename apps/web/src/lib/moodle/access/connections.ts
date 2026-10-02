import { and, eq, ne } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { assertAdmin } from "@/lib/auth/authorize";
import { moodleBindAllowed } from "@/lib/auth/microsoft/moodle-binding";
import type { Actor } from "@/lib/auth/types";
import { identityLogins, type ResolvedIdentity } from "@/lib/auth/uniid/moodle-identity";
import { decrypt, encrypt } from "@/lib/crypto";
import type { Db } from "@/lib/db/db";
import { type MoodleConnection, moodleConnections, users } from "@/lib/db/schema";

type Reader = Pick<Db, "select">;

/** A usable Moodle token and whose it is. Never logged, never sent to the browser. */
export interface MoodleAccess {
  userId: number;
  token: string;
}

/** How the admin connected: the relay (password sign-in or the connect form) or a pasted token link. */
export type ConnectVia = "relay" | "paste" | "manual";

export type ConnectResult = { ok: true } | { ok: false; reason: "not_admin" | "not_same_person" | "identity_mismatch" | "moodle_account_taken" };

/** What the Moodle connection page shows (no token). */
export type ConnectionView = Omit<MoodleConnection, "encToken" | "id" | "userId">;

/**
 * Store an admin's own Moodle access. The Moodle account must be the **same person** as the signed-in user: the Moodle
 * id already bound to them (if any), and the Moodle username or profile email equal to their email or username — for a
 * user who came through Sign in with Microsoft and has no Moodle account yet, the Moodle username and their UPN.
 * Binds the Moodle id on first use. Graders never keep Moodle access (PLAN §3 "Sign in with Microsoft").
 */
export function saveConnection(db: Db, userId: number, resolved: ResolvedIdentity, via: ConnectVia, now: Date = new Date()): ConnectResult {
  const { identity } = resolved;
  return db.transaction(
    (tx) => {
      const refuse = (reason: Exclude<ConnectResult, { ok: true }>["reason"]): ConnectResult => {
        audit(tx, { actorId: userId, action: "moodle.connect_refused", target: `user:${userId}`, meta: { reason, via, moodleUserId: identity.moodleUserId } }, now);
        return { ok: false, reason };
      };
      const user = tx.select().from(users).where(eq(users.id, userId)).get();
      if (!user || !user.active || user.role !== "admin") return refuse("not_admin");
      // Same person: the Moodle profile email or username is the stored email or username (for a Microsoft user, the UPN).
      const mine = new Set([user.email, user.username].map((v) => v.trim().toLowerCase()));
      if (!identityLogins(identity).some((login) => mine.has(login))) return refuse("not_same_person");
      if (user.moodleUserId !== null && user.moodleUserId !== identity.moodleUserId) return refuse("not_same_person");
      if (!moodleBindAllowed(user, identity.username)) return refuse("identity_mismatch");
      const owner = tx.select({ id: users.id }).from(users).where(and(eq(users.moodleUserId, identity.moodleUserId), ne(users.id, userId))).get();
      const held = tx.select({ id: moodleConnections.id }).from(moodleConnections).where(and(eq(moodleConnections.moodleUserId, identity.moodleUserId), ne(moodleConnections.userId, userId))).get();
      if (owner || held) return refuse("moodle_account_taken");
      if (!identity.moodleToken) return refuse("not_same_person");
      if (user.moodleUserId === null) tx.update(users).set({ moodleUserId: identity.moodleUserId }).where(eq(users.id, userId)).run();
      const fields = {
        encToken: encrypt(identity.moodleToken),
        moodleUserId: identity.moodleUserId,
        username: identity.username,
        capabilities: resolved.capabilities,
        connectedAt: now,
        lastOkAt: now,
        status: "ok" as const,
      };
      tx.insert(moodleConnections).values({ userId, ...fields }).onConflictDoUpdate({ target: moodleConnections.userId, set: fields }).run();
      tx.update(users).set({ moodleCapabilities: resolved.capabilities }).where(eq(users.id, userId)).run();
      audit(tx, { actorId: userId, action: "moodle.connect", target: `user:${userId}`, meta: { via, moodleUserId: identity.moodleUserId } }, now);
      return { ok: true };
    },
    { behavior: "immediate" },
  );
}

function usable(db: Reader, userId: number): MoodleConnection | null {
  const row = db
    .select({ connection: moodleConnections, role: users.role, active: users.active })
    .from(moodleConnections)
    .innerJoin(users, eq(users.id, moodleConnections.userId))
    .where(eq(moodleConnections.userId, userId))
    .get();
  if (!row || row.role !== "admin" || !row.active || row.connection.status !== "ok") return null;
  return row.connection;
}

/** Decrypt a connection's token; null when the key changed or the value is damaged. */
export function accessOf(connection: Pick<MoodleConnection, "userId" | "encToken">): MoodleAccess | null {
  try {
    return { userId: connection.userId, token: decrypt(connection.encToken) };
  } catch {
    return null;
  }
}

/** The user's own working Moodle access (an active admin with a connection that has not expired), or null. */
export function ownAccess(db: Reader, userId: number): MoodleAccess | null {
  const connection = usable(db, userId);
  return connection ? accessOf(connection) : null;
}

export function connectionView(db: Reader, userId: number): ConnectionView | null {
  const c = moodleConnections;
  const row = db
    .select({ moodleUserId: c.moodleUserId, username: c.username, capabilities: c.capabilities, connectedAt: c.connectedAt, lastOkAt: c.lastOkAt, status: c.status })
    .from(c)
    .where(eq(c.userId, userId))
    .get();
  return row ?? null;
}

/** Moodle refused the token (expired or revoked): stop using it until the admin reconnects. Audited once. */
export function markAccessExpired(db: Pick<Db, "update" | "insert">, userId: number, now: Date = new Date()): void {
  const changed = db
    .update(moodleConnections)
    .set({ status: "expired" })
    .where(and(eq(moodleConnections.userId, userId), eq(moodleConnections.status, "ok")))
    .run();
  if (changed.changes > 0) audit(db, { actorId: null, action: "moodle.access_expired", target: `user:${userId}` }, now);
}

export function markAccessOk(db: Pick<Db, "update">, userId: number, now: Date = new Date()): void {
  db.update(moodleConnections).set({ lastOkAt: now }).where(and(eq(moodleConnections.userId, userId), eq(moodleConnections.status, "ok"))).run();
}

/**
 * Inside a removal, demotion or deactivation transaction: delete the user's Moodle connection so a later
 * re-promotion never revives the old token (audited with the reason).
 */
export function dropConnection(tx: Pick<Db, "delete" | "insert">, actorId: number, userId: number, reason: "demoted" | "removed" | "deactivated", now: Date): void {
  const removed = tx.delete(moodleConnections).where(eq(moodleConnections.userId, userId)).run();
  if (removed.changes > 0) audit(tx, { actorId, action: "moodle.disconnect", target: `user:${userId}`, meta: { reason } }, now);
}

/** An admin removes their own Moodle access (the token is deleted). */
export function disconnectMoodle(db: Db, actor: Actor, now: Date = new Date()): void {
  db.transaction(
    (tx) => {
      assertAdmin(tx, actor);
      const removed = tx.delete(moodleConnections).where(eq(moodleConnections.userId, actor.id)).run();
      if (removed.changes > 0) audit(tx, { actorId: actor.id, action: "moodle.disconnect", target: `user:${actor.id}` }, now);
    },
    { behavior: "immediate" },
  );
}
