import { KeyRound, Loader2, ShieldCheck, Smartphone } from "lucide-react";
import type { FormEvent, ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { MethodOptionView } from "@/lib/auth/uniid/view";
import { CallWait, ChooseMethod, RememberNote } from "./MethodViews";

export type LoginState = "credentials" | "working" | "mfa-number" | "push-wait" | "totp" | "choose-method" | "call-wait" | "guided";

/** Optional wiring; without handlers the panel is purely presentational (the mockup renders it that way). */
export interface LoginPanelHandlers {
  onSubmitCredentials?: (email: string, password: string, form: HTMLFormElement) => void;
  onSubmitCode?: (code: string, form: HTMLFormElement) => void;
  onCancel?: () => void;
  onUseCode?: () => void;
  onChoose?: (id: string) => void;
  /** "Use a different method next time": forget the method this browser remembers. */
  onForgetMethod?: () => void;
}

export interface LoginPanelProps extends LoginPanelHandlers {
  state: LoginState;
  number?: number | string;
  disabled?: boolean;
  notice?: ReactNode;
  /** Shown above the current step (role="alert"). */
  error?: ReactNode;
  /** A request is in flight: buttons are disabled. */
  busy?: boolean;
  defaultEmail?: string;
  /** Remaining time of the attempt, e.g. "2:31". */
  timeLeft?: string;
  /** False until the page is hydrated: the credentials submit button stays disabled so nothing is submitted natively. */
  ready?: boolean;
  /** The last verification code was wrong. */
  codeRetry?: boolean;
  /** Content of the "guided" state (a Microsoft page shown to the user). */
  guided?: ReactNode;
  /** The methods offered in "choose-method". */
  options?: readonly MethodOptionView[];
  /** How the code of the "totp" state reaches the user. */
  codeVia?: "sms" | "app";
  /** This browser remembers a method (S16). */
  remembered?: boolean;
}

/** Password sign-in through the Uni-ID relay, one view per relay state. /login wires the handlers to the relay; the mockup shows every state. */
export function LoginPanel(props: LoginPanelProps) {
  const { state, number = 47, notice, error } = props;
  return (
    <div className="rounded-[var(--panel-radius)] border border-rule bg-surface p-6">
      <div className="mb-5 flex items-center gap-2 text-[0.8125rem] text-ink-2">
        <ShieldCheck className="size-4 text-accent" aria-hidden />
        TalTech account
      </div>
      {error && (
        <p role="alert" className="mb-4 rounded-[var(--panel-radius)] border border-fail/40 bg-fail-bg px-3 py-2 text-[0.8125rem] text-fail">
          {error}
        </p>
      )}
      {state === "credentials" && <Credentials {...props} />}
      {state === "working" && <Working {...props} />}
      {state === "mfa-number" && <NumberMatch {...props} number={number} />}
      {state === "push-wait" && <PushWait {...props} />}
      {state === "totp" && <Totp {...props} />}
      {state === "choose-method" && <Choose {...props} />}
      {state === "call-wait" && <Call {...props} />}
      {state === "guided" && props.guided}
      {notice && <div className="mt-4 border-t border-rule pt-4 text-[0.8125rem] text-ink-2">{notice}</div>}
    </div>
  );
}

/** Native (pre-hydration) submits POST here and are discarded unread — never a GET with the password in the URL. */
export const NO_JS_ACTION = "/login/nojs";

function Credentials({ disabled = false, busy = false, ready = true, defaultEmail, onSubmitCredentials }: LoginPanelProps) {
  const onSubmit = onSubmitCredentials
    ? (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form);
        onSubmitCredentials(String(data.get("email") ?? ""), String(data.get("password") ?? ""), form);
      }
    : undefined;
  return (
    <form className="grid gap-4" aria-label="Sign in with your TalTech account" method="post" action={NO_JS_ACTION} onSubmit={onSubmit}>
      <div>
        <h1 className="text-xl font-semibold tracking-[-0.01em]">Sign in</h1>
        <p className="mt-1 text-[0.8125rem] text-ink-2">Use your TalTech email and password (the ones you use for Moodle). Your password is used once to sign in and never stored.</p>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="uniid-email">Uni-ID email</Label>
        <Input
          id="uniid-email"
          name="email"
          type="email"
          autoComplete="username"
          placeholder="name@taltech.ee"
          defaultValue={defaultEmail}
          required={Boolean(onSubmitCredentials)}
          disabled={disabled}
        />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="uniid-password">Password</Label>
        <Input id="uniid-password" name="password" type="password" autoComplete="current-password" required={Boolean(onSubmitCredentials)} disabled={disabled} />
      </div>
      <Button type="submit" disabled={disabled || busy || !ready} className="w-full">
        {busy ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden /> : <KeyRound aria-hidden />} Sign in
      </Button>
    </form>
  );
}

