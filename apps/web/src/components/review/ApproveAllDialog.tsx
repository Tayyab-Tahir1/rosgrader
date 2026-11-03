"use client";

import { CheckCheck } from "lucide-react";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

export interface ApproveAllView {
  taskId: number;
  taskTitle: string;
  /** Exactly the grades this dialog says it will approve: the server approves these and nothing else. */
  shown: { gradeId: number; final: number; feedbackHash: string }[];
  held: { name: string; code: string | null; reasons: string[]; olderSheetOnly?: boolean }[];
  /** S51: held grades whose only reason is an older sheet version — the reviewer may approve them on that version too. */
  olderSheet?: { gradeId: number; final: number; feedbackHash: string }[];
}

type ApproveAllAction = (taskId: number, shown: ApproveAllView["shown"], acceptOlderSheet: boolean) => Promise<{ ok?: true; error?: string; message?: string }>;

/** "Approve all" for one task: shows what will be approved and which grades must be approved one by one. */
export function ApproveAllDialog({ view, action }: { view: ApproveAllView; action: ApproveAllAction }) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [result, setResult] = useState<{ error?: string; message?: string } | null>(null);
  const [keepOlder, setKeepOlder] = useState(false);
  const older = view.olderSheet ?? [];
  const list = keepOlder ? [...view.shown, ...older] : view.shown;
  const held = keepOlder ? view.held.filter((h) => !h.olderSheetOnly) : view.held;
  const confirm = () =>
    start(async () => {
      const r = await action(view.taskId, list, keepOlder && older.length > 0);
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
        <Button size="sm" data-testid="approve-all-open" disabled={view.shown.length === 0 && view.held.length === 0}>
          <CheckCheck aria-hidden /> Approve all…
        </Button>
      </DialogTrigger>
      <DialogContent data-testid="approve-all-dialog" className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Approve all submitted grades of {view.taskTitle}?</DialogTitle>
          <DialogDescription>
            <span data-testid="approve-all-count">
              {list.length} submitted grade{list.length === 1 ? "" : "s"} will be approved.
            </span>{" "}
            Grades changed after approval and returned ones are not part of this.
          </DialogDescription>
        </DialogHeader>
        {older.length > 0 && (
          <label className="flex items-start gap-2 text-[0.8125rem]" data-testid="approve-all-older">
            <input type="checkbox" className="mt-0.5" checked={keepOlder} onChange={(e) => setKeepOlder(e.target.checked)} />
            <span>
              Also approve the {older.length} grade{older.length === 1 ? "" : "s"} made with an older sheet version, keeping each on its version
              <span className="block text-xs text-ink-2">For a sheet change that doesn&apos;t affect them (fixed typos, say). They can then be published as they are.</span>
            </span>
          </label>
        )}
        {held.length > 0 && (
          <div className="grid gap-1.5 text-[0.8125rem]" data-testid="approve-all-held">
            <p className="font-medium">
              {held.length} will <em>not</em> be approved — they need a look, approve them one by one:
            </p>
            <ul className="grid max-h-48 gap-1 overflow-auto rounded-[var(--p-radius-2)] bg-sunken p-2">
              {held.map((h) => (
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
          <Button onClick={confirm} disabled={pending || list.length === 0} data-testid="approve-all-confirm">
            Approve {list.length}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
