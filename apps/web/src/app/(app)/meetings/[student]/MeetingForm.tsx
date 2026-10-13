"use client";

import { FileText, ImageIcon, Paperclip, Plus, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

export interface TaskOption {
  id: number;
  title: string;
}

export interface FileView {
  id: number;
  name: string;
  mime: string;
  bytes: number;
}

export interface MeetingDraft {
  id: number;
  meetingDate: string;
  taskId: number | null;
  attended: boolean;
  score: number | null;
  notes: string[];
  files: FileView[];
}

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_FILES = 10;
const NOTE_MAX = 5000;
const NOTES_LIMIT = 20;
const TYPES = new Set(["image/png", "image/jpeg", "image/webp", "application/pdf"]);
const ACCEPT = "image/png,image/jpeg,image/webp,application/pdf";
const SCORES = Array.from({ length: 11 }, (_, i) => i);

export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function FileIcon({ mime }: { mime: string }) {
  const Icon = mime === "application/pdf" ? FileText : ImageIcon;
  return <Icon className="size-3.5 shrink-0 text-ink-3" aria-hidden />;
}

interface Note {
  key: number;
  text: string;
}

/**
 * Log a meeting, or change one: date, task, attended or absent, a 0–10 rating (attended only), any number of
 * comment boxes and image/PDF attachments. Posts multipart to the meeting routes, then refreshes the page.
 */
export function MeetingForm({
  studentId,
  studentName,
  tasks,
  today,
  initial,
  onDone,
  onCancel,
}: {
  studentId: number;
  studentName: string;
  tasks: TaskOption[];
  today: string;
  initial?: MeetingDraft;
  onDone: (message: string) => void;
  onCancel?: () => void;
}) {
  const router = useRouter();
  const id = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const nextKey = useRef(NOTES_LIMIT);
  const [date, setDate] = useState(initial?.meetingDate ?? today);
  const [taskId, setTaskId] = useState(initial?.taskId === null || initial === undefined ? "" : String(initial.taskId));
  const [attended, setAttended] = useState<boolean | null>(initial ? initial.attended : null);
  const [score, setScore] = useState<number | null>(initial?.score ?? null);
  const [notes, setNotes] = useState<Note[]>(() => (initial?.notes.length ? initial.notes : [""]).map((text, key) => ({ key, text })));
  const [kept, setKept] = useState<FileView[]>(initial?.files ?? []);
  const [added, setAdded] = useState<File[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const pickFiles = (list: FileList | null) => {
    const picked = [...(list ?? [])];
    if (fileInput.current) fileInput.current.value = "";
    const bad = picked.find((f) => !TYPES.has(f.type));
    const big = picked.find((f) => f.size > MAX_BYTES);
    if (bad) return setFileError(`${bad.name} is not a PNG, JPEG, WebP image or a PDF.`);
    if (big) return setFileError(`${big.name} is larger than 10 MB.`);
    if (kept.length + added.length + picked.length > MAX_FILES) return setFileError(`A meeting can have at most ${MAX_FILES} attachments.`);
    setFileError(null);
    setAdded([...added, ...picked]);
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (attended === null) return setError("Choose Attended or Absent.");
    setError(null);
    setPending(true);
    const body = new FormData();
    body.set("meetingDate", date);
    body.set("taskId", taskId);
    body.set("attended", attended ? "yes" : "no");
    body.set("score", attended && score !== null ? String(score) : "");
    for (const n of notes) body.append("note", n.text);
    for (const f of added) body.append("file", f, f.name);
    for (const f of initial?.files ?? []) if (!kept.some((k) => k.id === f.id)) body.append("removeFile", String(f.id));
    const url = initial ? `/meetings/${studentId}/entries/${initial.id}` : `/meetings/${studentId}/entries`;
    try {
      const response = await fetch(url, { method: "POST", body });
      const result = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        setError(result.error ?? "The meeting could not be saved. Try again.");
        return;
      }
      router.refresh();
      onDone(initial ? "Meeting updated." : "Meeting saved.");
    } catch {
      setError("The meeting could not be saved: no connection to ROSGrader.");
    } finally {
      setPending(false);
    }
  };

  return (
    <form onSubmit={submit} className="grid gap-5" aria-label={initial ? `Change the meeting with ${studentName}` : `Log a meeting with ${studentName}`} data-testid="meeting-form">
      <div className="flex flex-wrap gap-4">
        <div className="grid gap-1.5">
          <label htmlFor={`${id}-date`} className="text-[0.8125rem] font-medium">
            Date
          </label>
          <Input id={`${id}-date`} type="date" value={date} max={today} required onChange={(e) => setDate(e.target.value)} className="w-44" />
        </div>
        <div className="grid min-w-56 gap-1.5">
          <label htmlFor={`${id}-task`} className="text-[0.8125rem] font-medium">
            Task
          </label>
          <NativeSelect id={`${id}-task`} value={taskId} onChange={(e) => setTaskId(e.target.value)}>
            <option value="">General / other</option>
            {tasks.map((t) => (
              <option key={t.id} value={t.id}>
                {t.title}
              </option>
            ))}
          </NativeSelect>
        </div>
        <fieldset className="grid gap-1.5">
          <legend className="mb-1.5 text-[0.8125rem] font-medium">Attendance</legend>
          <div className="inline-flex rounded-[var(--control-radius)] border border-rule-strong p-0.5">
            {[
              { value: true, label: "Attended" },
              { value: false, label: "Absent" },
            ].map((o) => (
              <label
                key={o.label}
                className={cn(
                  "inline-flex h-8 cursor-pointer items-center rounded-[calc(var(--control-radius)-2px)] px-3 text-[0.8125rem] transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-focus",
                  attended === o.value ? (o.value ? "bg-pass-bg font-medium text-pass" : "bg-missing-bg font-medium text-missing") : "text-ink-2 hover:bg-sunken",
                )}
              >
                <input
                  type="radio"
                  name={`${id}-attended`}
                  className="sr-only"
                  checked={attended === o.value}
                  onChange={() => {
                    setAttended(o.value);
                    if (!o.value) setScore(null);
                  }}
                />
                {o.label}
              </label>
            ))}
          </div>
        </fieldset>
      </div>

      {attended && (
        <fieldset className="grid gap-2" data-testid="score-field">
          <legend className="text-[0.8125rem] font-medium">How would you rate the student this week?</legend>
          <p className="mt-1 text-xs text-ink-2">0 = no progress or not prepared · 5 = on track · 10 = excellent. Optional.</p>
          <div className="flex flex-wrap items-center gap-1">
            {SCORES.map((n) => (
              <label
                key={n}
                className={cn(
                  "inline-flex size-9 cursor-pointer items-center justify-center rounded-[var(--control-radius)] border font-mono text-sm transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-focus",
                  score === n ? "border-accent bg-accent text-on-accent" : "border-rule-strong text-ink-2 hover:bg-sunken hover:text-ink",
                )}
              >
                <input type="radio" name={`${id}-score`} value={n} className="sr-only" checked={score === n} onChange={() => setScore(n)} aria-label={`Score ${n} of 10`} />
                {n}
              </label>
            ))}
            {score !== null && (
              <Button type="button" variant="ghost" size="sm" onClick={() => setScore(null)}>
                Clear
              </Button>
            )}
          </div>
        </fieldset>
      )}

      <div className="grid gap-2">
        <span className="text-[0.8125rem] font-medium">Comments</span>
        {notes.map((n, i) => (
          <div key={n.key} className="grid gap-1">
            <div className="flex items-start gap-2">
              <Textarea
                aria-label={`Comment ${i + 1}`}
                value={n.text}
                maxLength={NOTE_MAX}
                rows={3}
                placeholder={i === 0 ? "What did you go through? What should the student do next?" : "Another note"}
                onChange={(e) => setNotes(notes.map((x) => (x.key === n.key ? { ...x, text: e.target.value } : x)))}
              />
              {notes.length > 1 && (
                <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove comment ${i + 1}`} onClick={() => setNotes(notes.filter((x) => x.key !== n.key))}>
                  <X aria-hidden />
                </Button>
              )}
            </div>
            {n.text.length > NOTE_MAX * 0.8 && <span className="text-right text-[0.6875rem] text-ink-3">{n.text.length.toLocaleString("en")} / 5,000</span>}
          </div>
        ))}
        <div>
          <Button type="button" variant="ghost" size="sm" onClick={() => setNotes([...notes, { key: nextKey.current++, text: "" }])} disabled={notes.length >= NOTES_LIMIT}>
            <Plus aria-hidden /> Add comment
          </Button>
        </div>
      </div>

      <div className="grid gap-2">
        <span className="text-[0.8125rem] font-medium" id={`${id}-files`}>
          Attachments <span className="font-normal text-ink-3">· images or PDF, up to 10 MB each</span>
        </span>
        {(kept.length > 0 || added.length > 0) && (
          <ul className="grid gap-1" aria-labelledby={`${id}-files`}>
            {kept.map((f) => (
              <li key={`k${f.id}`} className="flex items-center gap-2 text-[0.8125rem]">
                <FileIcon mime={f.mime} /> <span className="truncate">{f.name}</span> <span className="font-mono text-xs text-ink-3">{fileSize(f.bytes)}</span>
                <Button type="button" variant="ghost" size="xs" aria-label={`Remove ${f.name}`} onClick={() => setKept(kept.filter((k) => k.id !== f.id))}>
                  <X aria-hidden />
                </Button>
              </li>
            ))}
            {added.map((f, i) => (
              <li key={`a${i}-${f.name}`} className="flex items-center gap-2 text-[0.8125rem]">
                <FileIcon mime={f.type} /> <span className="truncate">{f.name}</span> <span className="font-mono text-xs text-ink-3">{fileSize(f.size)} · new</span>
                <Button type="button" variant="ghost" size="xs" aria-label={`Remove ${f.name}`} onClick={() => setAdded(added.filter((_, j) => j !== i))}>
                  <X aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
        )}
        <div>
          <input ref={fileInput} type="file" multiple accept={ACCEPT} className="sr-only" id={`${id}-file`} onChange={(e) => pickFiles(e.target.files)} data-testid="meeting-file-input" />
          <Button type="button" variant="outline" size="sm" onClick={() => fileInput.current?.click()} disabled={kept.length + added.length >= MAX_FILES}>
            <Paperclip aria-hidden /> Attach files
          </Button>
        </div>
        {fileError && (
          <p role="alert" className="text-xs text-danger">
            {fileError}
          </p>
        )}
      </div>

      {error && (
        <p role="alert" className="text-[0.8125rem] text-danger">
          {error}
        </p>
      )}
      <div className="flex items-center gap-2">
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : initial ? "Save changes" : "Save meeting"}
        </Button>
        {onCancel && (
          <Button type="button" variant="ghost" onClick={onCancel} disabled={pending}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}
