"use client";

import { UserPlus } from "lucide-react";
import { useState } from "react";
import { ReassignDialog, type ReassignTarget } from "@/components/allocation/ReassignDialog";
import type { BoardGraderView, ReassignState } from "@/components/allocation/types";
import { Button } from "@/components/ui/button";

/** "Assign to…" for one student: the allocation board's dialog (fair-share suggestions, rotation confirmation). */
export function AssignButton({
  taskId,
  target,
  graders,
  action,
}: {
  taskId: number;
  target: ReassignTarget;
  graders: BoardGraderView[];
  action: (prev: ReassignState, fd: FormData) => Promise<ReassignState>;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="xs" variant="ghost" aria-label={`Assign ${target.name}`} onClick={() => setOpen(true)}>
        <UserPlus aria-hidden /> Assign to…
      </Button>
      {open && <ReassignDialog taskId={taskId} target={target} graders={graders} action={action} onClose={() => setOpen(false)} />}
    </>
  );
}
