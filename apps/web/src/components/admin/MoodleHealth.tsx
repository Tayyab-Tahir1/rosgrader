import { CircleAlert } from "lucide-react";
import Link from "next/link";
import { HiddenOn } from "@/components/shell/HiddenOn";
import { formatDateTime } from "@/lib/format";

export interface ConnectionHealthView {
  userId: number;
  name: string;
  status: "ok" | "expired";
  connectedAt: Date;
  lastOkAt: Date | null;
  /** When the Moodle key runs out (the date Moodle shows, or an estimate). */
  expiresBy: Date;
  estimated: boolean;
  reconnectBy: Date;
}

const MINUTE = 60_000;

/** "just now", "5 min ago", "3 h ago", "2 days ago". */
export function relativeTime(at: Date, now: Date): string {
  const minutes = Math.max(0, Math.round((now.getTime() - at.getTime()) / MINUTE));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

/** Sync stopped: there were connections, and none of them works any more (a fresh install has none: nothing stopped). */
export function syncStopped(health: { connections: readonly unknown[]; serviceOk: boolean }): boolean {
  return !health.serviceOk && health.connections.length > 0;
}

export function SyncStoppedPanel() {
  return (
    <div role="alert" data-testid="moodle-sync-stopped" className="mx-5 mt-4 flex items-start gap-2 rounded-[var(--panel-radius)] border border-fail/40 bg-fail-bg px-3 py-2 text-[0.8125rem] text-fail">
      <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>
        <strong>Moodle sync has stopped.</strong> No admin&apos;s Moodle access works any more, so new submissions and files don&apos;t arrive.
        Graders can keep grading what is already here. Reconnect below.
      </span>
    </div>
  );
}

/** Every page, admins only, while sync has stopped — except Admin → Moodle connection, which shows the panel instead. */
export function SyncStoppedBanner() {
  return (
    <HiddenOn path="/admin/moodle">
      <p role="alert" data-testid="moodle-sync-banner" className="mx-5 mt-4 rounded-[var(--panel-radius)] border border-fail/40 bg-fail-bg px-3 py-2 text-[0.8125rem] text-fail">
        Moodle sync has stopped —{" "}
        <Link href="/admin/moodle" className="font-medium underline">
          reconnect in Admin → Moodle connection
        </Link>
        .
      </p>
    </HiddenOn>
  );
}

/** Admin → Moodle connection: each admin's connection, its last good check, and when to reconnect. */
export function ConnectionHealthList({ connections, now }: { connections: readonly ConnectionHealthView[]; now: Date }) {
  if (connections.length === 0) return <p className="px-5 pb-5 text-[0.8125rem] text-ink-2">No admin has connected Moodle yet.</p>;
  return (
    <ul className="grid gap-1.5 px-5 pb-5 text-[0.8125rem]" data-testid="moodle-health">
      {connections.map((c) => (
        <li key={c.userId} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 border-b border-rule pb-1.5 last:border-0">
          <span className="font-medium">{c.name}</span>
          <span className={c.status === "ok" ? "text-ink-2" : "text-fail"}>
            {c.status === "ok" ? "Connected" : "Expired — connected"} {formatDateTime(c.connectedAt)} · last checked OK {c.lastOkAt ? relativeTime(c.lastOkAt, now) : "never"} · key valid
            until {formatDateTime(c.expiresBy)}
            {c.estimated ? " (estimated)" : ""} · reconnect recommended by {formatDateTime(c.reconnectBy)}
          </span>
        </li>
      ))}
    </ul>
  );
}
