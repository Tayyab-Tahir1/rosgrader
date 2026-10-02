"use client";

import { FlaskConical, RotateCw, Send } from "lucide-react";
import { useActionState, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/native-select";

export interface PublishState {
  error?: string;
  result?: {
    mode: "apply" | "dry_run";
    sent: number;
    failed: number;
    dryRun: number;
    skipped: number;
    /** The run stopped early: the reviewing admin changed in the middle of it. */
    stopped?: string;
    failures: { name: string; error: string }[];
  };
}

type Action = (prev: PublishState, fd: FormData) => Promise<PublishState>;

const WORKFLOW_LABEL: Record<string, string> = {
  "": "Leave unchanged",
  readyforreview: "Ready for review",
  inreview: "In review",
  readyforrelease: "Ready for release",
  released: "Released to students",
};

function Result({ state }: { state: PublishState }) {
  if (state.error) {
    return (
      <p role="alert" className="text-[0.8125rem] text-danger">
        {state.error}
      </p>
    );
  }
  const r = state.result;
  if (!r) return null;
  return (
    <div role="status" data-testid="publish-result" className="grid gap-1 text-[0.8125rem]">
      <p>
        {r.mode === "dry_run" ? (
          <>
            Dry run: <strong>{r.dryRun}</strong> grade{r.dryRun === 1 ? "" : "s"} recorded as &ldquo;would send&rdquo; — nothing was sent to Moodle.
          </>
        ) : (
          <>
            Sent <strong>{r.sent}</strong>
            {r.failed > 0 && (
              <>
                {" "}
                · <strong className="text-danger">{r.failed} failed</strong>
              </>
            )}
            {r.skipped > 0 && <span className="text-ink-3"> · {r.skipped} skipped</span>}
          </>
        )}
      </p>
      {r.stopped && (
        <p role="alert" data-testid="publish-stopped" className="text-xs text-danger">
          Stopped early: {r.stopped} The remaining students were not sent.
        </p>
      )}
      {r.failures.length > 0 && (
        <ul className="text-xs text-danger">
          {r.failures.map((f) => (
            <li key={f.name}>
              {f.name}: {f.error}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Apply (live) or Dry run (safe mode) for the whole task; the live Apply asks for one more confirmation. */
export function PublishApply({
  taskId,
  mode,
  sendable,
  adjust,
  workflow,
  disabled,
  action,
}: {
  taskId: number;
  mode: "apply" | "dry_run";
  sendable: number;
  adjust: boolean;
  /** The assignment uses marking workflow: offer the state to set. */
  workflow: boolean;
  disabled: boolean;
  action: Action;
}) {
  const [state, run, pending] = useActionState(action, {});
  const [open, setOpen] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const fields = (
    <>
      <input type="hidden" name="taskId" value={taskId} />
      <input type="hidden" name="adjust" value={adjust ? "1" : "0"} />
    </>
  );
  const workflowSelect = workflow && (
    <label className="flex items-center gap-2 text-xs text-ink-2">
      Marking workflow state
      <NativeSelect name="workflowState" defaultValue="" className="h-7 w-auto py-0 text-xs" aria-label="Marking workflow state">
        {Object.entries(WORKFLOW_LABEL).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </NativeSelect>
    </label>
  );
  return (
    <div className="grid gap-2">
      <form ref={formRef} action={run} className="flex flex-wrap items-center gap-3">
        {fields}
        {workflowSelect}
        {mode === "dry_run" ? (
          <Button type="submit" variant="outline" disabled={disabled || pending || sendable === 0} data-testid="publish-dry-run">
            <FlaskConical aria-hidden /> Dry run ({sendable})
          </Button>
        ) : (
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
              <Button type="button" disabled={disabled || pending || sendable === 0} data-testid="publish-apply">
                <Send aria-hidden /> Publish to Moodle ({sendable})
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Publish {sendable} grade{sendable === 1 ? "" : "s"} to Moodle?</DialogTitle>
                <DialogDescription>
                  Each student&apos;s final score and comment are saved in the Moodle assignment with your Moodle account. Students already published and unchanged are skipped.
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <DialogClose asChild>
                  <Button type="button" variant="outline">
                    Cancel
                  </Button>
                </DialogClose>
                {/* the dialog renders in a portal, outside the form: submit it explicitly */}
                <Button
                  type="button"
                  disabled={pending}
                  data-testid="publish-confirm"
                  onClick={() => {
                    setOpen(false);
                    formRef.current?.requestSubmit();
                  }}
                >
                  Publish
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
      </form>
      <Result state={state} />
    </div>
  );
}

/** Retry one student whose last attempt failed. */
export function PublishRetry({ taskId, studentId, adjust, action }: { taskId: number; studentId: number; adjust: boolean; action: Action }) {
  const [state, run, pending] = useActionState(action, {});
  return (
    <form action={run} className="inline-flex items-center gap-2">
      <input type="hidden" name="taskId" value={taskId} />
      <input type="hidden" name="studentId" value={studentId} />
      <input type="hidden" name="adjust" value={adjust ? "1" : "0"} />
      <Button type="submit" size="xs" variant="outline" disabled={pending}>
        <RotateCw aria-hidden /> Retry
      </Button>
      {state.error && <span className="text-xs text-danger">{state.error}</span>}
    </form>
  );
}
