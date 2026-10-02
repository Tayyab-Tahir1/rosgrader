import type { PendingAttempt } from "./attempt-cookie";
import type { UniIdProgress } from "./relay-provider";
import type { RelayClientView } from "./view";

/** Relay failures that mean "Microsoft wants something only the user's own browser can do". */
const BROWSER_ONLY = new Set(["needs_browser", "unsupported_mfa", "interaction_required"]);

export type HandoffView = Extract<RelayClientView, { state: "handoff" }>;

/**
 * Password first, Microsoft hand-off (S14): when Microsoft sign-in is configured and the relay hits a step it can't
 * finish (a passkey, security-info setup, an unknown page, a guided step while those are off), the relay attempt is
 * cancelled at once (its Chrome context closes) and the browser is sent to Microsoft with the typed email as
 * `login_hint`. Nothing of the Microsoft page (text, screenshot) travels with it.
 */
export async function handoffIfNeeded(
  relay: { cancel(attemptId: string): Promise<void> },
  pending: PendingAttempt,
  progress: UniIdProgress,
  opts: { microsoft: boolean; guided: boolean },
): Promise<HandoffView | null> {
  if (!opts.microsoft) return null;
  const browserOnly = progress.state === "failed" ? BROWSER_ONLY.has(progress.code) : progress.state === "guided_step" && !opts.guided;
  if (!browserOnly) return null;
  await relay.cancel(pending.attemptId);
  return {
    state: "handoff",
    loginHint: pending.email,
    ...(pending.invite ? { invite: pending.invite } : {}),
    ...(pending.next ? { next: pending.next } : {}),
  };
}
