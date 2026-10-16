"use client";

import { History, UserCheck } from "lucide-react";
import { useActionState, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { suggestGraders } from "@/lib/allocation/distribute";
import { cn } from "@/lib/utils";
import type { BoardGraderView, ReassignState, StudentRotation } from "./types";
import { rotationPhrase, rotationSentence } from "@/lib/allocation/rotation-level";

export interface ReassignTarget {
  studentId: number;
  name: string;
  currentGraderId: number | null;
  droppedBy: number | null;
  rotation: StudentRotation;
}

/**
 * Reassign one student (from the Unassigned pool or another grader). Graders below their fair share are listed
 * first ("can take N"); picking someone who graded the student before needs an explicit confirmation.
 */
export function ReassignDialog({
  taskId,
  target,
  graders,
  action,
  onClose,
}: {
  taskId: number;
  target: ReassignTarget | null;
  graders: BoardGraderView[];
  action: (prev: ReassignState, fd: FormData) => Promise<ReassignState>;
  onClose: () => void;
}) {
  const [state, submit, pending] = useActionState(action, {});
  const suggestions = useMemo(() => {
    if (!target) return [];
    const prior = new Map(Object.entries(target.rotation.pairs).map(([g, n]) => [Number(g), n]));
    return suggestGraders(graders, { prior, forbidden: target.droppedBy ? [target.droppedBy] : [] }).filter((s) => s.graderId !== target.currentGraderId);
  }, [target, graders]);
  const [chosen, setChosen] = useState<number | null>(suggestions[0]?.graderId ?? null);
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    if (state.ok) onClose();
  }, [state.ok, onClose]);
  const byId = new Map(graders.map((g) => [g.id, g]));
  const pick = suggestions.find((s) => s.graderId === chosen);

  return (
    <Dialog open={target !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg" data-testid="reassign-dialog">
        {target && (
          <form action={submit} className="grid gap-4">
            <input type="hidden" name="taskId" value={taskId} />
            <input type="hidden" name="studentId" value={target.studentId} />
            <input type="hidden" name="graderId" value={chosen ?? ""} />
            <input type="hidden" name="confirmRotation" value={confirm ? "1" : "0"} />
            <DialogHeader>
              <DialogTitle>Assign {target.name}</DialogTitle>
              <DialogDescription>Graders below their fair share come first. You can also take the student yourself.</DialogDescription>
            </DialogHeader>
            <div role="radiogroup" aria-label="Grader" className="grid max-h-72 gap-1 overflow-y-auto">
              {suggestions.map((s) => {
                const g = byId.get(s.graderId)!;
                const label = target.rotation.labels[s.graderId];
                return (
                  <button
                    key={s.graderId}
                    type="button"
                    role="radio"
                    aria-checked={chosen === s.graderId}
                    disabled={s.forbidden}
                    onClick={() => {
                      setChosen(s.graderId);
                      setConfirm(false);
                    }}
                    className={cn(
                      "flex items-center justify-between gap-2 rounded-[var(--p-radius-2)] border px-3 py-2 text-left text-[0.8125rem] transition-colors",
                      chosen === s.graderId ? "border-accent bg-accent-soft/60" : "border-rule hover:bg-sunken",
                      s.level !== null && "border-l-4 border-l-rotation-bar",
                      s.forbidden && "opacity-50",
                    )}
                  >
                    <span>
                      <span className="font-medium">{g.name}</span>
                      {g.isMe && <span className="text-ink-3"> (you)</span>}
                      <span className="block text-xs text-ink-2">
                        {s.load} of fair {s.target}
                        {s.canTake > 0 ? <span className="font-medium text-pass"> · can take {s.canTake}</span> : s.load > s.target ? ` · ${s.load - s.target} over` : " · at fair share"}
                        {s.forbidden && " · dropped this student"}
                      </span>
                    </span>
                    {label && (
                      <span className="inline-flex items-center gap-1 text-xs text-rotation">
                        <History className="size-3.5" aria-hidden /> {target.rotation.assigned[s.graderId] ? "assigned" : "graded"} in {label}
                        {s.distance !== null && ` · ${rotationPhrase(s.distance)}`}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            {pick && pick.level === "light" && (
              <p className="rounded-[var(--p-radius-2)] bg-sunken p-2.5 text-[0.8125rem] text-ink-2" data-testid="rotation-light-note">
                {rotationSentence(target.name, byId.get(pick.graderId)?.name ?? "This grader", "3 tasks ago", target.rotation.assigned[pick.graderId] ?? false)} — fine to assign, no
                confirmation needed.
              </p>
            )}
            {pick && pick.confirm && (
              <label className="flex items-start gap-2 rounded-[var(--p-radius-2)] bg-rotation-row p-2.5 text-[0.8125rem]">
                <input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} className="mt-0.5 accent-[var(--accent)]" />
                <span>
                  {rotationSentence(target.name, byId.get(pick.graderId)?.name ?? "This grader", rotationPhrase(pick.distance!), target.rotation.assigned[pick.graderId] ?? false)}
                  {target.rotation.assigned[pick.graderId] ? ` — ${target.rotation.labels[pick.graderId]}` : ` (${target.rotation.labels[pick.graderId]})`}. Assign anyway.
                </span>
              </label>
            )}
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
              <Button type="submit" disabled={!pick || pending || (pick.confirm && !confirm)}>
                <UserCheck aria-hidden /> {pending ? "Assigning…" : `Assign to ${pick ? byId.get(pick.graderId)?.name : "…"}`}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
