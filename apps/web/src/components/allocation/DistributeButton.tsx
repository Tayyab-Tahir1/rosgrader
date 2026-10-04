"use client";

import { History, Shuffle } from "lucide-react";
import { startTransition, useActionState, useState } from "react";
import { Table, Td, Th } from "@/components/data/DataTable";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import type { PreviewState } from "./types";
import { repeatSummary } from "@/lib/allocation/rotation-level";

const TITLES = {
  distribute: "Distribute",
  distribute_new: "Distribute new",
  rebalance: "Rebalance dropped",
} as const;

const EXPLAIN = {
  distribute: "Every eligible student is split evenly across all active users (admins included), avoiding repeat grader–student pairs.",
  distribute_new: "Only students who became eligible since the last split (late work, expired extensions) are assigned, topping up whoever is below their fair share.",
  rebalance: "Dropped students go to the graders below their fair share — never back to the grader who dropped them.",
} as const;

/** Distribute / Distribute new / Rebalance dropped: preview first (who gets whom, counts per person), then apply. */
export function DistributeButton({
  taskId,
  kind,
  count,
  disabled,
  previewAction,
  applyAction,
  variant = "default",
}: {
  taskId: number;
  kind: keyof typeof TITLES;
  count: number;
  disabled?: boolean;
  previewAction: (prev: PreviewState, fd: FormData) => Promise<PreviewState>;
  applyAction: (prev: PreviewState, fd: FormData) => Promise<PreviewState>;
  variant?: "default" | "outline";
}) {
  const [open, setOpen] = useState(false);
  const [preview, runPreview, previewing] = useActionState(previewAction, {});
  const [applied, runApply, applying] = useActionState(async (prev: PreviewState, fd: FormData) => {
    const result = await applyAction(prev, fd);
    if (result.applied) setOpen(false);
    return result;
  }, {});
  const start = () => {
    setOpen(true);
    const fd = new FormData();
    fd.set("taskId", String(taskId));
    fd.set("kind", kind);
    startTransition(() => runPreview(fd));
  };
  const p = preview.preview?.kind === kind ? preview.preview : undefined;
  return (
    <>
      <Button variant={variant} size="sm" onClick={start} disabled={disabled || count === 0} data-testid={`action-${kind}`}>
        <Shuffle aria-hidden /> {TITLES[kind]}
        <span className="font-mono text-xs opacity-80">{count}</span>
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-2xl" data-testid="distribution-preview">
          <DialogHeader>
            <DialogTitle>{TITLES[kind]} · preview</DialogTitle>
            <DialogDescription>{EXPLAIN[kind]} Nothing changes until you apply.</DialogDescription>
          </DialogHeader>
          {previewing && !p && <p className="text-[0.8125rem] text-ink-2">Working out a fair split…</p>}
          {(preview.error || applied.error) && (
            <p role="alert" className="text-[0.8125rem] text-danger">
              {applied.error ?? preview.error}
            </p>
          )}
          {p && (
            <div className="grid gap-4">
              <div>
                <p className="text-[0.8125rem]">
                  Loads after applying: <strong className="font-mono" data-testid="preview-summary">{p.summary}</strong>
                  {p.extras.length > 0 && <span className="text-ink-2"> · +1 this time: {p.extras.join(", ")}</span>}
                </p>
                <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="Students per person">
                  {p.graders.map((g) => (
                    <li key={g.id} className="rounded-[var(--p-radius-1)] border border-rule bg-surface px-2 py-1 text-xs">
                      <span className="font-medium">{g.name}</span>{" "}
                      <span className="font-mono text-ink-2 tabular-nums">
                        {g.before} → {g.after}
                      </span>
                      <span className="text-ink-3"> / fair {g.target}</span>
                    </li>
                  ))}
                </ul>
              </div>
              <p
                className={cn("flex items-center gap-1.5 text-[0.8125rem]", p.repeatsByLevel.strong > 0 ? "text-fail" : p.repeats > 0 ? "text-rotation" : "text-ink-2")}
                data-testid="preview-repeats"
              >
                <History className="size-4" aria-hidden />
                {repeatSummary(p.repeatsByLevel)}
              </p>
              {p.unassigned.length > 0 && (
                <p className="text-[0.8125rem] text-warn">Could not place: {p.unassigned.join(", ")} (no allowed grader).</p>
              )}
              <div className="max-h-64 overflow-y-auto rounded-[var(--panel-radius)] border border-rule">
                <Table aria-label="Planned assignments">
                  <thead>
                    <tr>
                      <Th>Student</Th>
                      <Th>Goes to</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {p.assignments.map((a) => (
                      <tr key={a.student} className={a.repeat ? "bg-rotation-row" : undefined}>
                        <Td className="font-medium">{a.student}</Td>
                        <Td>
                          {a.grader}
                          {a.level && (
                            <span className={cn("ml-2 text-xs", a.level === "strong" ? "text-fail" : a.level === "medium" ? "text-rotation" : "text-ink-3")}>
                              {a.level} repeat
                            </span>
                          )}
                        </Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </div>
            </div>
          )}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </DialogClose>
            <form action={runApply}>
              <input type="hidden" name="taskId" value={taskId} />
              <input type="hidden" name="kind" value={kind} />
              <input type="hidden" name="fingerprint" value={p?.fingerprint ?? ""} />
              <Button type="submit" disabled={!p || p.assignments.length === 0 || applying}>
                {applying ? "Applying…" : `Apply · assign ${p?.assignments.length ?? 0}`}
              </Button>
            </form>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
