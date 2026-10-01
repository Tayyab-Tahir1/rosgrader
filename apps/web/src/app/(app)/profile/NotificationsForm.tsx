"use client";

import { Bell } from "lucide-react";
import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { type ProfileState, saveReminderPreference } from "./actions";

/** Grading-reminder emails on/off. Admin-vote emails are mandatory for admins and not listed as a choice. */
export function NotificationsForm({ remindersOn, isAdmin }: { remindersOn: boolean; isAdmin: boolean }) {
  const [state, action, pending] = useActionState<ProfileState, FormData>(saveReminderPreference, {});
  return (
    <form action={action} className="grid max-w-xl gap-2 rounded-[var(--panel-radius)] border border-rule p-4" aria-labelledby="notifications-title">
      <h2 id="notifications-title" className="flex items-center gap-2 text-sm font-semibold">
        <Bell className="size-4 text-ink-3" aria-hidden /> Notifications
      </h2>
      <label className="flex items-start gap-2 text-[0.8125rem]">
        <input type="checkbox" name="reminders" defaultChecked={remindersOn} className="mt-0.5 accent-[var(--accent)]" />
        <span>
          Email me when an admin sends a grading reminder
          <span className="block text-xs text-ink-3">&ldquo;N students left for Task X&rdquo;, at most once a day per task.</span>
        </span>
      </label>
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
