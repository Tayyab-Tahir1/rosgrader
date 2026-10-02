"use client";

import { ArrowRight, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

export const HANDOFF_SECONDS = 2;
/** A submission still on this page after this long did not navigate (network error): Continue works again. */
export const HANDOFF_RETRY_MS = 10_000;

/**
 * The relay hit a step only the user's own browser can do: count down, then POST (top-level) to /login/microsoft with
 * the typed email as `login_hint`, the invite and `next`. "Continue" does the same at once (and without JavaScript).
 */
export function HandOff({ loginHint, invite, next }: { loginHint: string; invite?: string; next?: string }) {
  const form = useRef<HTMLFormElement>(null);
  const sent = useRef(false);
  const [left, setLeft] = useState(HANDOFF_SECONDS);
  const [submitted, setSubmitted] = useState(false);

  // At most one submission at a time, by the timer or by "Continue": whichever comes first stops the countdown. The
  // guard is released when the POST evidently failed (still here after HANDOFF_RETRY_MS) or the page comes back from
  // the back/forward cache, so Continue stays usable; the countdown never restarts.
  const retry = useRef<ReturnType<typeof setTimeout> | null>(null);
  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    if (sent.current) {
      event.preventDefault();
      return;
    }
    sent.current = true;
    setSubmitted(true);
    retry.current = setTimeout(() => (sent.current = false), HANDOFF_RETRY_MS);
  }

  useEffect(() => {
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) sent.current = false;
    };
    window.addEventListener("pageshow", restored);
    return () => {
      window.removeEventListener("pageshow", restored);
      if (retry.current) clearTimeout(retry.current);
    };
  }, []);

  useEffect(() => {
    if (submitted) return;
    if (left <= 0) {
      form.current?.requestSubmit();
      return;
    }
    const timer = setTimeout(() => setLeft((n) => n - 1), 1000);
    return () => clearTimeout(timer);
  }, [left, submitted]);

  return (
    <div className="rounded-[var(--panel-radius)] border border-rule bg-surface p-6" data-testid="handoff">
      <div className="mb-5 flex items-center gap-2 text-[0.8125rem] text-ink-2">
        <ShieldCheck className="size-4 text-accent" aria-hidden />
        TalTech account
      </div>
      <div role="status" aria-live="polite" className="grid gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-[-0.01em]">One more step at Microsoft</h1>
          <p className="mt-1 text-[0.8125rem] text-ink-2">Microsoft needs you to finish one more step yourself. Taking you to Microsoft…</p>
        </div>
        <div className="grid gap-1 rounded-[var(--panel-radius)] border border-rule bg-sunken p-4 text-[0.8125rem]">
          <span className="text-xs text-ink-3">Continuing as</span>
          <span className="font-mono text-sm break-all">{loginHint}</span>
          <span className="text-xs text-ink-2">Use your passkey, Face ID, Authenticator or set up your security info there. Microsoft then brings you back here, signed in.</span>
        </div>
        <form ref={form} method="post" action="/login/microsoft" className="grid gap-2" onSubmit={onSubmit}>
          <input type="hidden" name="login_hint" value={loginHint} />
          {invite && <input type="hidden" name="invite" value={invite} />}
          {next && <input type="hidden" name="next" value={next} />}
          <Button type="submit" className="w-full">
            Continue <ArrowRight aria-hidden />
          </Button>
          <p className="text-center text-xs text-ink-3 tabular-nums" aria-live="off">
            {left > 0 && !submitted ? (
              <>
                Going on in <span data-testid="handoff-countdown">{left}</span> s
              </>
            ) : (
              "Opening Microsoft…"
            )}
          </p>
        </form>
      </div>
    </div>
  );
}
