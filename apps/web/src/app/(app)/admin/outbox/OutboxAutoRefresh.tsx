"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

export const OUTBOX_REFRESH_MS = 5_000;

/**
 * While anything is queued or being sent, re-render the outbox every 5 s with `router.refresh()` (no full reload).
 * Stops by itself once nothing is pending (the server renders `active={false}`), and pauses while the tab is hidden.
 */
export function OutboxAutoRefresh({ active }: { active: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    const start = () => {
      if (timer === undefined && document.visibilityState === "visible") timer = setInterval(() => router.refresh(), OUTBOX_REFRESH_MS);
    };
    const stop = () => {
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        router.refresh();
        start();
      } else {
        stop();
      }
    };
    start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [active, router]);
  if (!active) return null;
  return (
    <span data-testid="outbox-auto-refresh" className="text-xs text-ink-3">
      Updating every 5 s while mail is queued.
    </span>
  );
}
