"use client";

import { KeyRound, Loader2 } from "lucide-react";
import { useActionState } from "react";
import { ALERT_CLASS, type FormAction, type NamedFormState } from "@/components/auth/form-state";
import { NewPasswordFields, useConfirmCheck } from "@/components/auth/NewPasswordFields";
import { useHydrated } from "@/components/auth/use-hydrated";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface Props {
  action: FormAction<NamedFormState>;
  token: string;
  email: string;
  /** Set-up links also ask for the name the app shows (prefilled); resets don't. */
  fullName?: string;
  submitLabel: string;
}

export function PasswordLinkForm({ action, token, email, fullName, submitLabel }: Props) {
  const [state, dispatch, pending] = useActionState<NamedFormState, FormData>(action, {});
  const { mismatch, onSubmit } = useConfirmCheck();
  const ready = useHydrated();
  return (
    <form action={dispatch} onSubmit={onSubmit} className="grid gap-4" aria-label={submitLabel}>
      {state.error && (
        <p role="alert" className={ALERT_CLASS}>
          {state.error}
        </p>
      )}
      <input type="hidden" name="token" value={token} />
      <div className="grid gap-1.5">
        <Label htmlFor="link-email">Your sign-in email</Label>
        <Input id="link-email" type="text" value={email} readOnly autoComplete="username" className="bg-sunken font-mono text-xs" />
      </div>
      {fullName !== undefined && (
        <div className="grid gap-1.5">
          <Label htmlFor="link-name">Your name</Label>
          <Input id="link-name" name="fullName" defaultValue={state.fullName ?? fullName} autoComplete="name" required minLength={2} maxLength={100} aria-describedby="link-name-help" />
          <p id="link-name-help" className="text-xs text-ink-3">
            Shown to other graders and admins.
          </p>
        </div>
      )}
      <NewPasswordFields idPrefix="link" error={mismatch} />
      <Button type="submit" disabled={pending || !ready} className="w-full">
        {pending ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden /> : <KeyRound aria-hidden />} {submitLabel}
      </Button>
    </form>
  );
}
