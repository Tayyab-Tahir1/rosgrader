"use client";

import { Check, Sparkles } from "lucide-react";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { QuickKeySetup } from "./QuickKeySetup";
import type { AiHostConfig, AiPanelResult } from "./types";

/**
 * "AI suggestions" for the rows that still need the grader (PLAN §3 "AI"): started by a click only, never
 * automatic; suggestions are never pre-selected or saved — each one is a button the grader presses to accept.
 */
export function AiSuggestionsPanel({
  config,
  answered,
  onAccept,
  onUseNarrative,
}: {
  config: AiHostConfig;
  /** Unit key → the grader's current answer (to show what an accepted suggestion replaced). */
  answered: Record<string, string>;
  onAccept: (key: string, option: string) => void;
  onUseNarrative: (text: string) => void;
}) {
  const [result, setResult] = useState<AiPanelResult | null>(null);
  // off by default: metadata is stripped, but a screenshot can still show names or accounts that cannot be removed
  const [shots, setShots] = useState(false);
  const [accepted, setAccepted] = useState<Set<string>>(new Set());
  const [narrativeUsed, setNarrativeUsed] = useState(false);
  const [pending, start] = useTransition();

  if (!config.hasKey) {
    return (
      <section aria-labelledby="ai-setup-title" data-testid="ai-panel" className="mx-4 mt-3 grid gap-2 rounded-[var(--p-radius-2)] border border-dashed border-rule-strong px-3 py-2.5">
        <h3 id="ai-setup-title" className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[0.8125rem] font-semibold">
          <span className="inline-flex items-center gap-2 whitespace-nowrap">
            <Sparkles className="size-4 text-accent" aria-hidden /> AI suggestions
          </span>
          <span className="text-xs font-normal text-ink-3">optional — free with your own key, set up in one step</span>
        </h3>
        <QuickKeySetup compact />
      </section>
    );
  }

  const run = () =>
    start(async () => {
      setAccepted(new Set());
      setNarrativeUsed(false);
      setResult(await config.request(shots));
    });

  return (
    <section aria-label="AI suggestions" data-testid="ai-panel" className="mx-4 mt-3 grid gap-2 rounded-[var(--p-radius-2)] border border-rule bg-sunken/50 px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <Sparkles className="size-4 text-accent" aria-hidden />
        <h3 className="text-[0.8125rem] font-semibold">AI suggestions</h3>
        <span className="text-xs text-ink-3">for the rows that need you — only a suggestion, you decide</span>
        <span className="ml-auto flex items-center gap-2">
          {config.vision && (
            <label className="flex items-center gap-1 text-xs text-ink-2">
              <input type="checkbox" checked={shots} onChange={(e) => setShots(e.target.checked)} className="accent-[var(--accent)]" /> Include screenshots
              <span className="text-ink-3" title="Image metadata is removed, but names visible inside a screenshot can't be.">(may show names)</span>
            </label>
          )}
          <Button size="xs" variant="outline" onClick={run} disabled={pending} data-testid="ai-suggest">
            {pending ? "Asking…" : result ? "Ask again" : "Get suggestions"}
          </Button>
        </span>
      </div>
      {result?.error && (
        <p role="alert" data-testid="ai-error" className="text-xs text-danger">
          {result.error}
        </p>
      )}
      {result && !result.error && (
        <div className="grid gap-2" data-testid="ai-result">
          {result.suggestions && result.suggestions.length === 0 && <p className="text-xs text-ink-2">The model had no confident suggestion for these rows.</p>}
          <ul className="grid gap-1.5">
            {result.suggestions?.map((s) => {
              const done = accepted.has(s.key);
              const current = answered[s.key];
              return (
                <li key={s.key} data-testid="ai-suggestion" className="grid gap-0.5 rounded-[var(--p-radius-1)] border border-rule bg-surface px-2.5 py-1.5 text-xs">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-medium">{s.title}</span>
                    <span className="rounded-[var(--chip-radius)] bg-accent-soft px-1.5 py-px font-medium text-accent" data-testid="ai-option">
                      {s.option}
                    </span>
                    <span className="text-ink-3" title="The model's own confidence">
                      {Math.round(s.confidence * 100)}%
                    </span>
                    <Button
                      size="xs"
                      variant={done ? "ghost" : "outline"}
                      disabled={done || current === s.option}
                      className="ml-auto"
                      data-testid="ai-accept"
                      onClick={() => {
                        onAccept(s.key, s.option);
                        setAccepted((a) => new Set(a).add(s.key));
                      }}
                    >
                      {done || current === s.option ? (
                        <>
                          <Check aria-hidden /> Accepted
                        </>
                      ) : (
                        "Accept"
                      )}
                    </Button>
                  </div>
                  {s.reason && <p className="text-ink-2">{s.reason}</p>}
                  {current && current !== s.option && <p className="text-ink-3">Your current answer: {current}</p>}
                </li>
              );
            })}
          </ul>
          {result.narrative && (
            <div className="grid gap-1 rounded-[var(--p-radius-1)] border border-rule bg-surface px-2.5 py-1.5 text-xs" data-testid="ai-narrative">
              <div className="flex items-center gap-2">
                <span className="font-medium">Draft comment to the student</span>
                <Button
                  size="xs"
                  variant="outline"
                  className="ml-auto"
                  data-testid="ai-use-narrative"
                  disabled={narrativeUsed}
                  onClick={() => {
                    onUseNarrative(result.narrative!);
                    setNarrativeUsed(true);
                  }}
                >
                  {narrativeUsed ? "Added to the comment" : "Use as comment draft"}
                </Button>
              </div>
              <p className="whitespace-pre-wrap text-ink-2">{result.narrative}</p>
              <p className="text-ink-3">It lands in the comment field, where you can edit it before submitting.</p>
            </div>
          )}
          {result.modelSwitch && (
            <p role="status" className="text-xs text-ink-2" data-testid="ai-model-switch">
              {result.modelSwitch.from} is no longer offered, so {result.modelSwitch.to} answered instead. It is now your saved model (change it under Profile → AI
              assistant).
            </p>
          )}
          <p className="text-xs text-ink-3" data-testid="ai-footnote">
            {result.provider} · {result.model}
            {result.imagesSent ? ` · ${result.imagesSent} screenshot${result.imagesSent === 1 ? "" : "s"}` : ""}
            {result.rejected ? ` · ${result.rejected} unusable suggestion${result.rejected === 1 ? "" : "s"} ignored` : ""}
            {result.notes?.length ? ` · ${result.notes.join(", ")}` : ""}
            {result.usage ? ` · your usage: ${result.usage.last24h} request${result.usage.last24h === 1 ? "" : "s"} in 24 h` : ""}
            {" · names, emails and codes are removed before sending"}
          </p>
        </div>
      )}
    </section>
  );
}
