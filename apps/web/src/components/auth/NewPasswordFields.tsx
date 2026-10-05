"use client";

import { type FormEvent, useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MISMATCH } from "./form-state";

/** Shown under every new-password field; the server applies the full policy and says what is wrong. */
export const PASSWORD_HINT = "At least 12 characters. A short sentence is easy to remember.";

/**
 * "New password" + "Confirm" (`password`, `confirm`). `useConfirmCheck().onSubmit` stops the submit while the two differ,
 * so a typo never reaches the server; the server checks again.
 */
export function NewPasswordFields({ idPrefix, label = "New password", error }: { idPrefix: string; label?: string; error?: string | null }) {
  return (
    <>
      <div className="grid gap-1.5">
        <Label htmlFor={`${idPrefix}-password`}>{label}</Label>
        <Input
          id={`${idPrefix}-password`}
          name="password"
          type="password"
          autoComplete="new-password"
          required
          minLength={12}
          maxLength={128}
          aria-describedby={`${idPrefix}-password-help`}
        />
        <p id={`${idPrefix}-password-help`} className="text-xs text-ink-3">
          {PASSWORD_HINT}
        </p>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={`${idPrefix}-confirm`}>Confirm password</Label>
        <Input
          id={`${idPrefix}-confirm`}
          name="confirm"
          type="password"
          autoComplete="new-password"
          required
          maxLength={128}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${idPrefix}-confirm-error` : undefined}
        />
        {error && (
          <p id={`${idPrefix}-confirm-error`} role="alert" className="text-[0.8125rem] text-fail">
            {error}
          </p>
        )}
      </div>
    </>
  );
}

/** Client-side "do the two passwords match" check for a form holding NewPasswordFields. */
export function useConfirmCheck(): { mismatch: string | null; onSubmit: (event: FormEvent<HTMLFormElement>) => void } {
  const [mismatch, setMismatch] = useState<string | null>(null);
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    const data = new FormData(event.currentTarget);
    if (data.get("password") !== data.get("confirm")) {
      event.preventDefault();
      setMismatch(MISMATCH);
      return;
    }
    setMismatch(null);
  };
  return { mismatch, onSubmit };
}
