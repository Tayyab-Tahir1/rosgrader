"use client";

import { BellRing } from "lucide-react";
import { useActionState } from "react";
import { Button } from "@/components/ui/button";

export interface RemindState {
  error?: string;
  message?: string;
}

/** Admin "Remind graders": mails everyone with ungraded students left (opt-outs respected). */
export function RemindGradersButton({ taskId, action }: { taskId: number; action: (prev: RemindState, fd: FormData) => Promise<RemindState> }) {
  const [state, run, pending] = useActionState(action, {});
  return (
    <form action={run} className="inline-flex items-center gap-2">
      <input type="hidden" name="taskId" value={taskId} />
      <Button type="submit" variant="outline" disabled={pending}>
        <BellRing aria-hidden /> Remind graders
      </Button>
      {state.message && (
        <span role="status" data-testid="remind-result" className="text-xs text-ink-2">
          {state.message}
        </span>
      )}
      {state.error && (
        <span role="alert" className="text-xs text-danger">
          {state.error}
        </span>
      )}
    </form>
  );
}
