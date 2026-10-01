"use client";

import { Check, CircleMinus, CircleX, FileSearch, TriangleAlert, X } from "lucide-react";
import { cn } from "@/lib/utils";
import type { WsCheck, WsEvidence } from "./types";

const META = {
  pass: { icon: Check, className: "text-pass bg-pass-bg", text: "Pass" },
  fail: { icon: X, className: "text-fail bg-fail-bg", text: "Fail" },
  warn: { icon: TriangleAlert, className: "text-warn bg-warn-bg", text: "Check" },
  skip: { icon: CircleMinus, className: "text-missing bg-missing-bg", text: "Skipped" },
  error: { icon: CircleX, className: "text-fail bg-fail-bg", text: "Error" },
} as const;

const ORDER = { fail: 0, error: 1, warn: 2, skip: 3, pass: 4 } as const;

/** The checker's findings, problems first; evidence chips jump to file:line. */
export function ReportPanel({ checks, onEvidence }: { checks: WsCheck[]; onEvidence: (e: WsEvidence) => void }) {
  const sorted = [...checks].sort((a, b) => ORDER[a.status] - ORDER[b.status]);
  const problems = sorted.filter((c) => c.status !== "pass" && c.status !== "skip");
  const fine = sorted.filter((c) => c.status === "pass" || c.status === "skip");
  const count = (s: WsCheck["status"]) => checks.filter((c) => c.status === s).length;
  return (
    <section aria-labelledby="report-title">
      <div className="flex items-baseline justify-between px-4 pt-4 pb-2">
        <h2 id="report-title" className="text-[0.8125rem] font-semibold">
          Auto-check report
        </h2>
        <span className="font-mono text-xs text-ink-3 tabular-nums">
          {count("pass")} pass · {count("fail") + count("error")} fail · {count("warn")} to review
        </span>
      </div>
      <ol className="border-y border-rule" data-testid="report-checks">
        {problems.map((c) => (
          <CheckRow key={c.id} c={c} onEvidence={onEvidence} />
        ))}
        {problems.length === 0 && <li className="px-4 py-2 text-[0.8125rem] text-pass">Every check passed.</li>}
      </ol>
      {fine.length > 0 && (
        <details className="border-b border-rule">
          <summary className="px-4 py-2 text-xs text-ink-2 hover:text-ink">
            {fine.length} passed or skipped — show
          </summary>
          <ol className="border-t border-rule">
            {fine.map((c) => (
              <CheckRow key={c.id} c={c} onEvidence={onEvidence} />
            ))}
          </ol>
        </details>
      )}
    </section>
  );
}

function CheckRow({ c, onEvidence }: { c: WsCheck; onEvidence: (e: WsEvidence) => void }) {
  const meta = META[c.status];
  return (
    <li className="grid grid-cols-[1.25rem_1fr] gap-x-2.5 border-b border-rule px-4 py-2 last:border-b-0">
      <span className={cn("mt-0.5 flex size-5 items-center justify-center rounded-[var(--p-radius-1)]", meta.className)}>
        <meta.icon className="size-3.5" strokeWidth={2.5} aria-hidden />
        <span className="sr-only">{meta.text}</span>
      </span>
      <div className="min-w-0">
        <p className="text-[0.8125rem] font-medium">
          {c.title}
          {c.optional && <span className="ml-1.5 text-xs font-normal text-ink-3">bonus</span>}
        </p>
        {c.summary && <p className="text-xs text-ink-2">{c.summary}</p>}
        {c.evidence.length > 0 && (
          <p className="mt-1 flex flex-wrap gap-1.5">
            {c.evidence.slice(0, 6).map((e) => (
              <button
                key={`${e.path}:${e.line ?? 0}`}
                type="button"
                onClick={() => onEvidence(e)}
                title={e.excerpt ?? undefined}
                className="inline-flex items-center gap-1 rounded-[var(--p-radius-1)] border border-rule px-1.5 py-0.5 font-mono text-[0.6875rem] text-accent transition-colors hover:border-accent/50 hover:bg-accent-soft"
              >
                <FileSearch className="size-3" aria-hidden />
                {e.path.split("/").pop()}
                {e.line ? `:${e.line}` : ""}
              </button>
            ))}
          </p>
        )}
      </div>
    </li>
  );
}

