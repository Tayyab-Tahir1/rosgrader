"use client";

import { ArrowRight, Check, Copy, ExternalLink, KeyRound, Loader2, ShieldCheck, ShieldOff, Smartphone } from "lucide-react";
import Link from "next/link";
import { useActionState, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ALERT_CLASS, OK_CLASS } from "./form-state";
import { QrCode } from "./QrCode";
import { useHydrated } from "./use-hydrated";

export interface TwoStepSetupView {
  /** Grouped for typing ("ABCD EFGH …"). */
  secret: string;
  uri: string;
  qr: boolean[][];
}

export interface TwoStepState {
  phase: "idle" | "setup" | "done" | "off";
  setup?: TwoStepSetupView;
  error?: string;
  /** The server wants the current password before it starts a set-up. */
  askPassword?: boolean;
}

/** One server action for the card; `intent` is "begin" | "confirm" | "disable" | "cancel". */
export type TwoStepAction = (prev: TwoStepState, formData: FormData) => Promise<TwoStepState>;

export interface TwoStepCardProps {
  action: TwoStepAction;
  /** "offer": /welcome right after the password was made. "manage": Profile. */
  mode: "offer" | "manage";
  enabled: boolean;
  hasPassword: boolean;
  /** Offer mode: where "Skip for now" (and, once two-step is on, "Continue") goes. */
  doneHref?: string;
}

const APPS = "Google Authenticator, Microsoft Authenticator or any other authenticator app";

/** Authenticator-app two-step: set up (QR, key, confirm code), change, turn off. */
export function TwoStepCard({ action, mode, enabled, hasPassword, doneHref }: TwoStepCardProps) {
  const [state, dispatch, pending] = useActionState<TwoStepState, FormData>(async (prev, formData) => {
    const next = await action({ phase: prev.phase }, formData);
    // the server answers a wrong code without repeating the QR: keep the one on screen
    return next.phase === "setup" && !next.setup ? { ...next, setup: prev.setup } : next;
  }, { phase: "idle" });
  const ready = useHydrated();
  const busy = pending || !ready;
  if (!hasPassword) return <p className="text-[0.8125rem] text-ink-2">Create a password first. Two-step adds a code from your phone to it.</p>;
  return (
    <div className="grid gap-4" data-testid="twostep-card">
      {state.error && (
        <p role="alert" className={ALERT_CLASS}>
          {state.error}
        </p>
      )}
      {state.phase === "setup" && state.setup ? (
        <SetupStep setup={state.setup} dispatch={dispatch} busy={busy} pending={pending} mode={mode} answer={state} />
      ) : state.phase === "done" ? (
        <p role="status" className={OK_CLASS} data-testid="twostep-done">
          Two-step is on. Each sign-in now asks for a code from your authenticator app.
        </p>
      ) : enabled && state.phase !== "off" ? (
        <ManageOn dispatch={dispatch} busy={busy} />
      ) : (
        <>
          {state.phase === "off" && (
            <p role="status" className={OK_CLASS}>
              Two-step is off. You sign in with your password only.
            </p>
          )}
          <StartSetup dispatch={dispatch} busy={busy} pending={pending} askPassword={mode === "manage" || Boolean(state.askPassword)} />
        </>
      )}
      {doneHref && (
        <div className="border-t border-rule pt-4">
          <Button asChild variant={state.phase === "done" ? "default" : "ghost"}>
            <Link href={doneHref} data-testid="welcome-continue">
              {state.phase === "done" ? "Continue" : "Skip for now"} <ArrowRight aria-hidden />
            </Link>
          </Button>
        </div>
      )}
    </div>
  );
}

interface FormProps {
  dispatch: (formData: FormData) => void;
  busy: boolean;
  pending?: boolean;
}

function PasswordField({ id }: { id: string }) {
  return (
    <div className="grid max-w-sm gap-1.5">
      <Label htmlFor={id}>Current password</Label>
      <Input id={id} name="password" type="password" autoComplete="current-password" required maxLength={128} />
    </div>
  );
}

