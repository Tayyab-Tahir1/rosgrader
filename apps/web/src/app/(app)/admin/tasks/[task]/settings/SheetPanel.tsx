"use client";

import { ArrowRightLeft, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import type { SheetDiff } from "@/lib/rubrics/sheet-diff";
import { statusLabel } from "@/lib/rubrics/sheet-status-label";
import type { SheetStatus } from "@/lib/rubrics/task-sheet";
import type { SheetActionState } from "../../sheet-actions";

type FormAction = (fd: FormData) => void;
type PutInUse = (taskId: number, versionId: number) => Promise<{ error?: string; ok?: string }>;

function DiffSummary({ diff }: { diff: SheetDiff }) {
  const lines = [...diff.added.map((d) => `Added ${d}`), ...diff.removed.map((d) => `Removed ${d}`), ...diff.renamed.map((d) => `Renamed ${d}`)];
  if (diff.details > 0) lines.push(`${diff.details} question${diff.details > 1 ? "s" : ""} changed otherwise (required, type or description)`);
  if (lines.length === 0) lines.push("Only points changed.");
  return (
    <ul className="grid max-h-48 list-disc gap-0.5 overflow-y-auto pl-5 text-xs text-ink-2" data-testid="sheet-diff">
      {lines.map((l, i) => (
        // the same text can appear twice (two questions with one title)
        <li key={`${i}-${l}`}>{l}</li>
      ))}
    </ul>
  );
}

/** Calls `putInUse` for one task and refreshes; shows its own outcome. */
function UseButton({ taskId, versionId, putInUse, children, testId }: { taskId: number; versionId: number; putInUse: PutInUse; children: React.ReactNode; testId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [note, setNote] = useState<{ error?: string; ok?: string }>({});
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={pending || !!note.ok}
        data-testid={testId}
        onClick={() =>
          start(async () => {
            setNote(await putInUse(taskId, versionId));
            router.refresh();
          })
        }
      >
        <ArrowRightLeft aria-hidden /> {children}
      </Button>
      {note.error && (
        <span role="alert" className="text-xs text-danger">
          {note.error}
        </span>
      )}
      {note.ok && (
        <span role="status" className="text-xs text-pass">
          {note.ok}
        </span>
      )}
    </span>
  );
}

/**
 * The outcome of Load sheet / Update from link. The keep/replace buttons submit the surrounding form again with
 * `choice`, so this must render inside that form.
 */
export function SheetResult({ state, taskId, choiceAction, putInUse }: { state: SheetActionState; taskId: number; choiceAction: FormAction; putInUse: PutInUse }) {
  if (state.error)
    return (
      <p role="alert" className="text-[0.8125rem] text-danger" data-testid="sheet-error">
        {state.error}
      </p>
    );
  if (state.editedDraft)
    return (
      <div className="grid gap-2 rounded-[var(--panel-radius)] border border-warn/40 bg-warn-bg px-3 py-2" data-testid="sheet-edited-draft">
        <p className="text-[0.8125rem] text-warn">
          The sheet&apos;s draft was edited in the app since it was loaded. Keep your edits, or replace the draft with the form (points you set stay on matching
          questions)?
        </p>
        {state.diff && <DiffSummary diff={state.diff} />}
        <span className="flex flex-wrap gap-2">
          <Button type="submit" size="sm" variant="outline" name="choice" value="keep" formAction={choiceAction}>
            Keep my edits
          </Button>
          <Button type="submit" size="sm" variant="outline" name="choice" value="replace" formAction={choiceAction}>
            Replace with the form
          </Button>
          {state.editHref && (
            <Link href={state.editHref} className="self-center text-xs underline">
              Open the draft
            </Link>
          )}
        </span>
      </div>
    );
  if (state.newVersion) {
    const v = state.newVersion;
    return (
      <div className="grid gap-2" data-testid="sheet-new-version">
        <p className="text-[0.8125rem]">The form changed — version {v.version} is ready (not in use yet). Grades already given keep their version.</p>
        {state.diff && <DiffSummary diff={state.diff} />}
        <span className="flex flex-wrap items-center gap-2">
          <UseButton taskId={taskId} versionId={v.versionId} putInUse={putInUse} testId="use-new-version">
            Use the new version
          </UseButton>
          <Link href={v.editHref} className="text-xs underline">
            {state.pointsMissing ? "Set the points" : "Review it"} · re-score existing grades
          </Link>
        </span>
        {v.alsoUsedBy.length > 0 && (
          <div className="grid gap-1.5 text-xs text-ink-2" data-testid="also-used-by">
            <p>Also used by: {v.alsoUsedBy.map((o) => `${o.title} (v${o.version})`).join(", ")} — they keep their version unless you move them.</p>
            {v.alsoUsedBy.map((o) => (
              <UseButton key={o.taskId} taskId={o.taskId} versionId={v.versionId} putInUse={putInUse} testId={`move-task-${o.taskId}`}>
                Move {o.title} too
              </UseButton>
            ))}
          </div>
        )}
      </div>
    );
  }
  if (state.ok)
    return (
      <p role="status" className="text-[0.8125rem] text-pass" data-testid="sheet-ok">
        {state.ok}{" "}
        {state.pointsMissing && state.editHref && (
          <Link href={state.editHref} className="font-medium underline">
            Set the points
          </Link>
        )}
      </p>
    );
  return null;
}

interface UpdateProps {
  taskId: number;
  disabled: boolean;
  update: (p: SheetActionState, fd: FormData) => Promise<SheetActionState>;
  putInUse: PutInUse;
}

/** "Update from link" with its diff / choice / "Use the new version" outcome (task settings and the sheet page). */
export function UpdateFromLink({ taskId, disabled, update, putInUse }: UpdateProps) {
  const router = useRouter();
  const [state, action, pending] = useActionState(update, {});
  // A new or replaced version changes the page (and an open editor's draft): reload the server view.
  useEffect(() => {
    if (state.newVersion) router.refresh();
  }, [state, router]);
  return (
    <form action={action} className="grid gap-2">
      <input type="hidden" name="taskId" value={taskId} />
      <span>
        <Button type="submit" size="sm" variant="outline" disabled={disabled || pending} data-testid="update-from-link">
          <RefreshCw aria-hidden /> {pending ? "Reading the form…" : "Update from link"}
        </Button>
      </span>
      <SheetResult state={state} taskId={taskId} choiceAction={action} putInUse={putInUse} />
    </form>
  );
}

interface PanelProps extends Omit<UpdateProps, "disabled"> {
  readOnly: boolean;
  status: SheetStatus;
  hasLink: boolean;
  editHref: string | null;
}

/** Task settings: the sheet in use and "Update from link". */
export function SheetPanel({ taskId, readOnly, status, hasLink, editHref, update, putInUse }: PanelProps) {
  const loaded = status.kind === "sheet" || status.kind === "points_missing" || (status.kind === "link_broken" && status.version !== undefined);
  return (
    <div className="mt-4 grid gap-2 border-t border-rule pt-4" data-testid="sheet-panel">
      <p className="text-[0.8125rem]">
        Grading sheet:{" "}
        <strong className={status.kind === "link_broken" ? "font-medium text-danger" : status.kind === "points_missing" ? "font-medium text-warn" : "font-medium"} data-testid="sheet-status">
          {statusLabel(status)}
        </strong>
        {editHref && (
          <>
            {" · "}
            <Link href={editHref} className="underline">
              {status.kind === "points_missing" ? "Set the points" : "Open the sheet"}
            </Link>
          </>
        )}
      </p>
      {loaded && <UpdateFromLink taskId={taskId} disabled={readOnly || !hasLink} update={update} putInUse={putInUse} />}
    </div>
  );
}
