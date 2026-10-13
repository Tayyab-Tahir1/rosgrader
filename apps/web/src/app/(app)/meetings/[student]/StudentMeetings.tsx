"use client";

import { Pencil, Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { StatusChip } from "@/components/status/StatusChip";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FileIcon, fileSize, type MeetingDraft, MeetingForm, type TaskOption } from "./MeetingForm";

export interface MeetingItem extends MeetingDraft {
  dayLabel: string;
  week: string;
  taskTitle: string | null;
  graderName: string;
  /** "edited 2 d ago by Admin" or null when never changed. */
  edited: string | null;
  canEdit: boolean;
}

function DeleteDialog({ studentId, meeting, onClose, onDeleted }: { studentId: number; meeting: MeetingItem | null; onClose: () => void; onDeleted: () => void }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const remove = async () => {
    if (!meeting) return;
    setPending(true);
    setError(null);
    try {
      const response = await fetch(`/meetings/${studentId}/entries/${meeting.id}`, { method: "DELETE" });
      const result = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) return setError(result.error ?? "The meeting could not be deleted.");
      router.refresh();
      onDeleted();
    } catch {
      setError("The meeting could not be deleted: no connection to ROSGrader.");
    } finally {
      setPending(false);
    }
  };
  return (
    <Dialog open={meeting !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        {meeting && (
          <>
            <DialogHeader>
              <DialogTitle>Delete the meeting of {meeting.dayLabel}?</DialogTitle>
              <DialogDescription>
                Its comments and {meeting.files.length} attachment{meeting.files.length === 1 ? "" : "s"} are removed. The audit log keeps a copy of the
                comments.
              </DialogDescription>
            </DialogHeader>
            {error && (
              <p role="alert" className="text-[0.8125rem] text-danger">
                {error}
              </p>
            )}
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline">
                  Keep
                </Button>
              </DialogClose>
              <Button type="button" variant="destructive" onClick={remove} disabled={pending}>
                {pending ? "Deleting…" : "Delete meeting"}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** The form to log a meeting and the student's meetings, newest first, each editable by its TA or an admin. */
export function StudentMeetings({
  studentId,
  studentName,
  meetings,
  tasks,
  today,
  writable,
  openNew,
}: {
  studentId: number;
  studentName: string;
  meetings: MeetingItem[];
  tasks: TaskOption[];
  today: string;
  writable: boolean;
  openNew: boolean;
}) {
  const [adding, setAdding] = useState(openNew && writable);
  const [editing, setEditing] = useState<number | null>(null);
  const [deleting, setDeleting] = useState<MeetingItem | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const done = (message: string) => {
    setAdding(false);
    setEditing(null);
    setStatus(message);
  };

  return (
    <div className="grid gap-4 px-5 py-4">
      <p role="status" className="min-h-5 text-[0.8125rem] text-pass" data-testid="meeting-status">
        {status}
      </p>
      {writable &&
        (adding ? (
          <section aria-labelledby="new-meeting" className="max-w-3xl rounded-[var(--panel-radius)] border border-rule bg-surface p-5">
            <h2 id="new-meeting" className="mb-4 text-base font-semibold">
              Log a meeting
            </h2>
            <MeetingForm studentId={studentId} studentName={studentName} tasks={tasks} today={today} onDone={done} onCancel={() => setAdding(false)} />
          </section>
        ) : (
          <div>
            <Button
              onClick={() => {
                setStatus(null);
                setAdding(true);
              }}
            >
              <Plus aria-hidden /> Log a meeting
            </Button>
          </div>
        ))}

      <section aria-labelledby="meeting-log" className="grid max-w-3xl gap-3">
        <h2 id="meeting-log" className="text-base font-semibold">
          Meetings <span className="font-mono text-[0.8125rem] font-normal text-ink-3">{meetings.length}</span>
        </h2>
        {meetings.length === 0 && <p className="text-[0.8125rem] text-ink-2">No meetings logged yet.</p>}
        <ol className="grid gap-3">
          {meetings.map((m) => (
            <li key={m.id} className="rounded-[var(--panel-radius)] border border-rule bg-surface" data-testid="meeting-entry">
              {editing === m.id ? (
                <div className="p-5">
                  <MeetingForm studentId={studentId} studentName={studentName} tasks={tasks} today={today} initial={m} onDone={done} onCancel={() => setEditing(null)} />
                </div>
              ) : (
                <article className="grid gap-3 p-4">
                  <header className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                    <h3 className="font-mono text-[0.8125rem] font-medium">
                      {m.dayLabel} <span className="text-ink-3">· {m.week}</span>
                    </h3>
                    <StatusChip status={m.attended ? "pass" : "missing"} label={m.attended ? "Attended" : "Absent"} />
                    <span className="text-[0.8125rem] text-ink-2">{m.taskTitle ?? "General / other"}</span>
                    {m.attended && (
                      <span className="font-mono text-[0.8125rem]" aria-label={m.score === null ? "Not rated" : `Score ${m.score} of 10`}>
                        {m.score === null ? <span className="text-ink-3">not rated</span> : <>{m.score}<span className="text-ink-3">/10</span></>}
                      </span>
                    )}
                    {m.canEdit && writable && (
                      <span className="ml-auto inline-flex gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setStatus(null);
                            setEditing(m.id);
                          }}
                          aria-label={`Edit the meeting of ${m.dayLabel}`}
                        >
                          <Pencil aria-hidden /> Edit
                        </Button>
                        <Button variant="ghost" size="sm" className="text-danger" onClick={() => setDeleting(m)} aria-label={`Delete the meeting of ${m.dayLabel}`}>
                          <Trash2 aria-hidden /> Delete
                        </Button>
                      </span>
                    )}
                  </header>
                  {m.notes.map((n, i) => (
                    <p key={i} className="max-w-[72ch] text-[0.8125rem] whitespace-pre-wrap">
                      {n}
                    </p>
                  ))}
                  {m.files.length > 0 && (
                    <ul className="flex flex-wrap gap-2" aria-label="Attachments">
                      {m.files.map((f) => (
                        <li key={f.id}>
                          <a
                            href={`/meetings/${studentId}/files/${f.id}`}
                            target={f.mime === "application/pdf" ? undefined : "_blank"}
                            rel="noreferrer"
                            className="inline-flex h-7 items-center gap-1.5 rounded-[var(--p-radius-1)] border border-rule px-2 text-xs hover:bg-sunken"
                          >
                            <FileIcon mime={f.mime} /> <span className="max-w-56 truncate">{f.name}</span> <span className="font-mono text-ink-3">{fileSize(f.bytes)}</span>
                          </a>
                        </li>
                      ))}
                    </ul>
                  )}
                  <footer className="text-xs text-ink-3">
                    by {m.graderName}
                    {m.edited && ` · ${m.edited}`}
                  </footer>
                </article>
              )}
            </li>
          ))}
        </ol>
      </section>
      <DeleteDialog
        studentId={studentId}
        meeting={deleting}
        onClose={() => setDeleting(null)}
        onDeleted={() => {
          setDeleting(null);
          setStatus("Meeting deleted.");
        }}
      />
    </div>
  );
}
