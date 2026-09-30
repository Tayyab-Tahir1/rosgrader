"use client";

import { UserMinus } from "lucide-react";
import { useActionState, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

export type DropActionState = { ok?: boolean; error?: string };

const REASONS = ["Graded this student before", "Conflict of interest", "Too much work this week"] as const;

/**
 * "Drop" a student from the grader's own list (allowed until grading starts). The student goes to the admin's
 * Unassigned pool with the optional reason; graders never pick someone else's students.
 */
export function DropDialog({
  taskId,
  row,
  action,
  onClose,
}: {
  taskId: number;
  row: { studentId: number; name: string; mine: unknown[] } | null;
  action: (prev: DropActionState, formData: FormData) => Promise<DropActionState>;
  onClose: () => void;
}) {
  const [state, submit, pending] = useActionState(action, {});
  const [reason, setReason] = useState<string>(row && row.mine.length > 0 ? REASONS[0] : "");
  useEffect(() => {
    if (state.ok) onClose();
  }, [state.ok, onClose]);
  return (
    <Dialog open={row !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent data-testid="drop-dialog">
        {row && (
          <form action={submit} className="grid gap-4">
            <input type="hidden" name="taskId" value={taskId} />
            <input type="hidden" name="studentId" value={row.studentId} />
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <UserMinus className="size-4 text-ink-2" aria-hidden /> Drop {row.name}?
              </DialogTitle>
              <DialogDescription>
                {row.name} leaves your list and waits in the admins&apos; Unassigned pool until someone is reassigned. Admins see the
                reason.
              </DialogDescription>
            </DialogHeader>
            <fieldset className="grid gap-1.5">
              <legend className="mb-1 text-[0.8125rem] font-medium">Reason (optional)</legend>
              <div className="flex flex-wrap gap-1.5">
                {REASONS.map((r) => (
                  <button
                    key={r}
                    type="button"
                    aria-pressed={reason === r}
                    onClick={() => setReason(reason === r ? "" : r)}
                    className="h-7 rounded-[var(--p-radius-1)] border border-rule-strong px-2.5 text-xs text-ink-2 transition-colors hover:bg-sunken aria-pressed:border-ink aria-pressed:bg-ink aria-pressed:text-bg"
                  >
                    {r}
                  </button>
                ))}
              </div>
              <Label htmlFor="drop-reason" className="sr-only">
                Reason
              </Label>
              <Textarea id="drop-reason" name="reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} rows={2} placeholder="Add a note for the admins" />
            </fieldset>
            {state.error && (
              <p role="alert" className="text-[0.8125rem] text-danger">
                {state.error}
              </p>
            )}
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  Keep
                </Button>
              </DialogClose>
              <Button type="submit" variant="destructive" disabled={pending}>
                {pending ? "Dropping…" : "Drop student"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
