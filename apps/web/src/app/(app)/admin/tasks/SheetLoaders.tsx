"use client";

import { DownloadCloud } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { type LoadProgress, loadAll } from "@/lib/rubrics/load-all";

type LoadOne = (taskId: number) => Promise<{ ok: boolean; message: string }>;

/** Row action: load the task's sheet from its saved link. */
export function LoadSheetButton({ taskId, title, load }: { taskId: number; title: string; load: LoadOne }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [note, setNote] = useState<{ ok: boolean; message: string } | null>(null);
  return (
    <span className="inline-flex items-center gap-1.5">
      <Button
        type="button"
        size="xs"
        variant="outline"
        disabled={pending}
        aria-label={`Load sheet for ${title}`}
        onClick={() =>
          start(async () => {
            setNote(await load(taskId));
            router.refresh();
          })
        }
      >
        <DownloadCloud aria-hidden /> {pending ? "Loading…" : "Load"}
      </Button>
      {note && !note.ok && (
        <span role="alert" className="max-w-48 truncate text-xs text-danger" title={note.message}>
          {note.message}
        </span>
      )}
    </span>
  );
}

const STATE_TEXT: Record<LoadProgress["state"], string> = { waiting: "waiting", running: "loading…", done: "loaded", failed: "failed" };

/** "Load all": every task with a link but no sheet, one after the other, with a progress list. */
export function LoadAllButton({ tasks, load }: { tasks: { id: number; title: string }[]; load: LoadOne }) {
  const router = useRouter();
  const [progress, setProgress] = useState<LoadProgress[]>([]);
  const [running, setRunning] = useState(false);
  if (tasks.length === 0) return null;
  const titles = new Map(tasks.map((t) => [t.id, t.title]));
  const run = async () => {
    setRunning(true);
    try {
      await loadAll(
        tasks.map((t) => t.id),
        load,
        setProgress,
      );
    } finally {
      setRunning(false);
      router.refresh();
    }
  };
  return (
    <div className="grid gap-2 px-5 py-3" data-testid="load-all">
      <span>
        <Button type="button" size="sm" disabled={running} onClick={run}>
          <DownloadCloud aria-hidden /> {running ? "Loading sheets…" : `Load all (${tasks.length} with a link, no sheet)`}
        </Button>
      </span>
      {progress.length > 0 && (
        <ol className="grid gap-0.5 text-xs" aria-label="Load all progress">
          {progress.map((p) => (
            <li key={p.taskId} className={p.state === "failed" ? "text-danger" : p.state === "done" ? "text-pass" : "text-ink-2"}>
              {titles.get(p.taskId)}: {STATE_TEXT[p.state]}
              {p.message ? ` — ${p.message}` : ""}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
