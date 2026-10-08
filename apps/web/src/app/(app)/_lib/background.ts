import "server-only";
import { ensureDistributionScheduler } from "@/lib/allocation/auto-scheduler";
import { getDb } from "@/lib/db/db";
import { sweepSkippedSheetRows } from "@/lib/grades/sheet-append";
import { ensureMailWorker } from "@/lib/mail/worker";
import { ensureMoodleWatchScheduler } from "@/lib/moodle/access/watch";
import { ensureResponsesSyncScheduler } from "@/lib/history/responses/scheduler";
import { ensureRetentionScheduler } from "@/lib/retention/scheduler";
import { responsesSheet } from "./sheets";

const SWEEP_MS = 60_000;
const globalForSweep = globalThis as unknown as { rosgraderSheetSweeper?: ReturnType<typeof setInterval> };

/** One pass: real grades held back as "Not sent — safe mode" go out once the app is live. */
export async function sweepSheetRows(): Promise<void> {
  try {
    const r = await sweepSkippedSheetRows(getDb(), responsesSheet);
    if (r.retried > 0) console.info(`[sheets] sweep: ${r.appended} of ${r.retried} held-back rows sent`);
  } catch (error) {
    console.error("[sheets] sweep failed:", error instanceof Error ? error.message : "unknown error");
  }
}

/** In-process background work, started with the first signed-in page view after a restart (idempotent). */
export function ensureBackgroundWork(): void {
  ensureMailWorker();
  ensureRetentionScheduler();
  ensureResponsesSyncScheduler();
  ensureMoodleWatchScheduler();
  ensureDistributionScheduler();
  if (!globalForSweep.rosgraderSheetSweeper) {
    globalForSweep.rosgraderSheetSweeper = setInterval(() => void sweepSheetRows(), SWEEP_MS);
    globalForSweep.rosgraderSheetSweeper.unref?.();
  }
}
