"use client";

import { Bell } from "lucide-react";
import Link from "next/link";
import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { EMAIL_KIND_INFO, EMAIL_KINDS, type EmailKind } from "@/lib/notify/kinds";
import { type ProfileState, saveNotificationPrefs } from "./actions";

/** One email switch per kind (S20). In-app notifications always appear; admin-vote emails are mandatory for admins. */
export function NotificationsForm({ prefs, isAdmin }: { prefs: Record<EmailKind, boolean>; isAdmin: boolean }) {
  const [state, action, pending] = useActionState<ProfileState, FormData>(saveNotificationPrefs, {});
  const kinds = EMAIL_KINDS.filter((k) => isAdmin || !EMAIL_KIND_INFO[k].adminOnly);
  return (
    <form action={action} className="grid max-w-xl gap-2 rounded-[var(--panel-radius)] border border-rule p-4" aria-labelledby="notifications-title">
      <h2 id="notifications-title" className="flex items-center gap-2 text-sm font-semibold">
        <Bell className="size-4 text-ink-3" aria-hidden /> Notifications
      </h2>
      <p className="text-xs text-ink-3">
        Everything also shows up under <Link href="/notifications" className="text-accent underline-offset-2 hover:underline">Notifications</Link>. Choose what is emailed to you as well:
      </p>
      <fieldset className="grid gap-2">
        <legend className="sr-only">Email me about</legend>
        {kinds.map((kind) => (
          <label key={kind} className="flex items-start gap-2 text-[0.8125rem]">
            <input type="checkbox" name={`email.${kind}`} defaultChecked={prefs[kind]} className="mt-0.5 accent-[var(--accent)]" />
            <span>
              {EMAIL_KIND_INFO[kind].label}
              <span className="block text-xs text-ink-3">{EMAIL_KIND_INFO[kind].explanation}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {isAdmin && <p className="text-xs text-ink-3">As an admin you always get an email when an admin-removal vote opens or closes.</p>}
      <div className="flex items-center gap-3">
        <Button type="submit" size="sm" variant="outline" disabled={pending}>
          Save
        </Button>
        {state.saved && (
          <p role="status" className="text-[0.8125rem] text-pass">
            Saved.
          </p>
        )}
      </div>
      {state.error && (
        <p role="alert" className="text-[0.8125rem] text-danger">
          {state.error}
        </p>
      )}
    </form>
  );
}
