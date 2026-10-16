"use client";

import { History } from "lucide-react";
import { useFormStatus } from "react-dom";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { rotationSentence } from "@/lib/allocation/rotation-level";

export interface RotationConfirmRow {
  studentId: number;
  name: string;
  mine: { taskTitle: string; points: string; gradedAt: string | null; assigned?: boolean }[];
  /** S46: the closest pair is an earlier allocation not graded yet. */
  rotationAssigned?: boolean;
}

function ConfirmButton() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" disabled={pending} autoFocus>
      {pending ? "Opening…" : "Open anyway"}
    </Button>
  );
}

/**
 * Asked before the review workspace loads (and before any analysis runs) when the grader graded (or, S46, holds)
 * this student on an earlier task. Confirming records `overrideConfirmed` on the allocation, then opens the student.
 */
export function RotationConfirmDialog({
  taskId,
  row,
  action,
  onClose,
}: {
  taskId: number;
  row: RotationConfirmRow | null;
  action: (formData: FormData) => Promise<void>;
  onClose: () => void;
}) {
  return (
    <Dialog open={row !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent data-testid="rotation-confirm">
        {row && (
          <form action={action} className="grid gap-4">
            <input type="hidden" name="taskId" value={taskId} />
            <input type="hidden" name="studentId" value={row.studentId} />
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <History className="size-4 text-rotation" aria-hidden /> {rotationSentence(row.name, null, "before", row.rotationAssigned ?? false)}
              </DialogTitle>
              <DialogDescription>
                Graders rotate so every student gets fresh eyes. You can still grade this student — or drop them from your list so an
                admin reassigns them.
              </DialogDescription>
            </DialogHeader>
            <ul className="grid gap-1 text-[0.8125rem]">
              {row.mine.map((m) => (
                <li key={m.taskTitle} className="flex justify-between rounded-[var(--p-radius-1)] bg-rotation-bg/60 px-2.5 py-1.5">
                  <span className="font-medium">{m.taskTitle}</span>
                  <span className="font-mono text-xs text-ink-2">{m.assigned ? "assigned · not graded yet" : `${m.points} pts · ${m.gradedAt ?? "—"}`}</span>
                </li>
              ))}
            </ul>
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  Back to queue
                </Button>
              </DialogClose>
              <ConfirmButton />
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
