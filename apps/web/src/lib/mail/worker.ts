import { getDb } from "@/lib/db/db";
import { runNotifyChecks } from "@/lib/notify/tick";
import { notifyGovernance } from "./notify";
import { processOutbox } from "./outbox";

const INTERVAL_MS = 30_000;

interface WorkerState {
  timer?: ReturnType<typeof setInterval>;
  running?: Promise<unknown>;
}
const globalForWorker = globalThis as unknown as { rosgraderMailWorker?: WorkerState };

function state(): WorkerState {
  return (globalForWorker.rosgraderMailWorker ??= {});
}

/** One delivery pass; overlapping passes are collapsed into the running one. */
export function runMailPass(): Promise<unknown> {
  const s = state();
  if (s.running) return s.running;
  s.running = (async () => {
    try {
      notifyGovernance(getDb());
      try {
        runNotifyChecks(getDb());
      } catch (error) {
        // the review / deadline checks never hold up delivery of what is already queued
        console.error("[notify] checks failed:", error instanceof Error ? error.message : "unknown error");
      }
      const r = await processOutbox(getDb());
      if (r.sent || r.failed) console.info(`[mail] pass: ${r.sent} sent, ${r.failed} failed, ${r.retrying} to retry`);
    } catch (error) {
      console.error("[mail] pass failed:", error instanceof Error ? error.message : "unknown error");
    } finally {
      s.running = undefined;
    }
  })();
  return s.running;
}

/** Start the in-process sender once per server process (idempotent). Pages and enqueue calls both ensure it. */
export function ensureMailWorker(): void {
  const s = state();
  if (s.timer) return;
  s.timer = setInterval(() => void runMailPass(), INTERVAL_MS);
  s.timer.unref?.();
}

/** Send soon after queueing instead of waiting for the next tick. */
export function kickMailWorker(): void {
  ensureMailWorker();
  setTimeout(() => void runMailPass(), 50).unref?.();
}
