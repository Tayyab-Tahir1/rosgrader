import { KeyRound, Loader2, ShieldCheck, Smartphone } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export type LoginState = "credentials" | "mfa-number" | "push-wait" | "totp";

/**
 * Uni-ID relay sign-in, one component per relay state. S6 wires these to the relay stream;
 * until then /login renders "credentials" disabled and the mockup renders every state.
 */
export function LoginPanel({ state, number = 47, disabled = false, notice }: { state: LoginState; number?: number; disabled?: boolean; notice?: ReactNode }) {
  return (
    <div className="rounded-[var(--panel-radius)] border border-rule bg-surface p-6">
      <div className="mb-5 flex items-center gap-2 text-[0.8125rem] text-ink-2">
        <ShieldCheck className="size-4 text-accent" aria-hidden />
        TalTech Uni-ID
      </div>
      {state === "credentials" && <Credentials disabled={disabled} />}
      {state === "mfa-number" && <NumberMatch number={number} />}
      {state === "push-wait" && <PushWait />}
      {state === "totp" && <Totp />}
      {notice && <div className="mt-4 border-t border-rule pt-4 text-[0.8125rem] text-ink-2">{notice}</div>}
    </div>
  );
}

function Credentials({ disabled }: { disabled: boolean }) {
  return (
    <form className="grid gap-4" aria-label="Sign in with Uni-ID">
      <div>
        <h1 className="text-xl font-semibold tracking-[-0.01em]">Sign in</h1>
        <p className="mt-1 text-[0.8125rem] text-ink-2">Use your TalTech Uni-ID. Your password is used once to sign in and never stored.</p>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="uniid-email">Uni-ID email</Label>
        <Input id="uniid-email" name="email" type="email" autoComplete="username" placeholder="name@taltech.ee" disabled={disabled} />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="uniid-password">Password</Label>
        <Input id="uniid-password" name="password" type="password" autoComplete="current-password" disabled={disabled} />
      </div>
      <Button type="submit" disabled={disabled} className="w-full">
        <KeyRound aria-hidden /> Sign in with Uni-ID
      </Button>
    </form>
  );
}

function NumberMatch({ number }: { number: number }) {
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
          <p className="font-mono text-5xl leading-none font-medium tracking-tight tabular-nums">{number}</p>
        </div>
      </div>
      <p className="flex items-center gap-2 text-[0.8125rem] text-ink-2">
        <Loader2 className="size-4 animate-spin text-accent motion-reduce:animate-none" aria-hidden />
        Waiting for your approval. This page updates by itself.
      </p>
      <Button variant="ghost" size="sm" className="justify-self-start">Cancel sign-in</Button>
    </div>
  );
}

function PushWait() {
  return (
    <div className="grid gap-4" role="status" aria-live="polite">
      <div>
        <h1 className="text-xl font-semibold tracking-[-0.01em]">Check your phone</h1>
        <p className="mt-1 text-[0.8125rem] text-ink-2">We sent a sign-in request to Microsoft Authenticator. Tap Approve to continue.</p>
      </div>
      <div className="flex items-center gap-3 rounded-[var(--panel-radius)] border border-dashed border-rule-strong p-4">
        <Loader2 className="size-5 animate-spin text-accent motion-reduce:animate-none" aria-hidden />
        <span className="text-sm">Waiting for approval…</span>
      </div>
      <Button variant="link" size="sm" className="justify-self-start px-0">Use a verification code instead</Button>
    </div>
  );
}

function Totp() {
  return (
    <form className="grid gap-4" aria-label="Enter verification code">
      <div>
        <h1 className="text-xl font-semibold tracking-[-0.01em]">Enter the code</h1>
        <p className="mt-1 text-[0.8125rem] text-ink-2">Type the 6-digit code shown in your authenticator app.</p>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="totp">Verification code</Label>
        <Input id="totp" name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} className="font-mono text-lg tracking-[0.3em]" />
      </div>
      <Button type="submit" className="w-full">Verify</Button>
    </form>
  );
}
