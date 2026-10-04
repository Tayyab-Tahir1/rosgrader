"use client";

import { RefreshCw, Trash2, TriangleAlert } from "lucide-react";
import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { SheetSyncUnmatched } from "@/lib/db/schema";
import type { SettingsState } from "./actions";

export interface PastGradingStatus {
  /** Formatted Tallinn times, or null when it never ran / never succeeded. */
  lastRun: string | null;
  lastSuccess: string | null;
  ok: boolean;
  error: string | null;
  counts: Record<string, number> | null;
  unmatched: SheetSyncUnmatched[];
}

function unmatchedText(u: SheetSyncUnmatched): string {
  if (u.reason === "student") return `${u.text} — not imported (no student with that code)`;
  if (u.reason === "code_only") return `${u.text} — kept under the sheet's email, not attributed`;
  if (u.reason === "code_no_email") return `${u.text} — attributed; check it is right`;
  return `grader “${u.text}” — kept under the sheet's name`;
}

interface Props {
  taskId: number;
  readOnly: boolean;
  linked: boolean;
  serviceAccount: boolean;
  /** Past gradings stored for this task (from the sheet or an upload). */
  stored: number;
  status: PastGradingStatus | null;
  syncNow: (p: SettingsState, fd: FormData) => Promise<SettingsState>;
  clear: (p: SettingsState, fd: FormData) => Promise<SettingsState>;
  /** The title the admin types to confirm Clear. */
  taskTitle: string;
}

/** Task settings → "Past grading": the linked responses sheet's nightly sync, its last result and unmatched rows, and Sync now. */
export function PastGradingPanel({ taskId, readOnly, linked, serviceAccount, stored, status, syncNow, clear, taskTitle }: Props) {
  const [state, action, pending] = useActionState<SettingsState, FormData>(syncNow, {});
  const [cleared, clearAction, clearing] = useActionState<SettingsState, FormData>(clear, {});
  const c = status?.counts;
  return (
    <section id="past-grading" className="grid gap-3 border-b border-rule px-5 py-5 lg:grid-cols-[18rem_1fr]" aria-labelledby="past-grading-title">
      <div>
        <h2 id="past-grading-title" className="text-sm font-semibold">
          Past grading
        </h2>
        <p className="mt-0.5 text-[0.8125rem] text-ink-2">
          Gradings already in the linked responses sheet, kept as history (“Imported (responses sheet)”). Synced every night (Tallinn); matched rows
          only. Rows deleted from the sheet are removed — but a run that would remove most of them waits for you (“Allow removing many”).
        </p>
      </div>
      <div className="grid max-w-3xl gap-2 text-[0.8125rem]" data-testid="past-grading">
        {!serviceAccount && (
          <p className="flex items-start gap-2 rounded-[var(--panel-radius)] border border-warn/40 bg-warn-bg px-3 py-2 text-warn">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>
              Connect Google to read past grading: the server has no service account (see docs/runbooks/google-service-account.md). Until then, upload
              the sheet as .xlsx in Admin → Import/Export.
            </span>
          </p>
        )}
        {!linked && <p className="text-ink-3">No responses sheet is linked — add its ID under Links above to sync it.</p>}
        <p>
          {stored} past gradings stored for this task.
          {status?.lastSuccess && <span className="text-ink-3"> Last successful sync: {status.lastSuccess}.</span>}
        </p>
        {status && !status.ok && (
          <p className="flex items-center gap-2 text-danger" data-testid="past-grading-failure">
            <TriangleAlert className="size-4 shrink-0" aria-hidden /> Sync failed{status.lastRun ? ` (${status.lastRun})` : ""}: {status.error} It is retried next night.
          </p>
        )}
        {status?.ok && c && (
          <p className="text-ink-2">
            Last sync: {c.rows ?? 0} rows · {c.matched ?? 0} matched · {c.created ?? 0} new · {c.updated ?? 0} updated · {c.unchanged ?? 0} unchanged.
          </p>
        )}
        {status && status.unmatched.length > 0 && (
          <details className="rounded-[var(--panel-radius)] border border-rule" open={status.unmatched.length <= 10}>
            <summary className="px-3 py-2 font-medium">
              Rows to check <span className="font-mono text-xs text-ink-3">{status.unmatched.length}</span>
            </summary>
            <ul className="grid max-h-60 gap-0.5 overflow-y-auto border-t border-rule px-3 py-2 text-xs text-ink-2">
              {status.unmatched.map((u, i) => (
                <li key={u.key ?? i}>
                  Row {u.row}: {unmatchedText(u)}
                </li>
              ))}
            </ul>
          </details>
        )}
        <form action={action} className="flex items-center gap-2">
          <input type="hidden" name="taskId" value={taskId} />
          <label className="flex items-center gap-1.5 text-xs text-ink-2">
            <input type="checkbox" name="allowRemoval" className="accent-[var(--accent)]" disabled={readOnly || !linked} /> Allow removing many
          </label>
          <Button type="submit" size="sm" variant="outline" disabled={readOnly || !linked || pending}>
            <RefreshCw aria-hidden /> {pending ? "Syncing…" : "Sync now"}
          </Button>
        </form>
        {state.error && (
          <p role="alert" className="text-danger">
            {state.error}
          </p>
        )}
        {state.ok && (
          <p role="status" className="text-pass">
            {state.ok}
          </p>
        )}
        {stored > 0 && (
          <details className="rounded-[var(--panel-radius)] border border-rule" data-testid="clear-past-grading">
            <summary className="px-3 py-2 font-medium">Clear imported gradings for this task</summary>
            <form action={clearAction} className="grid gap-2 border-t border-rule px-3 py-2">
              <input type="hidden" name="taskId" value={taskId} />
              <p className="text-xs text-ink-2">
                Removes all {stored} imported gradings of this task (from the sheet and from uploads) and the last sync&apos;s list. With a linked sheet,
                the next sync (tonight, or Sync now) brings back what the sheet still has. Type the task&apos;s title to confirm.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Input name="confirm" autoComplete="off" className="w-64" aria-label={`Type ${taskTitle} to confirm`} disabled={readOnly} />
                <Button type="submit" size="sm" variant="outline" disabled={readOnly || clearing}>
                  <Trash2 aria-hidden /> {clearing ? "Clearing…" : "Clear imported gradings"}
                </Button>
              </div>
            </form>
          </details>
        )}
        {cleared.error && (
          <p role="alert" className="text-danger">
            {cleared.error}
          </p>
        )}
        {cleared.ok && (
          <p role="status" className="text-pass">
            {cleared.ok}
          </p>
        )}
      </div>
    </section>
  );
}
