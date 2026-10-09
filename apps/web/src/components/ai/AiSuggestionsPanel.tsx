"use client";

import { ImageIcon, LoaderCircle, RotateCw, Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { AiRowNote } from "@/lib/rubrics/ai-fill";
import type { AnswerValue } from "@/lib/rubrics/model";
import { QuickKeySetup } from "./QuickKeySetup";
import type { AiHostConfig, AiPanelResult } from "./types";

// course-local and fixed, so the server render and the browser agree
const RAN_AT = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "Europe/Tallinn" });

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "filled 3 rows · changed 1 checker answer · agrees with the checker on 9 · 2 not used (see below)", zeros left out. */
function summaryOf(notes: Record<string, AiRowNote>): string {
  const c = { filled: 0, changed: 0, agrees: 0, unused: 0 };
  for (const n of Object.values(notes)) {
    if (n.status === "filled") c.filled += 1;
    else if (n.status === "changed") c.changed += 1;
    else if (n.status === "agrees") c.agrees += 1;
    else c.unused += 1;
  }
  const parts = [
    c.filled ? `filled ${plural(c.filled, "row")}` : "",
    c.changed ? `changed ${plural(c.changed, "checker answer")}` : "",
    c.agrees ? `agrees with the checker on ${c.agrees}` : "",
    c.unused ? `${c.unused} not used (see below)` : "",
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : "no answer to use";
}

/**
 * S40 "AI check" (PLAN §3 "AI"): the grader's first open of a student runs it once with their own key; the host
 * (SheetHost) applies the answers — rows that need the grader are filled, a checker answer is replaced only when the
 * AI is confident and says why — and each row shows its AI marker. This panel shows the run, offers "Run again" (and
 * "Run again with screenshots" for a vision model; an automatic run never sends them), and lists the AI answers that
 * were not used, each a button away.
 */
export function AiSuggestionsPanel({
  config,
  result,
  error,
  pending,
  landed,
  onDismissLanded,
  notes,
  onRun,
  onUse,
}: {
  config: AiHostConfig;
  /** The latest run (kept from an earlier open, or just made). */
  result: AiPanelResult | null;
  error: string | null;
  pending: boolean;
  /** A fresh run's answers just landed in the sheet (not a kept run shown again). */
  landed: boolean;
  onDismissLanded: () => void;
  /** Row key → its AI marker against the current answers. */
  notes: Record<string, AiRowNote>;
  onRun: (screenshots: boolean) => void;
  onUse: (key: string, value: AnswerValue) => void;
}) {
  if (!config.hasKey) {
    return (
      <section aria-labelledby="ai-setup-title" data-testid="ai-panel" className="mx-4 mt-3 grid gap-2 rounded-[var(--p-radius-2)] border border-dashed border-rule-strong px-3 py-2.5">
        <h3 id="ai-setup-title" className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[0.8125rem] font-semibold">
          <span className="inline-flex items-center gap-2 whitespace-nowrap">
            <Sparkles className="size-4 text-accent" aria-hidden /> AI check
          </span>
          <span className="text-xs font-normal text-ink-3">optional — free with your own key, set up in one step; it then answers the sheet for you to verify</span>
        </h3>
        <QuickKeySetup compact />
      </section>
    );
  }

  const unused = (result?.suggestions ?? []).filter((s) => notes[s.key]?.status === "disagrees" || notes[s.key]?.status === "suggests");
  const status = pending
    ? "Checking the rows with your AI key…"
    : !result
      ? config.ready
        ? "Not run yet for this submission."
        : config.waitingFor === "files"
          ? "Starts once the submission's files are here."
          : "Starts once the analysis is ready."
      : summaryOf(notes);

  return (
    <section aria-label="AI check" data-testid="ai-panel" className="mx-4 mt-3 grid gap-2 rounded-[var(--p-radius-2)] border border-rule bg-sunken/50 px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <Sparkles className="size-4 text-accent" aria-hidden />
        <h3 className="text-[0.8125rem] font-semibold">AI check</h3>
        {/* only "Checking…" is announced here; the result is announced once, by the note below */}
        <span className="inline-flex items-center gap-1 text-xs text-ink-2" data-testid="ai-status">
          {pending && <LoaderCircle className="size-3.5 animate-spin text-accent motion-reduce:animate-none" aria-hidden data-testid="ai-spinner" />}
          <span aria-live="polite">{pending ? status : ""}</span>
          {!pending && status}
        </span>
        <span className="ml-auto flex items-center gap-1.5">
          {config.vision && result && (
            <Button size="xs" variant="ghost" onClick={() => onRun(true)} disabled={pending || !config.ready} data-testid="ai-suggest-shots" title="Image metadata is removed, but names visible inside a screenshot can't be.">
              <ImageIcon aria-hidden /> Run again with screenshots
            </Button>
          )}
          <Button size="xs" variant="outline" onClick={() => onRun(false)} disabled={pending || !config.ready} data-testid="ai-suggest">
            <RotateCw aria-hidden /> {pending ? "Running…" : result ? "Run again" : "Run AI check"}
          </Button>
        </span>
      </div>
      {error && (
        <p role="alert" data-testid="ai-error" className="text-xs text-danger">
          {error}
        </p>
      )}
      {/* an always-present (visually hidden) live region, filled when a run lands, so it is announced once and reliably */}
      <p role="status" className="sr-only">
        {landed && result && !pending ? `AI answers are in: ${summaryOf(notes)}.` : ""}
      </p>
      {landed && result && !pending && (
        <p data-testid="ai-landed" className="flex items-start gap-2 rounded-[var(--p-radius-1)] border border-accent/30 bg-accent-soft px-2.5 py-1.5 text-xs text-ink">
          <Sparkles className="mt-px size-3.5 shrink-0 text-accent" aria-hidden />
          <span>
            <strong className="font-semibold">AI answers are in:</strong> {summaryOf(notes)}. Each one is marked <strong className="font-semibold text-accent">AI</strong> on its row with
            the reason, and the rows the AI filled are under <strong className="font-semibold">Auto — verify</strong> — verify them before you submit.
          </span>
          <button type="button" onClick={onDismissLanded} className="ml-auto shrink-0 rounded-[var(--p-radius-1)] p-0.5 text-ink-2 hover:bg-surface hover:text-ink" aria-label="Close this note" data-testid="ai-landed-close">
            <X className="size-3.5" aria-hidden />
          </button>
        </p>
      )}
      {result && (
        <div className="grid gap-2" data-testid="ai-result">
          {result.suggestions?.length === 0 && <p className="text-xs text-ink-2">The model had no confident answer for these rows.</p>}
          {unused.length > 0 && (
            <ul className="grid gap-1.5" aria-label="AI answers not used">
              {unused.map((s) => {
                const note = notes[s.key];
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
                      <Button size="xs" variant="outline" className="ml-auto" data-testid="ai-accept" onClick={() => onUse(s.key, note.value)}>
                        Use
                      </Button>
                    </div>
                    {s.reason && <p className="text-ink-2">{s.reason}</p>}
                    <p className="text-ink-3">
                      {note.notUsed === "yours"
                        ? "The answer in the row is yours, so it was kept."
                        : note.status === "disagrees"
                          ? "The checker's answer was kept: the AI wasn't sure enough (below 70%) to change it — check it yourself."
                          : "Not filled in: the AI wasn't sure enough (below 70%) — check it yourself."}
                    </p>
                  </li>
                );
              })}
            </ul>
          )}
          {result.modelSwitch && (
            <p role="status" className="text-xs text-ink-2" data-testid="ai-model-switch">
              {result.modelSwitch.from} is no longer offered, so {result.modelSwitch.to} answered instead. It is now your saved model (change it under Profile → AI
              assistant).
            </p>
          )}
          <p className="text-xs text-ink-3" data-testid="ai-footnote" suppressHydrationWarning>
            {result.provider} · {result.model}
            {result.ranAt ? ` · ${RAN_AT.format(new Date(result.ranAt))}` : ""}
            {result.imagesSent ? ` · ${plural(result.imagesSent, "screenshot")}` : ""}
            {result.rejected ? ` · ${plural(result.rejected, "unusable answer")} ignored` : ""}
            {result.notes?.length ? ` · ${result.notes.join(", ")}` : ""}
            {result.usage ? ` · your usage: ${plural(result.usage.last24h, "request")} in 24 h` : ""}
            {" · names, emails and codes are removed before sending · you verify every answer"}
          </p>
        </div>
      )}
    </section>
  );
}
