"use client";

import { Calculator, Gavel, Plus, X } from "lucide-react";
import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export type AdjustState = { ok?: boolean; error?: string };
type Action = (prev: AdjustState, fd: FormData) => Promise<AdjustState>;

function useClosingAction(action: Action, close: () => void) {
  return useActionState(async (prev: AdjustState, fd: FormData) => {
    const r = await action(prev, fd);
    if (r.ok) close();
    return r;
  }, {});
}

/** "+ Adjust": ± points with a required reason. */
export function AdjustButton({ taskId, studentId, name, action }: { taskId: number; studentId: number; name: string; action: Action }) {
  const [open, setOpen] = useState(false);
  const [state, submit, pending] = useClosingAction(action, () => setOpen(false));
  return (
    <>
      <Button size="xs" variant="ghost" onClick={() => setOpen(true)} aria-label={`Adjust points for ${name}`}>
        <Plus aria-hidden /> Adjust
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md" data-testid="adjust-dialog">
          <form action={submit} className="grid gap-4">
            <input type="hidden" name="taskId" value={taskId} />
            <input type="hidden" name="studentId" value={studentId} />
            <DialogHeader>
              <DialogTitle>Adjust points · {name}</DialogTitle>
              <DialogDescription>Added to the rubric score. The grader sees it with your reason.</DialogDescription>
            </DialogHeader>
            <div className="grid gap-1.5">
              <Label htmlFor={`pts-${studentId}`}>Points (use − for a penalty)</Label>
              <Input id={`pts-${studentId}`} name="points" type="number" step="0.25" required className="w-32" />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`why-${studentId}`}>Reason</Label>
              <Input id={`why-${studentId}`} name="reason" required maxLength={200} placeholder="bonus: extra feature" />
            </div>
            {state.error && (
              <p role="alert" className="text-[0.8125rem] text-danger">
                {state.error}
              </p>
            )}
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  Cancel
                </Button>
              </DialogClose>
              <Button type="submit" disabled={pending}>
                Add adjustment
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Exceptional final-score override (value + reason), or clearing it. */
export function OverrideButton({
  taskId,
  studentId,
  name,
  current,
  setAction,
  clearAction,
}: {
  taskId: number;
  studentId: number;
  name: string;
  current: { value: number; reason: string } | null;
  setAction: Action;
  clearAction: Action;
}) {
  const [open, setOpen] = useState(false);
  const [state, submit, pending] = useClosingAction(setAction, () => setOpen(false));
  const [cleared, clear, clearing] = useClosingAction(clearAction, () => setOpen(false));
  return (
    <>
      <Button size="xs" variant="ghost" onClick={() => setOpen(true)} aria-label={`Override the final score of ${name}`}>
        <Gavel aria-hidden /> Override
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md" data-testid="override-dialog">
          <form action={submit} className="grid gap-4">
            <input type="hidden" name="taskId" value={taskId} />
            <input type="hidden" name="studentId" value={studentId} />
            <DialogHeader>
              <DialogTitle>Final score override · {name}</DialogTitle>
              <DialogDescription>Exceptional: replaces rubric score + adjustments in exports and Moodle. Needs a reason; audited.</DialogDescription>
            </DialogHeader>
            <div className="grid gap-1.5">
              <Label htmlFor={`ov-${studentId}`}>Final score</Label>
              <Input id={`ov-${studentId}`} name="value" type="number" step="0.25" required defaultValue={current?.value} className="w-32" />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={`ovr-${studentId}`}>Reason</Label>
              <Input id={`ovr-${studentId}`} name="reason" required maxLength={200} defaultValue={current?.reason} placeholder="appeal decision" />
            </div>
            {(state.error || cleared.error) && (
              <p role="alert" className="text-[0.8125rem] text-danger">
                {state.error ?? cleared.error}
              </p>
            )}
            <DialogFooter>
              {current && (
                <Button type="submit" variant="destructive" formAction={clear} formNoValidate disabled={clearing} className="sm:mr-auto">
                  <X aria-hidden /> Clear override
                </Button>
              )}
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  Cancel
                </Button>
              </DialogClose>
              <Button type="submit" disabled={pending}>
                Set final score
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Small ✕ on a manual adjustment chip. */
export function RemoveAdjustmentButton({ taskId, adjustmentId, label, action }: { taskId: number; adjustmentId: number; label: string; action: Action }) {
  const [state, submit, pending] = useActionState(action, {});
  return (
    <form action={submit} className="inline">
      <input type="hidden" name="taskId" value={taskId} />
      <input type="hidden" name="adjustmentId" value={adjustmentId} />
      <button type="submit" disabled={pending} aria-label={`Remove adjustment ${label}`} title={state.error ?? "Remove"} className="ml-0.5 rounded p-0.5 text-ink-3 hover:bg-sunken hover:text-ink">
        <X className="size-3" aria-hidden />
      </button>
    </form>
  );
}

/** Re-apply the task's late-penalty rule to every saved grade. */
export function RecomputeButton({ taskId, action }: { taskId: number; action: Action }) {
  const [state, submit, pending] = useActionState(action, {});
  return (
    <form action={submit} className="flex items-center gap-2">
      <input type="hidden" name="taskId" value={taskId} />
      {state.error && (
        <span role="alert" className="text-xs text-danger">
          {state.error}
        </span>
      )}
      <Button type="submit" size="sm" variant="outline" disabled={pending}>
        <Calculator aria-hidden /> {pending ? "Recomputing…" : "Recompute late penalties"}
      </Button>
    </form>
  );
}
