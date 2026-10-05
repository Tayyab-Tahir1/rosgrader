import { and, asc, eq } from "drizzle-orm";
import { getDb, type Db } from "@/lib/db/db";
import { type MoodleConnectionStatus, moodleConnections, users } from "@/lib/db/schema";
import type { MoodleClient } from "../client";
import { moodleClientFromEnv } from "../client";
import { MoodleAuthError } from "../errors";
import { alertAging, alertSyncStopped, serviceOk } from "./alerts";
import { accessOf, markAccessExpired, markAccessOk } from "./connections";

/**
 * S33: keep the Moodle connection intact. Password sign-in no longer renews admins' Moodle tokens, so the app checks
 * every working connection, marks a refused one expired (which alerts its owner, and every admin when sync stops),
 * reminds admins daily while sync is stopped, and asks owners to renew their Moodle key 14 days before it expires.
 */
const DAY_MS = 24 * 60 * 60 * 1000;
/** Moodle's default token lifetime ($CFG->tokenduration): 12 weeks, fixed from creation, not extended by use. */
const DEFAULT_TOKEN_DAYS = 84;
/** Ask the owner to renew this long before the key expires. */
const RENEW_LEAD_MS = 14 * DAY_MS;
const TICK_MS = 6 * 60 * 60 * 1000;
const FIRST_TICK_MS = 2 * 60 * 1000;

export interface WatchDeps {
  client: Pick<MoodleClient, "getSiteInfo">;
}

type Env = Record<string, string | undefined>;

/** The site's Moodle token lifetime in days (`ROSGRADER_MOODLE_TOKEN_DAYS`, default 84 = Moodle's 12 weeks). */
export function tokenDays(env: Env = process.env): number {
  const days = Number(env.ROSGRADER_MOODLE_TOKEN_DAYS);
  return Number.isInteger(days) && days > 0 ? days : DEFAULT_TOKEN_DAYS;
}

export interface TokenLife {
  tokenSeenAt: Date;
  validUntil: Date | null;
  /** `validUntil`, else the estimate tokenSeenAt + token lifetime. */
  expiresBy: Date;
  estimated: boolean;
  /** Renew by then: expiresBy − 14 days. */
  reconnectBy: Date;
}

/** When this connection's Moodle key runs out (Moodle reuses a still-valid key, so only a new token resets it). */
export function tokenLife(c: { connectedAt: Date; tokenSeenAt: Date | null; tokenValidUntil: Date | null }, env: Env = process.env): TokenLife {
  const tokenSeenAt = c.tokenSeenAt ?? c.connectedAt;
  const expiresBy = c.tokenValidUntil ?? new Date(tokenSeenAt.getTime() + tokenDays(env) * DAY_MS);
  return { tokenSeenAt, validUntil: c.tokenValidUntil, expiresBy, estimated: c.tokenValidUntil === null, reconnectBy: new Date(expiresBy.getTime() - RENEW_LEAD_MS) };
}

function watchedConnections(db: Pick<Db, "select">) {
  return db
    .select({
      userId: moodleConnections.userId,
      encToken: moodleConnections.encToken,
      connectedAt: moodleConnections.connectedAt,
      tokenSeenAt: moodleConnections.tokenSeenAt,
      tokenValidUntil: moodleConnections.tokenValidUntil,
    })
    .from(moodleConnections)
    .innerJoin(users, eq(users.id, moodleConnections.userId))
    .where(and(eq(moodleConnections.status, "ok"), eq(users.role, "admin"), eq(users.active, true)))
    .orderBy(asc(moodleConnections.userId))
    .all();
}

/** A network problem is logged once per connection until it next succeeds (the watch runs every 6 h). */
const unreachable = new Set<number>();

