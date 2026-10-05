import { and, eq, ne } from "drizzle-orm";
import { randomToken, sha256 } from "@/lib/crypto";
import type { Db } from "@/lib/db/db";
import { type AuthMethod, sessions, type User, users } from "@/lib/db/schema";

import { SESSION_MAX_AGE_MS, SESSION_TTL_MS } from "./cookie";

export { SESSION_COOKIE, SESSION_MAX_AGE_MS, SESSION_TTL_MS, sessionCookieName, sessionCookieOptions } from "./cookie";

/** Skip the sliding-expiry write when the session was refreshed less than a minute ago. */
const SLIDE_THRESHOLD_MS = 60 * 1000;

export interface CreateSessionOptions {
  userAgent?: string | null;
  /** How the user signed in (shown nowhere yet; kept for the audit trail and future policy). */
  authMethod?: AuthMethod;
  now?: Date;
}

export function createSession(db: Db, userId: number, opts: CreateSessionOptions = {}) {
  const now = opts.now ?? new Date();
  const token = randomToken(32);
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
  db.insert(sessions)
    .values({ id: sha256(token), userId, expiresAt, createdAt: now, userAgent: opts.userAgent?.slice(0, 256) ?? null, authMethod: opts.authMethod ?? null })
    .run();
  return { token, expiresAt };
}

export interface ActiveSession {
  user: User;
  expiresAt: Date;
  authMethod: AuthMethod | null;
}

/** Resolve a cookie token to its active user, sliding the 12 h expiry; null when invalid or expired. */
export function lookupSession(db: Db, token: string, now: Date = new Date()): ActiveSession | null {
  if (!token) return null;
  const id = sha256(token);
  const row = db
    .select({ session: sessions, user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(eq(sessions.id, id))
    .get();
  if (!row) return null;
  const hardLimit = row.session.createdAt.getTime() + SESSION_MAX_AGE_MS;
  if (row.session.expiresAt.getTime() <= now.getTime() || hardLimit <= now.getTime()) {
    db.delete(sessions).where(eq(sessions.id, id)).run();
    return null;
  }
  if (!row.user.active) return null;
  const expiresAt = new Date(Math.min(now.getTime() + SESSION_TTL_MS, hardLimit));
  if (expiresAt.getTime() - row.session.expiresAt.getTime() >= SLIDE_THRESHOLD_MS) {
    db.update(sessions).set({ expiresAt }).where(eq(sessions.id, id)).run();
    return { user: row.user, expiresAt, authMethod: row.session.authMethod };
  }
  return { user: row.user, expiresAt: row.session.expiresAt, authMethod: row.session.authMethod };
}

export function destroySession(db: Db, token: string): void {
  if (!token) return;
  db.delete(sessions).where(eq(sessions.id, sha256(token))).run();
}

export function destroyUserSessions(db: Pick<Db, "delete">, userId: number): void {
  db.delete(sessions).where(eq(sessions.userId, userId)).run();
}

/** S33: sign the user out everywhere except the session whose id (sha256 of its token) is `keepTokenHash`. */
export function destroyOtherSessions(db: Pick<Db, "delete">, userId: number, keepTokenHash: string | null): void {
  db.delete(sessions)
    .where(keepTokenHash ? and(eq(sessions.userId, userId), ne(sessions.id, keepTokenHash)) : eq(sessions.userId, userId))
    .run();
}
