import "server-only";
import { dataDir, getDb } from "@/lib/db/db";
import { maybeRunScheduled } from "./run";

const TICK_MS = 60 * 60_000;
const FIRST_TICK_MS = 60_000;
const globalForRetention = globalThis as unknown as { rosgraderRetention?: { timer: ReturnType<typeof setInterval>; running: boolean } };

async function tick(): Promise<void> {
  const state = globalForRetention.rosgraderRetention;
  if (!state || state.running) return;
  state.running = true;
  try {
    const run = await maybeRunScheduled({ db: getDb(), dataDir: dataDir() });
    if (run) console.info(`[retention] run ${run.id}: ${run.skipped ? `skipped (${run.skipped})` : `${run.bytesFreed} bytes freed`}`);
  } catch (error) {
    console.error("[retention] scheduled run failed:", error instanceof Error ? error.message : "unknown error");
  } finally {
    state.running = false;
  }
}

/**
 * The daily cleanup: an hourly in-process check that runs once a day after 04:00 (idempotent, see maybeRunScheduled).
 * ROSGRADER_RETENTION_SCHEDULE=0 turns the timer off (the e2e run); "Run cleanup now" still works.
 */
export function ensureRetentionScheduler(): void {
  if (globalForRetention.rosgraderRetention || process.env.ROSGRADER_RETENTION_SCHEDULE === "0") return;
  const timer = setInterval(() => void tick(), TICK_MS);
  timer.unref?.();
  globalForRetention.rosgraderRetention = { timer, running: false };
  setTimeout(() => void tick(), FIRST_TICK_MS).unref?.();
}