function CancelButton({ onCancel, busy, className = "" }: { onCancel?: () => void; busy?: boolean; className?: string }) {
  return (
    <Button type="button" variant="ghost" size="sm" className={`justify-self-start ${className}`} onClick={onCancel} disabled={busy}>
      Cancel sign-in
    </Button>
  );
}

function TimeLeft({ timeLeft }: { timeLeft?: string }) {
  if (!timeLeft) return null;
  return (
    <p className="text-xs text-ink-3 tabular-nums" aria-live="off">
      Time left: <span data-testid="time-left">{timeLeft}</span>
    </p>
  );
}

function Working({ onCancel, busy, timeLeft }: LoginPanelProps) {
  return (
    <div className="grid gap-4" role="status" aria-live="polite">
      <div>
        <h1 className="text-xl font-semibold tracking-[-0.01em]">Signing in…</h1>
        <p className="mt-1 text-[0.8125rem] text-ink-2">Talking to Uni-ID and Moodle. This usually takes a few seconds.</p>
      </div>
      <div className="flex items-center gap-3 rounded-[var(--panel-radius)] border border-dashed border-rule-strong p-4">
        <Loader2 className="size-5 animate-spin text-accent motion-reduce:animate-none" aria-hidden />
        <span className="text-sm">Please wait…</span>
      </div>
      <TimeLeft timeLeft={timeLeft} />
      {onCancel && <CancelButton onCancel={onCancel} busy={busy} />}
    </div>
  );
}

function Choose({ options = [], onChoose, onCancel, onForgetMethod, busy, timeLeft, remembered }: LoginPanelProps) {
  return (
    <div className="grid gap-4">
      <ChooseMethod options={options} onChoose={onChoose} busy={busy} remembered={remembered} onForget={onForgetMethod} />
      <TimeLeft timeLeft={timeLeft} />
      {onCancel && <CancelButton onCancel={onCancel} busy={busy} />}
    </div>
  );
}

function Call({ onCancel, onForgetMethod, busy, timeLeft, remembered }: LoginPanelProps) {
  return (
    <div className="grid gap-4">
      <CallWait />
      <TimeLeft timeLeft={timeLeft} />
      <div className="flex flex-wrap items-center gap-2">
        {onCancel && <CancelButton onCancel={onCancel} busy={busy} />}
        <ForgetLink remembered={remembered} onForgetMethod={onForgetMethod} busy={busy} />
      </div>
    </div>
  );
}

/** After a remembered method was picked automatically: the way back to the chooser next time. */
function ForgetLink({ remembered, onForgetMethod, busy }: Pick<LoginPanelProps, "remembered" | "onForgetMethod" | "busy">) {
  if (!remembered || !onForgetMethod) return null;
  return <RememberNote remembered onForget={onForgetMethod} busy={busy} />;
}

