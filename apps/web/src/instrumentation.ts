/**
 * Runs once when the server starts. S37: automatic distribution and its deadline messages must not wait for the first
 * page view after a restart, so their 15-minute check (which also keeps the mail worker going) starts here.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    try {
      const { ensureDistributionScheduler } = await import("@/lib/allocation/auto-scheduler");
      ensureDistributionScheduler();
    } catch (error) {
      // never block the server start: the first page view starts it again (ensureBackgroundWork)
      console.error("[distribution] could not start at boot:", error instanceof Error ? error.message : "unknown error");
    }
  }
}
