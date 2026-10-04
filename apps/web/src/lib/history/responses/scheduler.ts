import "server-only";
import { getDb } from "@/lib/db/db";
import { syncDepsFromEnv } from "./read-tabs";
import { syncDueTasks } from "./sync";

const TICK_MS = 60 * 60_000;
const FIRST_TICK_MS = 90_000;
const globalForSync = globalThis as unknown as { rosgraderResponsesSync?: { timer: ReturnType<typeof setInterval>; running: boolean } };

async function tick(): Promise<void> {
  const state = globalForSync.rosgraderResponsesSync;
  if (!state || state.running) return;
  state.running = true;
  try {
    const runs = await syncDueTasks(getDb(), syncDepsFromEnv());
    if (runs.length > 0) console.info(`[responses] nightly sync: ${runs.filter((r) => r.ok).length} of ${runs.length} tasks synced`);
  } catch (error) {
    console.error("[responses] nightly sync failed:", error instanceof Error ? error.message : "unknown error");
  } finally {
    state.running = false;
  }
}

/**
 * The nightly past-grading sync: an hourly in-process check that syncs every linked responses sheet once per Tallinn
 * night (see syncDueTasks). ROSGRADER_RESPONSES_SYNC_SCHEDULE=0 turns the timer off (the e2e run); "Sync now" still works.
 */
export function ensureResponsesSyncScheduler(): void {
  if (globalForSync.rosgraderResponsesSync || process.env.ROSGRADER_RESPONSES_SYNC_SCHEDULE === "0") return;
  const timer = setInterval(() => void tick(), TICK_MS);
  timer.unref?.();
  globalForSync.rosgraderResponsesSync = { timer, running: false };
  setTimeout(() => void tick(), FIRST_TICK_MS).unref?.();
}
