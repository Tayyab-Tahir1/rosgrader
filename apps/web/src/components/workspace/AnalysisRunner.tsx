"use client";

import { LoaderCircle, RefreshCw, TriangleAlert } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";

export type AnalyseResult = { state: string; message?: string };

const STEPS: [number, string][] = [
  [0, "Fetching the submission from Moodle…"],
  [3, "Unpacking and running the static checks…"],
  [12, "Building in the sandbox and comparing with other submissions…"],
  [60, "Still working — the checker stops at 3 minutes."],
];

/**
 * Runs the analysis once when a student is opened (nothing cached for this version yet) and shows progress;
 * "Re-analyse" forces a fresh run. Refreshes the page when the report is in.
 */
export function AnalysisRunner({
  autoStart,
  running,
  failed,
  action,
}: {
  autoStart: boolean;
  running: boolean;
  failed?: string;
  action: (force: boolean) => Promise<AnalyseResult>;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(failed ?? null);
  // a failure noticed by polling (run started elsewhere) arrives as a new prop
  const [failedProp, setFailedProp] = useState(failed);
  if (failedProp !== failed) {
    setFailedProp(failed);
    if (failed) setError(failed);
  }
  const started = useRef(false);

  const run = (force: boolean) => {
    setError(null);
    setElapsed(0);
    startTransition(async () => {
      const r = await action(force);
      // no_spec: nothing to check (the page shows the note once refreshed)
      if (r.state === "failed") setError(r.message ?? "The analysis failed");
      router.refresh();
    });
  };

  useEffect(() => {
    if (autoStart && !started.current) {
      started.current = true;
      run(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run exactly once on open
  }, [autoStart]);

  useEffect(() => {
    if (!pending && !running) return;
    const t = setInterval(() => setElapsed((s) => s + 1), 1000);
    // a run started elsewhere (other tab): poll until it finishes
    const poll = running && !pending ? setInterval(() => router.refresh(), 4000) : null;
    return () => {
      clearInterval(t);
      if (poll) clearInterval(poll);
    };
  }, [pending, running, router]);

  if (pending || running) {
    const step = [...STEPS].reverse().find(([s]) => elapsed >= s)![1];
    return (
      <div role="status" aria-live="polite" className="flex items-center gap-2 px-4 py-3 text-[0.8125rem] text-ink-2" data-testid="analysis-progress">
        <LoaderCircle className="size-4 animate-spin text-accent" aria-hidden />
        <span>{step}</span>
        <span className="ml-auto font-mono text-xs text-ink-3 tabular-nums">{elapsed}s</span>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2 px-4 py-2">
      {error && (
        <p role="alert" className="flex items-center gap-1.5 text-[0.8125rem] text-danger">
          <TriangleAlert className="size-4 shrink-0" aria-hidden /> {error}
        </p>
      )}
      <Button size="xs" variant="ghost" onClick={() => run(true)} className="ml-auto" data-testid="reanalyse">
        <RefreshCw aria-hidden /> Re-analyse
      </Button>
    </div>
  );
}
