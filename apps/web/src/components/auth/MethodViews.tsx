import { Bell, ExternalLink, KeyRound, Loader2, MessageSquareText, PhoneCall, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SECURITY_INFO_URL } from "@/lib/auth/uniid/messages";
import type { MethodOptionView } from "@/lib/auth/uniid/view";

/** One icon per relayable method type (S16). */
const METHOD_ICONS: Record<MethodOptionView["type"], LucideIcon> = {
  push: Bell,
  app_code: KeyRound,
  sms: MessageSquareText,
  call: PhoneCall,
};

export interface ChooseMethodProps {
  options: readonly MethodOptionView[];
  onChoose?: (id: string) => void;
  busy?: boolean;
  /** This browser remembers a method: offer to forget it. */
  remembered?: boolean;
  onForget?: () => void;
}

/** "Choose how to verify": Microsoft's relayable methods, with Microsoft's own (masked) labels. */
export function ChooseMethod({ options, onChoose, busy, remembered, onForget }: ChooseMethodProps) {
  return (
    <div className="grid gap-4">
      <div>
        <h1 className="text-xl font-semibold tracking-[-0.01em]">Choose how to verify</h1>
        <p className="mt-1 text-[0.8125rem] text-ink-2">Microsoft offers these ways to confirm it&apos;s you. Pick one you can use right now.</p>
      </div>
      <ul className="grid gap-2" aria-label="Verification methods">
        {options.map((option) => {
          const Icon = METHOD_ICONS[option.type];
          return (
            <li key={option.id}>
              <button
                type="button"
                onClick={() => onChoose?.(option.id)}
                disabled={busy}
                data-method={option.type}
                className="group flex w-full items-center gap-3 rounded-[var(--panel-radius)] border border-rule bg-surface px-3.5 py-3 text-left text-sm transition-colors hover:border-accent/60 hover:bg-accent-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent active:bg-sunken disabled:cursor-not-allowed disabled:opacity-60"
              >
                <span className="grid size-9 shrink-0 place-items-center rounded-full border border-rule bg-sunken text-ink-2 transition-colors group-hover:border-accent/50 group-hover:text-accent">
                  <Icon className="size-4" aria-hidden />
                </span>
                <span className="min-w-0 flex-1 break-words">{option.label}</span>
              </button>
            </li>
          );
        })}
      </ul>
      <RememberNote remembered={remembered} onForget={onForget} busy={busy} />
    </div>
  );
}

/** Under the chooser and the views after it: what this browser remembers, and how to stop it. */
export function RememberNote({ remembered, onForget, busy }: { remembered?: boolean; onForget?: () => void; busy?: boolean }) {
  if (!remembered) return <p className="text-xs text-ink-3">This browser remembers the kind of method you pick (not your phone number) for next time.</p>;
  return (
    <Button type="button" variant="link" size="sm" className="justify-self-start px-0" onClick={onForget} disabled={busy}>
      Use a different method next time
    </Button>
  );
}

/** A phone call from Microsoft: answer it and press # (S16). */
export function CallWait() {
  return (
    <div className="grid gap-4" role="status" aria-live="polite">
      <div>
        <h1 className="text-xl font-semibold tracking-[-0.01em]">Answer the call</h1>
        <p className="mt-1 text-[0.8125rem] text-ink-2">Microsoft is calling your phone. Answer it and press # to approve the sign-in.</p>
      </div>
      <div className="flex items-center gap-3 rounded-[var(--panel-radius)] border border-dashed border-rule-strong p-4">
        <PhoneCall className="size-5 text-accent" aria-hidden />
        <span className="text-sm">Waiting for you to answer…</span>
        <Loader2 className="ml-auto size-4 animate-spin text-ink-3 motion-reduce:animate-none" aria-hidden />
      </div>
    </div>
  );
}

/** Nothing relayable is left and Sign in with Microsoft is not configured: how users fix it themselves (S16). */
export function PasskeyHelp() {
  return (
    <span data-testid="passkey-help">
      Your account only offers a passkey here, which can&apos;t be used through ROSGrader. Open{" "}
      <a href={SECURITY_INFO_URL} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-0.5 font-medium underline underline-offset-2">
        mysignins.microsoft.com/security-info
        <ExternalLink className="size-3" aria-hidden />
      </a>
      , add or keep <strong>Microsoft Authenticator</strong> (notification), then try again.
    </span>
  );
}
