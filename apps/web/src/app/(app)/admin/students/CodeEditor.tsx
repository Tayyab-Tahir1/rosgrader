"use client";

import { Check, Pencil } from "lucide-react";
import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { CodeFormState } from "./actions";

const SOURCE_LABEL: Record<string, string> = { excel: "Excel", package: "package", manual: "manual", moodle: "Moodle" };

interface CodeEditorProps {
  studentId: number;
  studentName: string;
  code: string | null;
  source: string | null;
  action: (prev: CodeFormState, data: FormData) => Promise<CodeFormState>;
}

/** The student's code with where it came from, editable in place (admin only; six digits). */
export function CodeEditor({ studentId, studentName, code, source, action }: CodeEditorProps) {
  const [editing, setEditing] = useState(false);
  const [state, formAction, pending] = useActionState(action, {});
  if (!editing || state.saved) {
    return (
      <span className="inline-flex items-center gap-1.5">
        <span className="font-mono text-xs">{state.saved ?? code ?? "—"}</span>
        {(state.saved || source) && <span className="rounded-sm bg-sunken px-1 text-[0.6875rem] text-ink-2">{state.saved ? "manual" : SOURCE_LABEL[source!] ?? source}</span>}
        <button
          type="button"
          onClick={() => setEditing(true)}
          className="rounded-sm p-0.5 text-ink-3 hover:bg-sunken hover:text-ink focus-visible:outline-2 focus-visible:outline-[var(--focus)]"
          aria-label={`Edit code of ${studentName}`}
          hidden={!!state.saved}
        >
          <Pencil className="size-3.5" aria-hidden />
        </button>
      </span>
    );
  }
  return (
    <form action={formAction} className="grid gap-1">
      <span className="flex items-center gap-1">
        <input type="hidden" name="studentId" value={studentId} />
        <Input
          name="code"
          defaultValue={code ?? ""}
          inputMode="numeric"
          pattern="\d{6}"
          maxLength={6}
          required
          autoFocus
          aria-label={`Student code of ${studentName}`}
          aria-invalid={state.error ? true : undefined}
          className="h-7 w-24 font-mono text-xs"
        />
        <Button type="submit" size="sm" variant="outline" className="h-7" disabled={pending}>
          <Check aria-hidden /> Save
        </Button>
        <Button type="button" size="sm" variant="ghost" className="h-7" onClick={() => setEditing(false)}>
          Cancel
        </Button>
      </span>
      {state.error && (
        <span role="alert" className="text-xs text-danger">
          {state.error}
        </span>
      )}
    </form>
  );
}
