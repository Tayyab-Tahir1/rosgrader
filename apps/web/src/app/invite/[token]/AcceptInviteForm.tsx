"use client";

import { Loader2, UserPlus } from "lucide-react";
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
  /** The linked workbook grader's name, when the admin picked one. */
  suggestedName: string | null;
}

/** Full name + password + confirm; the email is the invitation's, shown read-only (and offered to password managers). */
export function AcceptInviteForm({ action, token, email, suggestedName }: Props) {
  const [state, dispatch, pending] = useActionState<NamedFormState, FormData>(action, {});
  const { mismatch, onSubmit } = useConfirmCheck();
  const ready = useHydrated();
  return (
    <form action={dispatch} onSubmit={onSubmit} className="grid gap-4" aria-label="Accept the invitation">
      {state.error && (
        <p role="alert" className={ALERT_CLASS}>
          {state.error}
        </p>
      )}
      <input type="hidden" name="token" value={token} />
      <div className="grid gap-1.5">
        <Label htmlFor="accept-email">Your sign-in email</Label>
        <Input id="accept-email" type="text" value={email} readOnly autoComplete="username" className="bg-sunken font-mono text-xs" />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="accept-name">Full name</Label>
        <Input id="accept-name" name="fullName" defaultValue={state.fullName ?? suggestedName ?? ""} autoComplete="name" required minLength={2} maxLength={100} aria-describedby="accept-name-help" />
        <p id="accept-name-help" className="text-xs text-ink-3">
          Shown to other graders and admins. You can change it later in Profile.
        </p>
      </div>
      <NewPasswordFields idPrefix="accept" label="Password" error={mismatch} />
      <Button type="submit" disabled={pending || !ready} className="w-full">
        {pending ? <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden /> : <UserPlus aria-hidden />} Create account and sign in
      </Button>
    </form>
  );
}
