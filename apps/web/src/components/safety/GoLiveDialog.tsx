"use client";

import { Radio } from "lucide-react";
import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export interface GoLiveState {
  error?: string;
}

/** Switching to live: counts of what exists from testing, typed confirmation, discard-test-grades (ticked by default). */
export function GoLiveDialog({
  testGrades,
  testAdjustments,
  queuedMails,
  suppressedMails,
  action,
}: {
  testGrades: number;
  testAdjustments: number;
  queuedMails: number;
  suppressedMails: number;
  action: (prev: GoLiveState, fd: FormData) => Promise<GoLiveState>;
}) {
  const [open, setOpen] = useState(false);
  const [state, run, pending] = useActionState(action, {});
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="destructive">
          <Radio aria-hidden /> Go live…
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form action={run} className="grid gap-4" data-testid="go-live-dialog">
          <DialogHeader>
            <DialogTitle>Go live</DialogTitle>
            <DialogDescription>
              From now on grades can be published to Moodle, rows go to the real Google responses sheets and emails reach everyone they are addressed to.
            </DialogDescription>
          </DialogHeader>
          <dl className="grid gap-1 text-[0.8125rem]">
            <div className="flex justify-between gap-4">
              <dt className="text-ink-2">Test grades (saved in safe mode)</dt>
              <dd className="font-mono" data-testid="live-test-grades">
                {testGrades}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-ink-2">Test adjustments &amp; overrides</dt>
              <dd className="font-mono" data-testid="live-test-adjustments">
                {testAdjustments}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-ink-2">Queued emails (will be suppressed, not sent)</dt>
              <dd className="font-mono" data-testid="live-queued-mails">
                {queuedMails}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-ink-2">Suppressed emails (never sent)</dt>
              <dd className="font-mono" data-testid="live-suppressed-mails">
                {suppressedMails}
              </dd>
            </div>
          </dl>
          <label className="flex items-start gap-2 text-[0.8125rem]">
            <input type="checkbox" name="discard" defaultChecked className="mt-0.5 accent-[var(--accent)]" />
            <span>
              Discard all test grades, adjustments and overrides
              <span className="block text-xs text-ink-3">Recommended. They are removed (kept in the audit trail), so those students are graded again for real; a real grade a test resubmission replaced comes back. Test data is never published or counted either way.</span>
            </span>
          </label>
          <div className="grid gap-1.5">
            <Label htmlFor="confirm">Type LIVE to confirm</Label>
            <Input id="confirm" name="confirm" autoComplete="off" required aria-describedby="confirm-help" />
            <p id="confirm-help" className="text-xs text-ink-3">The switch is audited. Going back to safe mode is one click.</p>
          </div>
          {state.error && (
            <p role="alert" className="text-[0.8125rem] text-danger">
              {state.error}
            </p>
          )}
          <DialogFooter>
            <Button type="submit" variant="destructive" disabled={pending}>
              Go live
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
