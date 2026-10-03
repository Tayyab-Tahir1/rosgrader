"use client";

import { LoaderCircle, TriangleAlert } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";

export type FetchFilesResult = { state: string; message?: string };

/**
 * S18: downloads the student's files once when the review page opens (the page then shows the tree). Independent of
 * the analysis — a task without a spec, or a checker that is down, still gets its files.
 */
export function FilesFetcher({ action }: { action: () => Promise<FetchFilesResult> }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    startTransition(async () => {
      const r = await action();
      if (r.state === "failed") setError(r.message ?? "The files could not be downloaded");
      router.refresh();
    });
  }, [action, router]);

  if (error) {
    return (
      <p role="alert" data-testid="files-error" className="flex items-center gap-1.5 border-b border-rule bg-surface px-4 py-1.5 text-[0.8125rem] text-danger">
        <TriangleAlert className="size-4 shrink-0" aria-hidden /> {error}
      </p>
    );
  }
  if (!pending) return null;
  return (
    <p role="status" aria-live="polite" data-testid="files-progress" className="flex items-center gap-2 border-b border-rule bg-surface px-4 py-1.5 text-[0.8125rem] text-ink-2">
      <LoaderCircle className="size-4 animate-spin text-accent" aria-hidden /> Downloading the submission files…
    </p>
  );
}