function StartSetup({ dispatch, busy, pending, askPassword }: FormProps & { askPassword: boolean }) {
  return (
    <form action={dispatch} className="grid gap-3" aria-label="Set up two-step">
      <p className="flex items-start gap-2 text-[0.8125rem] text-ink-2">
        <Smartphone className="mt-0.5 size-4 shrink-0 text-ink-3" aria-hidden />
        <span>Two-step is off. Turn it on to also ask for a 6-digit code from {APPS} when you sign in.</span>
      </p>
      {askPassword && <PasswordField id="twostep-begin-password" />}
      <input type="hidden" name="intent" value="begin" />
      <Button type="submit" disabled={busy} className="justify-self-start">
        {pending ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden /> : <ShieldCheck aria-hidden />} Set up
      </Button>
    </form>
  );
}

function ManageOn({ dispatch, busy }: FormProps) {
  return (
    <form action={dispatch} className="grid gap-3" aria-label="Manage two-step">
      <p className="flex items-center gap-2 text-[0.8125rem]" data-testid="twostep-on">
        <ShieldCheck className="size-4 text-pass" aria-hidden /> Two-step is <strong>on</strong>: sign-in asks for a code from your authenticator app.
      </p>
      <PasswordField id="twostep-manage-password" />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" name="intent" value="begin" variant="outline" disabled={busy}>
          <Smartphone aria-hidden /> Change authenticator
        </Button>
        <Button type="submit" name="intent" value="disable" variant="destructive" disabled={busy}>
          <ShieldOff aria-hidden /> Turn off
        </Button>
      </div>
    </form>
  );
}

function CopyKey({ secret }: { secret: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(secret.replace(/\s/g, ""));
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <Button type="button" variant="outline" size="sm" onClick={copy} aria-live="polite">
      {copied ? <Check aria-hidden /> : <Copy aria-hidden />} {copied ? "Copied" : "Copy key"}
    </Button>
  );
}

function SetupStep({ setup, dispatch, busy, pending, mode, answer }: FormProps & { setup: TwoStepSetupView; mode: TwoStepCardProps["mode"]; answer: TwoStepState }) {
  const code = useRef<HTMLInputElement>(null);
  // after "Set up" and after a wrong code: the cursor goes to the code field
  useEffect(() => code.current?.focus(), [answer]);
  return (
    <div className="grid gap-4">
      <ol className="grid list-decimal gap-1 pl-5 text-[0.8125rem] text-ink-2">
        <li>Open {APPS} on your phone and add an account.</li>
        <li>Scan the QR code, or type the key below.</li>
        <li>Type the 6-digit code the app shows for ROSGrader.</li>
      </ol>
      <div className="flex flex-wrap items-start gap-5">
        <QrCode matrix={setup.qr} label="QR code to add ROSGrader to your authenticator app" className="size-44 shrink-0 rounded-[var(--control-radius)] border border-rule" />
        <div className="grid min-w-0 flex-1 gap-2">
          <p className="text-xs text-ink-3">Can&apos;t scan? Type this key:</p>
          <p className="font-mono text-sm tracking-wide [overflow-wrap:anywhere]" data-testid="twostep-secret">
            {setup.secret}
          </p>
          <div className="flex flex-wrap gap-2">
            <CopyKey secret={setup.secret} />
            <Button asChild variant="ghost" size="sm">
              <a href={setup.uri}>
                <ExternalLink aria-hidden /> Open in app
              </a>
            </Button>
          </div>
        </div>
      </div>
      {/* the submit buttons carry the intent (Enter submits with the first one) */}
      <form action={dispatch} className="grid max-w-sm gap-3" aria-label="Confirm two-step">
        <input type="hidden" name="mode" value={mode} />
        <div className="grid gap-1.5">
          <Label htmlFor="twostep-code">6-digit code from your authenticator app</Label>
          <Input
            id="twostep-code"
            ref={code}
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            required
            pattern="[0-9 ]{6,7}"
            maxLength={7}
            className="font-mono text-lg tracking-[0.3em]"
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" name="intent" value="confirm" disabled={busy}>
            {pending ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden /> : <KeyRound aria-hidden />} Turn on two-step
          </Button>
          <Button type="submit" name="intent" value="cancel" variant="ghost" disabled={busy} formNoValidate>
            Cancel
          </Button>
        </div>
      </form>
    </div>
  );
}
