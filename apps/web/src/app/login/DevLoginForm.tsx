"use client";

import { FlaskConical, LogIn } from "lucide-react";
import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { VerifiedIdentity } from "@/lib/auth/types";
import { devLogin, type DevLoginState } from "./actions";

export function DevLoginForm({ identities, invite, next }: { identities: readonly VerifiedIdentity[]; invite?: string; next?: string }) {
  const [state, action, pending] = useActionState<DevLoginState, FormData>(devLogin, {});
  const hidden = (
    <>
      {invite && <input type="hidden" name="invite" value={invite} />}
      {next && <input type="hidden" name="next" value={next} />}
    </>
  );
  return (
    <section aria-labelledby="dev-login-title" className="mt-4 rounded-[var(--panel-radius)] border border-dashed border-warn/60 bg-warn-bg/40 p-5">
      <h2 id="dev-login-title" className="flex items-center gap-2 text-sm font-semibold">
        <FlaskConical className="size-4 text-warn" aria-hidden /> Development sign-in
      </h2>
      <p className="mt-1 text-[0.8125rem] text-ink-2">
        Stands in for the real sign-in on this dev server. The invite-only gate still applies.
      </p>
      <div className="mt-3 grid gap-1.5">
        {identities.map((id) => (
          <form key={id.email} action={action}>
            {hidden}
            <input type="hidden" name="email" value={id.email} />
            <button
              type="submit"
              disabled={pending}
              className="flex w-full items-center justify-between rounded-[var(--control-radius)] border border-rule bg-surface px-3 py-1.5 text-left text-[0.8125rem] hover:border-rule-strong hover:bg-sunken disabled:opacity-50"
            >
              <span className="font-medium">{id.fullName}</span>
              <span className="font-mono text-xs text-ink-3">{id.email}</span>
            </button>
          </form>
        ))}
      </div>
      <form action={action} className="mt-3 grid gap-1.5">
        {hidden}
        <Label htmlFor="dev-email">Or type any email</Label>
        <div className="flex gap-2">
          <Input id="dev-email" name="email" type="email" required placeholder="someone@example.test" />
          <Button type="submit" variant="outline" disabled={pending}>
            <LogIn aria-hidden /> Sign in
          </Button>
        </div>
      </form>
      {state.error && (
        <p role="alert" className="mt-2 text-[0.8125rem] text-danger">
          {state.error}
        </p>
      )}
    </section>
  );
}
