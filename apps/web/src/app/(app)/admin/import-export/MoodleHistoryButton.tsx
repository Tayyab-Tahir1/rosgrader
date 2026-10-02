"use client";

import { History } from "lucide-react";
import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import type { HistoryImportState } from "./actions";

interface MoodleHistoryButtonProps {
  courseId: number;
  disabled: boolean;
  action: (prev: HistoryImportState, data: FormData) => Promise<HistoryImportState>;
}

export function MoodleHistoryButton({ courseId, disabled, action }: MoodleHistoryButtonProps) {
  const [state, run, pending] = useActionState(action, {});
  return (
    <form action={run} className="grid gap-1.5">
      <input type="hidden" name="courseId" value={courseId} />
      <span>
        <Button type="submit" variant="outline" size="sm" disabled={disabled || pending}>
          <History aria-hidden className={pending ? "animate-pulse" : undefined} /> {pending ? "Importing…" : "Import Moodle grades as history"}
        </Button>
      </span>
      {state.ok && (
        <p role="status" className="text-xs text-pass">
          {state.ok}
        </p>
      )}
      {state.error && (
        <p role="alert" className="text-xs text-danger">
          {state.error}
        </p>
      )}
    </form>
  );
}
