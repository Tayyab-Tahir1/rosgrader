"use client";

import { CheckCheck } from "lucide-react";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

export interface ApproveAllView {
  taskId: number;
  taskTitle: string;
  approvable: number;
  held: { name: string; code: string | null; reasons: string[] }[];
}

/** "Approve all" for one task: shows what will be approved and which grades must be approved one by one. */
export function ApproveAllDialog({ view, action }: { view: ApproveAllView; action: (taskId: number) => Promise<{ ok?: true; error?: string; message?: string }> }) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [result, setResult] = useState<{ error?: string; message?: string } | null>(null);
  const confirm = () =>
    start(async () => {
      const r = await action(view.taskId);
      setResult(r);
      if (r.ok) setOpen(false);
    });
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) setResult(null);
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm" data-testid="approve-all-open" disabled={view.approvable === 0 && view.held.length === 0}>
          <CheckCheck aria-hidden /> Approve all…
        </Button>
      </DialogTrigger>
      <DialogContent data-testid="approve-all-dialog" className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Approve all submitted grades of {view.taskTitle}?</DialogTitle>
          <DialogDescription>
            <span data-testid="approve-all-count">
              {view.approvable} submitted grade{view.approvable === 1 ? "" : "s"} will be approved.
            </span>{" "}
            Grades changed after approval and returned ones are not part of this.
          </DialogDescription>
        </DialogHeader>
        {view.held.length > 0 && (
          <div className="grid gap-1.5 text-[0.8125rem]" data-testid="approve-all-held">
            <p className="font-medium">
              {view.held.length} will <em>not</em> be approved — they need a look, approve them one by one:
            </p>
            <ul className="grid max-h-48 gap-1 overflow-auto rounded-[var(--p-radius-2)] bg-sunken p-2">
              {view.held.map((h) => (
                <li key={`${h.code}-${h.name}`} className="flex flex-wrap justify-between gap-x-3">
                  <span>
                    {h.name} <span className="font-mono text-xs text-ink-3">{h.code ?? ""}</span>
                  </span>
                  <span className="text-xs text-warn">{h.reasons.join(" · ")}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {result?.error && (
          <p role="alert" className="text-[0.8125rem] text-danger">
            {result.error}
          </p>
        )}
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">Cancel</Button>
          </DialogClose>
          <Button onClick={confirm} disabled={pending || view.approvable === 0} data-testid="approve-all-confirm">
            Approve {view.approvable}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
