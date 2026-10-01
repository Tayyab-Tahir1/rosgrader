import { FlaskConical } from "lucide-react";
import Link from "next/link";

/**
 * Safe mode is announced on every page of the app shell (PLAN §3 "Safe mode"): amber banner while nothing may
 * reach Moodle, Google Sheets or students; a small red "Live" chip for admins once the app is live.
 */
export function SafetyBanner({ mode, forcedByEnv, isAdmin }: { mode: "safe" | "live"; forcedByEnv: boolean; isAdmin: boolean }) {
  if (mode === "live") {
    if (!isAdmin) return null;
    return (
      <div className="flex justify-end px-3 pt-1" data-testid="live-chip">
        <Link
          href="/admin/settings"
          className="inline-flex items-center gap-1 rounded-full border border-fail/40 bg-fail-bg px-2 py-0.5 text-xs font-semibold text-fail"
          title="The app is live: grades, sheet rows and emails reach real people. Open settings."
        >
          <span aria-hidden className="size-1.5 rounded-full bg-fail" /> Live
        </Link>
      </div>
    );
  }
  return (
    <div role="status" data-testid="safety-banner" className="flex flex-wrap items-center gap-x-2 gap-y-0.5 border-b border-warn/50 bg-warn-bg px-4 py-1.5 text-[0.8125rem] text-warn">
      <FlaskConical className="size-4 shrink-0" aria-hidden />
      <strong className="font-semibold">Safe mode — nothing is sent to Moodle, Google Sheets or students</strong>
      {forcedByEnv && <span className="text-xs opacity-80">(forced by server config)</span>}
      {isAdmin && (
        <Link href="/admin/settings" className="ml-auto text-xs underline underline-offset-2">
          Safe-mode settings
        </Link>
      )}
    </div>
  );
}
