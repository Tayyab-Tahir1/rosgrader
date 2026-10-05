import { existsSync } from "node:fs";
import { mkdir, readdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { and, desc, eq, gte, isNotNull, isNull } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { assertAdmin } from "@/lib/auth/authorize";
import { pruneAuthSecrets } from "@/lib/auth/password/housekeeping";
import type { Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { type RetentionCounts, type RetentionRun, type RetentionTrigger, retentionRuns } from "@/lib/db/schema";
import { sweepStaleTmp } from "@/lib/files/archive-extract";
import { peerDirName } from "@/lib/checker-client/report";
import { removeUnder, treeBytes } from "./disk";
import { updateRunning, withCleanupLock } from "./lock";
import { markPurged, pruneOutbox, pruneReports, purgeCandidates } from "./rules";
import { getRetentionSettings } from "./settings";

export interface RetentionDeps {
  db: Db;
  dataDir: string;
  /** Holds the CLI's `update.lock` and our `cleanup.lock`; defaults to DATA_DIR's parent (`shared/` on the server). */
  sharedDir?: string;
  now?: () => Date;
  pid?: number;
  /** Wall clock for lock ages (tests inject one; see lock.ts). */
  lockClock?: () => number;
}

/** The hour (server local time) of the daily run. */
export const DAILY_HOUR = 4;
export const LAST_RUN_FILE = "retention-last.json";

const ZERO: RetentionCounts = { submissions: 0, peers: 0, reports: 0, outbox: 0, tmp: 0, reminders: 0 };

class UpdateStarted extends Error {}

async function writeLastRun(dataDir: string, run: RetentionRun): Promise<void> {
  const body = JSON.stringify({ finishedAt: (run.finishedAt ?? run.startedAt).toISOString(), bytesFreed: run.bytesFreed, ok: !run.error, skipped: run.skipped ?? undefined });
  const tmp = path.join(dataDir, `${LAST_RUN_FILE}.tmp`);
  await mkdir(dataDir, { recursive: true });
  await writeFile(tmp, `${body}\n`);
  await rename(tmp, path.join(dataDir, LAST_RUN_FILE));
}

/** One student's cache and peer links; a refusal (e.g. a planted symlink) skips that student, not the whole run. */
async function purgeSubmissionFiles(deps: RetentionDeps, now: Date, shared: string, counts: RetentionCounts, errors: string[]): Promise<number> {
  const settings = getRetentionSettings(deps.db);
  let bytes = 0;
  const purged: number[] = [];
  try {
    for (const c of purgeCandidates(deps.db, settings, now)) {
      if (updateRunning(shared)) throw new UpdateStarted();
      const dir = path.join(deps.dataDir, "submissions", String(c.taskId), String(c.moodleUserId));
      const peerDir = path.join(deps.dataDir, "peers", String(c.taskId));
      const peers = (await readdir(peerDir).catch(() => [] as string[])).filter((n) => n.startsWith(`${peerDirName(c.studentId)}.`));
      if (!existsSync(dir) && peers.length === 0) continue;
      try {
        bytes += await removeUnder(deps.dataDir, dir);
        for (const name of peers) bytes += await removeUnder(deps.dataDir, path.join(peerDir, name));
      } catch (e) {
        console.error("[retention] skipped a submission cache:", c.submissionId, e);
        errors.push(`submission ${c.submissionId}: ${e instanceof Error ? e.message : "unknown error"}`);
        continue;
      }
      counts.submissions += 1;
      counts.peers += peers.length;
      purged.push(c.submissionId);
    }
  } finally {
    markPurged(deps.db, purged, now);
  }
  return bytes;
}

/**
 * One cleanup pass (PLAN §3 "Data retention"): stale temp dirs, published students' downloaded files, old analysis
 * reports and old outbox rows. Only local caches and derived rows are deleted — never grades, rubrics or the audit
 * log. Skipped (and recorded as such) while an update holds the CLI lock. Audited with counts and bytes freed.
 */
export async function runRetention(deps: RetentionDeps, trigger: RetentionTrigger, actor: Actor | null = null): Promise<RetentionRun> {
  const now = (deps.now ?? (() => new Date()))();
  const shared = deps.sharedDir ?? path.dirname(path.resolve(deps.dataDir));
  const counts: RetentionCounts = { ...ZERO };
  let bytes = 0;
  let skipped: string | null = null;
  let error: string | null = null;
  const errors: string[] = [];

  const outcome = await withCleanupLock(shared, deps.pid ?? process.pid, async () => {
    try {
      const tmp = await sweepStaleTmp(path.join(deps.dataDir, "tmp"), now.getTime(), treeBytes);
      counts.tmp = tmp.removed;
      bytes += tmp.bytes;
      bytes += await purgeSubmissionFiles(deps, now, shared, counts, errors);
      if (updateRunning(shared)) throw new UpdateStarted();
      const reports = pruneReports(deps.db);
      counts.reports = reports.rows;
      bytes += reports.bytes;
      counts.outbox = pruneOutbox(deps.db, getRetentionSettings(deps.db), now);
      // S33: old password links and unconfirmed authenticator secrets (not counted in the storage view)
      pruneAuthSecrets(deps.db, now);
    } catch (e) {
      if (e instanceof UpdateStarted) skipped = "an update started; the rest waits for the next run";
      else {
        console.error("[retention] run failed:", e);
        error = e instanceof Error ? e.message.slice(0, 300) : "unknown error";
      }
    }
  }, deps.lockClock ?? Date.now);
  if (!outcome.ok) {
    // nothing ran: a skip (the next hourly tick retries), reported as an error so it is not read as "another cleanup"
    if (outcome.reason === "error") skipped = error = "the cleanup lock could not be created (is the disk full?)";
    else skipped = outcome.reason === "busy" ? "another cleanup is running" : "an update is in progress";
  }
  if (!error && errors.length > 0) error = `${errors.length} cache(s) skipped; first: ${errors[0]}`.slice(0, 300);
  const finishedAt = (deps.now ?? (() => new Date()))();
  const run = deps.db
    .insert(retentionRuns)
    .values({ trigger, actorId: actor?.id ?? null, startedAt: now, finishedAt, counts, bytesFreed: bytes, skipped, error })
    .returning()
    .get();
  audit(deps.db, { actorId: actor?.id ?? null, action: "retention.run", meta: { runId: run.id, trigger, counts, bytesFreed: bytes, skipped, error } }, finishedAt);
  await writeLastRun(deps.dataDir, run).catch((e) => console.error("[retention] could not write the last-run file:", e));
  return run;
}

/** "Run cleanup now" in Admin → Storage. */
export async function runRetentionNow(deps: RetentionDeps, actor: Actor): Promise<RetentionRun> {
  assertAdmin(deps.db, actor);
  return runRetention(deps, "manual", actor);
}

/** Start of today's run window: today at DAILY_HOUR local time. */
export function todaysWindow(now: Date): Date {
  const start = new Date(now);
  start.setHours(DAILY_HOUR, 0, 0, 0);
  return start;
}

/**
 * The scheduler's hourly tick: run once per day at or after 04:00, unless today's scheduled run already happened. A run
 * that was skipped (update in progress) does not count, so the next tick tries again. Idempotent.
 */
export async function maybeRunScheduled(deps: RetentionDeps): Promise<RetentionRun | null> {
  const now = (deps.now ?? (() => new Date()))();
  if (!getRetentionSettings(deps.db).enabled) return null;
  const window = todaysWindow(now);
  if (now < window) return null;
  const today = (skipped: boolean) =>
    deps.db
      .select({ id: retentionRuns.id })
      .from(retentionRuns)
      .where(and(eq(retentionRuns.trigger, "schedule"), gte(retentionRuns.startedAt, window), skipped ? isNotNull(retentionRuns.skipped) : isNull(retentionRuns.skipped)))
      .get();
  if (today(false)) return null;
  // an update lock that stays (an update in flight, or a crashed one awaiting `rosgrader recover`) is recorded once a
  // day, not on every hourly tick; the tick keeps checking quietly and runs as soon as the lock is gone
  const shared = deps.sharedDir ?? path.dirname(path.resolve(deps.dataDir));
  if (updateRunning(shared) && today(true)) return null;
  return runRetention(deps, "schedule");
}

export function lastRuns(db: Pick<Db, "select">, limit = 5): RetentionRun[] {
  return db.select().from(retentionRuns).orderBy(desc(retentionRuns.id)).limit(limit).all();
}
