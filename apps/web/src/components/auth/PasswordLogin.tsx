"use client";

import { KeyRound, Loader2, LogIn, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useActionState, useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ALERT_CLASS, PANEL_CLASS } from "./form-state";
import { useHydrated } from "./use-hydrated";

/** Where the sign-in stands. `login` is echoed back so a refused attempt keeps what was typed (never the password). */
export interface LoginStepState {
  step: "password" | "code";
  error?: string;
  login?: string;
}

type StepAction = (prev: LoginStepState, formData: FormData) => Promise<LoginStepState>;

export interface PasswordLoginProps {
  signIn: StepAction;
  submitCode: StepAction;
  /** "Use a different account": forget the pending two-step sign-in. */
  restart: StepAction;
  next?: string;
  /** "code" when this browser already passed the password step (a reload during the two-step). */
  initialStep?: LoginStepState["step"];
}

/** /login: email (or username) + password, then — when two-step is on — the authenticator code. */
export function PasswordLogin({ signIn, submitCode, restart, next, initialStep = "password" }: PasswordLoginProps) {
  const [state, dispatch, pending] = useActionState<LoginStepState, FormData>((prev, formData) => {
    const intent = formData.get("intent");
    if (intent === "restart") return restart(prev, formData);
    return intent === "code" ? submitCode(prev, formData) : signIn(prev, formData);
  }, { step: initialStep });
  const ready = useHydrated();
  return (
    <div className={PANEL_CLASS}>
      {state.step === "password" ? (
        <PasswordStep state={state} dispatch={dispatch} busy={pending || !ready} pending={pending} next={next} />
      ) : (
        <CodeStep state={state} dispatch={dispatch} busy={pending || !ready} pending={pending} />
      )}
    </div>
  );
}

interface StepProps {
  state: LoginStepState;
  dispatch: (formData: FormData) => void;
  busy: boolean;
  pending: boolean;
}

function ErrorLine({ error }: { error?: string }) {
  if (!error) return null;
  return (
    <p role="alert" className={ALERT_CLASS}>
      {error}
    </p>
  );
}

function PasswordStep({ state, dispatch, busy, pending, next }: StepProps & { next?: string }) {
  return (
    <form action={dispatch} className="grid gap-4" aria-label="Sign in">
      <div>
        <h1 className="text-xl font-semibold tracking-[-0.01em]">Sign in</h1>
        <p className="mt-1 text-[0.8125rem] text-ink-2">With the email and password of your ROSGrader account.</p>
      </div>
      <ErrorLine error={state.error} />
      <input type="hidden" name="intent" value="password" />
      {next && <input type="hidden" name="next" value={next} />}
      <div className="grid gap-1.5">
        <Label htmlFor="login-email">Email</Label>
        <Input
          id="login-email"
          name="login"
          type="text"
          inputMode="email"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          required
          maxLength={254}
          defaultValue={state.login}
          aria-describedby="login-email-help"
        />
        <p id="login-email-help" className="text-xs text-ink-3">
          Email or Uni-ID address
        </p>
      </div>
      <div className="grid gap-1.5">
        <div className="flex items-baseline justify-between gap-2">
          <Label htmlFor="login-password">Password</Label>
          <Link href="/login/forgot" className="text-[0.8125rem] font-medium text-accent hover:underline">
            Forgot password?
          </Link>
        </div>
        <Input id="login-password" name="password" type="password" autoComplete="current-password" required maxLength={128} />
      </div>
      <Button type="submit" disabled={busy} className="w-full">
        {pending ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden /> : <LogIn aria-hidden />} Sign in
      </Button>
      <p className="text-[0.8125rem] text-ink-2">Never set a password? Use Forgot password to get a link.</p>
    </form>
  );
}

function CodeStep({ state, dispatch, busy, pending }: StepProps) {
  const code = useRef<HTMLInputElement>(null);
  // on arrival and after every answer (a wrong code clears the field): the cursor goes back to the code
  useEffect(() => code.current?.focus(), [state]);
  return (
    <div className="grid gap-4">
      <form action={dispatch} className="grid gap-4" aria-label="Two-step verification">
        <div>
          <div className="mb-2 flex items-center gap-2 text-[0.8125rem] text-ink-2">
            <ShieldCheck className="size-4 text-accent" aria-hidden /> Two-step verification
          </div>
          <h1 className="text-xl font-semibold tracking-[-0.01em]">Enter your code</h1>
          <p className="mt-1 text-[0.8125rem] text-ink-2">Open your authenticator app and type the code it shows for ROSGrader.</p>
        </div>
        <ErrorLine error={state.error} />
        <input type="hidden" name="intent" value="code" />
        <div className="grid gap-1.5">
          <Label htmlFor="login-code">6-digit code from your authenticator app</Label>
          <Input
            id="login-code"
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            ref={code}
            required
            pattern="[0-9 ]{6,7}"
            maxLength={7}
            className="font-mono text-lg tracking-[0.3em]"
          />
        </div>
        <Button type="submit" disabled={busy} className="w-full">
          {pending ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden /> : <KeyRound aria-hidden />} Verify
        </Button>
      </form>
      <form action={dispatch}>
        <input type="hidden" name="intent" value="restart" />
        <Button type="submit" variant="ghost" size="sm" disabled={busy}>
          Use a different account
        </Button>
      </form>
    </div>
  );
}