function NumberMatch({ number, onCancel, onUseCode, onForgetMethod, remembered, busy, timeLeft }: LoginPanelProps) {
  return (
    <div className="grid gap-4" role="status" aria-live="polite">
      <div>
        <h1 className="text-xl font-semibold tracking-[-0.01em]">Approve the sign-in</h1>
        <p className="mt-1 text-[0.8125rem] text-ink-2">Open Microsoft Authenticator on your phone and enter this number.</p>
      </div>
      <div className="flex items-center gap-4 rounded-[var(--panel-radius)] border border-rule bg-sunken p-4">
        <Smartphone className="size-8 shrink-0 text-ink-3" aria-hidden />
        <div>
          <p className="text-xs text-ink-3">Enter in Authenticator</p>
          <p className="font-mono text-5xl leading-none font-medium tracking-tight tabular-nums" data-testid="mfa-number">
            {number}
          </p>
        </div>
      </div>
      <p className="flex items-center gap-2 text-[0.8125rem] text-ink-2">
        <Loader2 className="size-4 animate-spin text-accent motion-reduce:animate-none" aria-hidden />
        Waiting for your approval. This page updates by itself.
      </p>
      <TimeLeft timeLeft={timeLeft} />
      <div className="flex flex-wrap items-center gap-2">
        <CancelButton onCancel={onCancel} busy={busy} />
        {onUseCode && (
          <Button type="button" variant="link" size="sm" className="px-0" onClick={onUseCode} disabled={busy}>
            Use a verification code instead
          </Button>
        )}
        <ForgetLink remembered={remembered} onForgetMethod={onForgetMethod} busy={busy} />
      </div>
    </div>
  );
}

function PushWait({ onCancel, onUseCode, onForgetMethod, remembered, busy, timeLeft }: LoginPanelProps) {
  return (
    <div className="grid gap-4" role="status" aria-live="polite">
      <div>
        <h1 className="text-xl font-semibold tracking-[-0.01em]">Check your phone</h1>
        <p className="mt-1 text-[0.8125rem] text-ink-2">We sent a sign-in request to Microsoft Authenticator. Tap Approve to continue.</p>
      </div>
      <div className="flex items-center gap-3 rounded-[var(--panel-radius)] border border-dashed border-rule-strong p-4">
        <Loader2 className="size-5 animate-spin text-accent motion-reduce:animate-none" aria-hidden />
        <span className="text-sm">Approve in Authenticator…</span>
      </div>
      <TimeLeft timeLeft={timeLeft} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="link" size="sm" className="justify-self-start px-0" onClick={onUseCode} disabled={busy}>
          Use a verification code instead
        </Button>
        <ForgetLink remembered={remembered} onForgetMethod={onForgetMethod} busy={busy} />
        {onCancel && <CancelButton onCancel={onCancel} busy={busy} className="ml-auto" />}
      </div>
    </div>
  );
}

function Totp({ onSubmitCode, onCancel, onForgetMethod, remembered, busy, codeRetry, timeLeft, codeVia = "app" }: LoginPanelProps) {
  const onSubmit = onSubmitCode
    ? (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const form = event.currentTarget;
        onSubmitCode(String(new FormData(form).get("code") ?? "").trim(), form);
      }
    : undefined;
  return (
    <form className="grid gap-4" aria-label="Enter verification code" method="post" action={NO_JS_ACTION} onSubmit={onSubmit}>
      <div>
        <h1 className="text-xl font-semibold tracking-[-0.01em]">Enter the code</h1>
        <p className="mt-1 text-[0.8125rem] text-ink-2">{codeVia === "sms" ? "Enter the code we texted to you." : "Enter the code from your authenticator app."}</p>
      </div>
      {codeRetry && (
        <p role="alert" className="text-[0.8125rem] text-fail">
          {codeVia === "sms" ? "That code didn't work. Check the newest text message and try again." : "That code didn't work. Check the newest code in your app and try again."}
        </p>
      )}
      <div className="grid gap-1.5">
        <Label htmlFor="totp">Verification code</Label>
        <Input
          id="totp"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={8}
          pattern={onSubmitCode ? "[0-9]{6,8}" : undefined}
          required={Boolean(onSubmitCode)}
          className="font-mono text-lg tracking-[0.3em]"
        />
      </div>
      <TimeLeft timeLeft={timeLeft} />
      <Button type="submit" className="w-full" disabled={busy}>
        Verify
      </Button>
      <div className="flex flex-wrap items-center gap-2">
        {onCancel && <CancelButton onCancel={onCancel} busy={busy} />}
        <ForgetLink remembered={remembered} onForgetMethod={onForgetMethod} busy={busy} />
      </div>
    </form>
  );
}
