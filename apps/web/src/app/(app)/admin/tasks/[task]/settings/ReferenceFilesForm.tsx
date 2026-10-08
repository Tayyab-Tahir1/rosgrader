"use client";

import { FileCode2 } from "lucide-react";
import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import type { SettingsState } from "./actions";

interface Props {
  taskId: number;
  readOnly: boolean;
  /** The course has a reference repository (Admin → Settings). */
  enabled: boolean;
  automatic: boolean;
  /** The files the AI reads for this task now. */
  chosen: string[];
  /** Every file of the course's reference. */
  all: string[];
  save: (p: SettingsState, fd: FormData) => Promise<SettingsState>;
}

/** S41 Task settings → "Reference files for the AI": which model-solution files the AI compares a student's work with. */
export function ReferenceFilesForm({ taskId, readOnly, enabled, automatic, chosen, all, save }: Props) {
  const [state, action, pending] = useActionState<SettingsState, FormData>(save, {});
  const selected = new Set(chosen);
  return (
    <section className="grid gap-3 border-b border-rule px-5 py-5 lg:grid-cols-[18rem_1fr]" aria-labelledby="reference-files-title" data-testid="reference-files">
      <div>
        <h2 id="reference-files-title" className="text-sm font-semibold">
          Reference files for the AI
        </h2>
        <p className="mt-0.5 text-[0.8125rem] text-ink-2">
          The AI check compares the student&apos;s files with these to choose the options the files settle. Graders don&apos;t see them.
        </p>
      </div>
      {!enabled ? (
        <p className="text-[0.8125rem] text-ink-2">The course has no reference repository (Admin → Settings → Reference solutions).</p>
      ) : all.length === 0 ? (
        <p className="text-[0.8125rem] text-ink-2">The course&apos;s reference repository hasn&apos;t been downloaded yet (Admin → Settings → Reference solutions → Refresh now).</p>
      ) : (
        <form action={action} className="grid max-w-3xl gap-2 text-[0.8125rem]">
          <input type="hidden" name="taskId" value={taskId} />
          <p className="text-ink-2" data-testid="reference-files-mode">
            {automatic
              ? chosen.length
                ? `Matched automatically by the task's number: ${chosen.length} file${chosen.length === 1 ? "" : "s"}.`
                : "No file matches the task's number — tick the ones to use."
              : `Chosen by an admin: ${chosen.length} file${chosen.length === 1 ? "" : "s"}.`}
          </p>
          <fieldset className="grid max-h-64 gap-0.5 overflow-auto rounded-[var(--p-radius-2)] border border-rule px-3 py-2" disabled={readOnly}>
            <legend className="sr-only">Reference files</legend>
            {all.map((path) => (
              <label key={path} className="flex items-center gap-2 font-mono text-xs">
                <input type="checkbox" name="path" value={path} defaultChecked={selected.has(path)} className="accent-[var(--accent)]" />
                <FileCode2 className="size-3.5 shrink-0 text-ink-3" aria-hidden />
                {path}
              </label>
            ))}
          </fieldset>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" size="sm" variant="outline" name="mode" value="custom" disabled={readOnly || pending} data-testid="reference-files-save">
              Save selection
            </Button>
            {!automatic && (
              <Button type="submit" size="sm" variant="ghost" name="mode" value="auto" disabled={readOnly || pending}>
                Use the automatic match
              </Button>
            )}
            {state.ok && (
              <span role="status" className="text-pass">
                {state.ok}
              </span>
            )}
            {state.error && (
              <span role="alert" className="text-danger">
                {state.error}
              </span>
            )}
          </div>
        </form>
      )}
    </section>
  );
}
