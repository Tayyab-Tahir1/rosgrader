"use client";

import { KeyRound } from "lucide-react";
import { useActionState } from "react";
import { NewPasswordFields, useConfirmCheck } from "@/components/auth/NewPasswordFields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { type PasswordState, savePassword } from "./actions";

/** Create password (no current password needed) or Change password (needs it; signs out your other sessions). */
export function PasswordForm({ hasPassword, email }: { hasPassword: boolean; email: string }) {
  const [state, action, pending] = useActionState<PasswordState, FormData>(savePassword, {});
  const { mismatch, onSubmit } = useConfirmCheck();
  const title = hasPassword ? "Change password" : "Create password";
  return (
    <form action={action} onSubmit={onSubmit} className="grid max-w-sm gap-3" aria-label={title}>
      <h3 className="text-[0.8125rem] font-medium">{title}</h3>
      {/* lets a password manager save the new password under the right account */}
      <input type="text" name="username" value={email} autoComplete="username" readOnly hidden />
      {hasPassword ? (
        <div className="grid gap-1.5">
          <Label htmlFor="pw-current">Current password</Label>
          <Input id="pw-current" name="current" type="password" autoComplete="current-password" required maxLength={128} />
        </div>
      ) : (
        <p className="text-xs text-ink-3">You don&apos;t have a password yet. Create one to sign in with {email}.</p>
      )}
      <NewPasswordFields idPrefix="pw" error={mismatch} />
      {state.error && (
        <p role="alert" className="text-[0.8125rem] text-danger">
          {state.error}
        </p>
      )}
      {state.saved && (
        <p role="status" className="text-[0.8125rem] text-pass">
          {state.created ? "Password created." : "Password saved. Your other sessions were signed out."}
        </p>
      )}
      <Button type="submit" disabled={pending} className="justify-self-start">
        <KeyRound aria-hidden /> {title}
      </Button>
    </form>
  );
}
