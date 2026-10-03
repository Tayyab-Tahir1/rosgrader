"use client";

import { RotateCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";

export const OUTBOX_REFRESH_MS = 5_000;
/** About 5 minutes of automatic refreshes; then a Refresh button (a mail can sit in backoff or behind the daily cap). */
export const MAX_REFRESHES = 60;

/**
 * While mail is queued (and a transport is configured), re-render the outbox every 5 s with `router.refresh()` — no
 * full reload. Stops by itself once nothing is queued (the server renders `active={false}`), pauses while the tab is
 * hidden, and gives up after `MAX_REFRESHES` with a Refresh button that starts it again.
 */
export function OutboxAutoRefresh({ active }: { active: boolean }) {
  const router = useRouter();
  const [round, setRound] = useState(0);
  const [gaveUp, setGaveUp] = useState(false);
  const [wasActive, setWasActive] = useState(active);
  if (active !== wasActive) {
    // a queue that refilled after an earlier give-up starts fresh (state adjusted while rendering, not in an effect)
    setWasActive(active);
    if (active) setGaveUp(false);
  }
  useEffect(() => {
    if (!active) return;
    let count = 0;
    let timer: ReturnType<typeof setInterval> | undefined;
    const stop = () => {
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
    };
    const tick = () => {
      count += 1;
      router.refresh();
      if (count >= MAX_REFRESHES) {
        stop();
        setGaveUp(true);
      }
    };
    const start = () => {
      if (timer === undefined && count < MAX_REFRESHES && document.visibilityState === "visible") timer = setInterval(tick, OUTBOX_REFRESH_MS);
    };
    const onVisibility = () => (document.visibilityState === "visible" ? start() : stop());
    start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [active, router, round]);
  if (!active) return null;
  if (gaveUp) {
    return (
      <span className="flex items-center gap-2 text-xs text-ink-3">
        Mail is still queued.
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={() => {
            router.refresh();
            setGaveUp(false);
            setRound((r) => r + 1);
          }}
        >
          <RotateCw aria-hidden /> Refresh
        </Button>
      </span>
    );
  }
  return (
    <span data-testid="outbox-auto-refresh" className="text-xs text-ink-3">
      Updating every 5 s while mail is queued.
    </span>
  );
}