/** One watch pass. Only Moodle's refusal of the token expires a connection; a network error changes nothing. */
export async function checkMoodleConnections(db: Db, deps: WatchDeps, now: Date = new Date(), env: Env = process.env): Promise<{ checked: number; expired: number; ok: number }> {
  const result = { checked: 0, expired: 0, ok: 0 };
  for (const row of watchedConnections(db)) {
    result.checked += 1;
    const access = accessOf(row);
    if (!access) {
      // the secret key changed: the stored token can never be used again
      if (markAccessExpired(db, row.userId, now)) result.expired += 1;
      continue;
    }
    try {
      await deps.client.getSiteInfo(access.token);
      markAccessOk(db, row.userId, now);
      unreachable.delete(row.userId);
      result.ok += 1;
    } catch (error) {
      if (error instanceof MoodleAuthError) {
        if (markAccessExpired(db, row.userId, now)) result.expired += 1;
      } else if (!unreachable.has(row.userId)) {
        unreachable.add(row.userId);
        console.warn(`[moodle-watch] connection of user ${row.userId} not checked: ${error instanceof Error ? error.message : "unknown error"}`);
      }
    }
  }
  if (!serviceOk(db)) alertSyncStopped(db, "reminder", now);
  for (const row of watchedConnections(db)) {
    const life = tokenLife(row, env);
    if (life.reconnectBy.getTime() <= now.getTime()) alertAging(db, row.userId, { seenAt: life.tokenSeenAt, expiresBy: life.expiresBy, estimated: life.estimated }, now);
  }
  return result;
}

export interface ConnectionHealth extends TokenLife {
  userId: number;
  name: string;
  status: MoodleConnectionStatus;
  connectedAt: Date;
  lastOkAt: Date | null;
}

/** For Admin → Moodle connection: every active admin's connection, and whether sync works for graders. */
export function connectionHealth(db: Pick<Db, "select">, now: Date = new Date(), env: Env = process.env): { connections: ConnectionHealth[]; serviceOk: boolean } {
  void now;
  const c = moodleConnections;
  const connections = db
    .select({ userId: c.userId, name: users.fullName, status: c.status, connectedAt: c.connectedAt, lastOkAt: c.lastOkAt, tokenSeenAt: c.tokenSeenAt, tokenValidUntil: c.tokenValidUntil })
    .from(moodleConnections)
    .innerJoin(users, eq(users.id, moodleConnections.userId))
    .where(and(eq(users.role, "admin"), eq(users.active, true)))
    .orderBy(asc(users.fullName), asc(moodleConnections.userId))
    .all()
    .map(({ tokenSeenAt, tokenValidUntil, ...rest }) => ({ ...rest, ...tokenLife({ connectedAt: rest.connectedAt, tokenSeenAt, tokenValidUntil }, env) }));
  return { connections, serviceOk: serviceOk(db) };
}

const globalForWatch = globalThis as unknown as { rosgraderMoodleWatch?: { timer: ReturnType<typeof setInterval>; running: boolean } };

async function tick(): Promise<void> {
  const state = globalForWatch.rosgraderMoodleWatch;
  if (!state || state.running) return;
  state.running = true;
  try {
    const result = await checkMoodleConnections(getDb(), { client: moodleClientFromEnv() });
    if (result.expired > 0) console.info(`[moodle-watch] ${result.expired} of ${result.checked} connection(s) expired`);
  } catch (error) {
    console.error("[moodle-watch] check failed:", error instanceof Error ? error.message : "unknown error");
  } finally {
    state.running = false;
  }
}

/**
 * Every 6 h, plus once 2 minutes after start (reads only, so it runs in safe mode too). Returns whether it started.
 * ROSGRADER_MOODLE_WATCH_SCHEDULE=0 turns it off (the e2e run).
 */
export function ensureMoodleWatchScheduler(env: Env = process.env): boolean {
  if (globalForWatch.rosgraderMoodleWatch || env.ROSGRADER_MOODLE_WATCH_SCHEDULE === "0") return false;
  const timer = setInterval(() => void tick(), TICK_MS);
  timer.unref?.();
  globalForWatch.rosgraderMoodleWatch = { timer, running: false };
  setTimeout(() => void tick(), FIRST_TICK_MS).unref?.();
  return true;
}

/** Tests only. */
export function stopMoodleWatchScheduler(): void {
  const state = globalForWatch.rosgraderMoodleWatch;
  if (state) clearInterval(state.timer);
  globalForWatch.rosgraderMoodleWatch = undefined;
}
