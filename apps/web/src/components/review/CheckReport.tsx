"use client";

import { Check, CircleHelp, FileSearch, TriangleAlert, X } from "lucide-react";
import { cn } from "@/lib/utils";
import type { AutoCheck, Evidence } from "@/mock/review";

const ICON = {
  pass: { icon: Check, className: "text-pass bg-pass-bg" },
  fail: { icon: X, className: "text-fail bg-fail-bg" },
  warn: { icon: TriangleAlert, className: "text-warn bg-warn-bg" },
  "needs-human": { icon: CircleHelp, className: "text-needs-human bg-needs-human-bg" },
} as const;

const STATUS_TEXT = { pass: "Pass", fail: "Fail", warn: "Check", "needs-human": "Needs you" } as const;

export function CheckReport({ checks, onEvidence }: { checks: AutoCheck[]; onEvidence: (e: Evidence) => void }) {
  const counts = {
    pass: checks.filter((c) => c.status === "pass").length,
    fail: checks.filter((c) => c.status === "fail").length,
    other: checks.filter((c) => c.status === "warn" || c.status === "needs-human").length,
  };
  return (
    <section aria-labelledby="report-title">
      <div className="flex items-baseline justify-between px-4 pt-4 pb-2">
        <h2 id="report-title" className="text-[0.8125rem] font-semibold">
          Auto-check report
        </h2>
        <span className="font-mono text-xs text-ink-3 tabular-nums">
          {counts.pass} pass · {counts.fail} fail · {counts.other} to review
        </span>
      </div>
      <ol className="border-y border-rule">
        {checks.map((c) => {
          const meta = ICON[c.status];
          return (
            <li key={c.id} className="grid grid-cols-[1.25rem_1fr] gap-x-2.5 border-b border-rule px-4 py-2 last:border-b-0">
              <span className={cn("mt-0.5 flex size-5 items-center justify-center rounded-[var(--p-radius-1)]", meta.className)}>
                <meta.icon className="size-3.5" strokeWidth={2.5} aria-hidden />
                <span className="sr-only">{STATUS_TEXT[c.status]}</span>
              </span>
              <div className="min-w-0">
                <p className="text-[0.8125rem] font-medium">{c.label}</p>
                <p className="text-xs text-ink-2">{c.explanation}</p>
                {c.evidence.length > 0 && (
                  <p className="mt-1 flex flex-wrap gap-1.5">
                    {c.evidence.map((e) => (
                      <button
                        key={`${e.file}:${e.line ?? 0}`}
                        type="button"
                        onClick={() => onEvidence(e)}
                        className="inline-flex items-center gap-1 rounded-[var(--p-radius-1)] border border-rule px-1.5 py-0.5 font-mono text-[0.6875rem] text-accent hover:border-accent/50 hover:bg-accent-soft"
                      >
                        <FileSearch className="size-3" aria-hidden />
                        {e.file.split("/").pop()}
                        {e.line ? `:${e.line}` : ""}
                      </button>
                    ))}
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
