"use client";

import { Plus, RefreshCw } from "lucide-react";
import { useActionState, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

export interface CourseOptionView {
  moodleCourseId: number;
  name: string;
  term: string | null;
  localCourseId: number | null;
  localStatus: "active" | "archived" | null;
}

type State = { ok?: string; error?: string; options?: CourseOptionView[] };

function Message({ state }: { state: State }) {
  if (state.error)
    return (
      <p role="alert" className="text-xs text-danger">
        {state.error}
      </p>
    );
  if (state.ok)
    return (
      <p role="status" className="text-xs text-pass">
        {state.ok}
      </p>
    );
  return null;
}

/** "Sync now" for one course, with the admin's own Moodle token. */
export function SyncButton({ courseId, action, disabled }: { courseId: number; action: (p: State, fd: FormData) => Promise<State>; disabled?: boolean }) {
  const [state, run, pending] = useActionState(action, {});
  return (
    <form action={run} className="flex flex-col items-end gap-1">
      <input type="hidden" name="courseId" value={courseId} />
      <Button type="submit" size="xs" variant="outline" disabled={disabled || pending}>
        <RefreshCw aria-hidden className={pending ? "animate-spin" : undefined} /> {pending ? "Syncing…" : "Sync now"}
      </Button>
      <Message state={state} />
    </form>
  );
}

/** Add (or refresh) a course from the admin's Moodle course list. */
export function AddCourseDialog({
  listAction,
  addAction,
}: {
  listAction: () => Promise<State>;
  addAction: (p: State, fd: FormData) => Promise<State>;
}) {
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<State>({});
  const [loading, startLoading] = useTransition();
  const [added, add, adding] = useActionState(addAction, {});
  const load = () => {
    setOpen(true);
    startLoading(async () => setList(await listAction()));
  };
  return (
    <>
      <Button size="sm" onClick={load}>
        <Plus aria-hidden /> Add a course from Moodle
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Add a course from Moodle</DialogTitle>
            <DialogDescription>Imports its assignments as tasks, the roster and submissions. Re-adding refreshes it; mappings stay.</DialogDescription>
          </DialogHeader>
          {loading && <p className="text-[0.8125rem] text-ink-2">Asking Moodle for your courses…</p>}
          <Message state={list} />
          {list.options && (
            <ul className="grid max-h-72 gap-1 overflow-y-auto">
              {list.options.map((c) => (
                <li key={c.moodleCourseId} className="flex items-center justify-between gap-2 rounded-[var(--p-radius-2)] border border-rule px-3 py-2">
                  <span className="text-[0.8125rem]">
                    <span className="font-medium">{c.name}</span>
                    <span className="block text-xs text-ink-3">
                      Moodle #{c.moodleCourseId}
                      {c.term && ` · ${c.term}`}
                      {c.localStatus && ` · already added (${c.localStatus})`}
                    </span>
                  </span>
                  <form action={add}>
                    <input type="hidden" name="moodleCourseId" value={c.moodleCourseId} />
                    <Button type="submit" size="xs" variant={c.localCourseId ? "outline" : "default"} disabled={adding || c.localStatus === "archived"}>
                      {c.localCourseId ? "Refresh" : "Add"}
                    </Button>
                  </form>
                </li>
              ))}
            </ul>
          )}
          <Message state={added} />
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Close</Button>
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
