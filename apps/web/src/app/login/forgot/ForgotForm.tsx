"use client";

import { Mail } from "lucide-react";
import { useActionState } from "react";
import { ALERT_CLASS, type FormAction, type FormState, OK_CLASS } from "@/components/auth/form-state";
import { useHydrated } from "@/components/auth/use-hydrated";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function ForgotForm({ action }: { action: FormAction }) {
  const [state, dispatch, pending] = useActionState<FormState, FormData>(action, {});
  const ready = useHydrated();
  if (state.saved) {
    return (
      <p role="status" className={OK_CLASS} data-testid="forgot-sent">
        If an account with that email exists, we&apos;ve sent a link. It works for 1 hour.
      </p>
    );
  }
  return (
    <form action={dispatch} className="grid gap-4" aria-label="Get a password link">
      {state.error && (
        <p role="alert" className={ALERT_CLASS}>
          {state.error}
        </p>
      )}
      <div className="grid gap-1.5">
        <Label htmlFor="forgot-email">Email</Label>
        <Input id="forgot-email" name="login" type="text" inputMode="email" autoComplete="username" autoCapitalize="none" spellCheck={false} required maxLength={254} aria-describedby="forgot-email-help" />
        <p id="forgot-email-help" className="text-xs text-ink-3">
          Email or Uni-ID address
        </p>
      </div>
      <Button type="submit" disabled={pending || !ready} className="w-full">
        <Mail aria-hidden /> Email me a link
      </Button>
    </form>
  );
}
