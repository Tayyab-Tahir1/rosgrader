"use client";

import { CalendarClock } from "lucide-react";
import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { SettingsState } from "./actions";

interface Props {
  taskId: number;
  readOnly: boolean;
  /** The stored date (YYYY-MM-DD, Tallinn) or "" when the default applies. */
  value: string;
  /** What applies when the field is empty ("15 Oct": the Tallinn day 7 days after the due date), or null without a due date. */
  defaultLabel: string | null;
  save: (p: SettingsState, fd: FormData) => Promise<SettingsState>;
}

/** Task settings → "Grade by": drives the deadline reminders and the reviewer's grade-by message; graders see it in their queue. */
export function GradeByForm({ taskId, readOnly, value, defaultLabel, save }: Props) {
  const [state, action, pending] = useActionState<SettingsState, FormData>(save, {});
  return (
    <section className="grid gap-3 border-b border-rule px-5 py-5 lg:grid-cols-[18rem_1fr]" aria-labelledby="grade-by-title">
      <div>
        <h2 id="grade-by-title" className="text-sm font-semibold">
          Grade by
        </h2>
        <p className="mt-0.5 text-[0.8125rem] text-ink-2">
          Graders see it in their queue and get a reminder 2 days before and on the day; the reviewer hears on the day if grades are still missing.
        </p>
      </div>
      <form action={action} className="grid max-w-3xl gap-2">
        <input type="hidden" name="taskId" value={taskId} />
        <div className="flex flex-wrap items-end gap-3">
          <div className="grid gap-1">
            <Label htmlFor="gradeBy">Date (Tallinn)</Label>
            <Input id="gradeBy" name="gradeBy" type="date" defaultValue={value} disabled={readOnly} className="w-44" />
          </div>
          <Button type="submit" size="sm" variant="outline" disabled={readOnly || pending}>
            <CalendarClock aria-hidden /> Save date
          </Button>
        </div>
        <p className="text-xs text-ink-3">{defaultLabel ? `Empty = the Tallinn day 7 days after the due date, end of day (${defaultLabel}).` : "Empty = no grade-by date (the task has no due date)."}</p>
        {state.error && (
          <p role="alert" className="text-[0.8125rem] text-danger">
            {state.error}
          </p>
        )}
        {state.ok && (
          <p role="status" className="text-[0.8125rem] text-pass">
            {state.ok}
          </p>
        )}
      </form>
    </section>
  );
}
