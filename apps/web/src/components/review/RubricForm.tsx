"use client";

import { FileSearch } from "lucide-react";
import { useState } from "react";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { AutoCheck, Evidence, PrefilledAnswer } from "@/mock/review";
import type { RubricSection } from "@/mock/rubric-task2";

type GridRow = { text: string; options: string[] };

function confidenceClass(c?: number): string {
  if (c === undefined) return "bg-transparent border border-dashed border-needs-human";
  if (c >= 0.85) return "bg-pass";
  if (c >= 0.6) return "bg-warn";
  return "bg-needs-human";
}

function RowMeta({ pre, check, onEvidence }: { pre?: PrefilledAnswer; check?: AutoCheck; onEvidence: (e: Evidence) => void }) {
  if (!pre) return <span className="text-[0.6875rem] text-ink-3">manual</span>;
  const evidence = check?.evidence[0];
  return (
    <span className="flex items-center gap-1.5">
      <span
        className={cn("size-2 rounded-full", confidenceClass(pre.confidence))}
        title={pre.confidence === undefined ? "No suggestion" : `Confidence ${Math.round(pre.confidence * 100)} %`}
        aria-label={pre.confidence === undefined ? "No suggestion" : `Confidence ${Math.round(pre.confidence * 100)} percent`}
        role="img"
      />
      <span
        className={cn(
          "rounded-[var(--p-radius-1)] px-1 text-[0.6875rem] font-medium",
          pre.source === "auto" ? "bg-sunken text-ink-2" : "bg-needs-human-bg text-needs-human",
        )}
      >
        {pre.source === "auto" ? "auto" : "needs you"}
      </span>
      {evidence && (
        <button type="button" onClick={() => onEvidence(evidence)} className="text-accent hover:text-accent-hover" aria-label={`Show evidence in ${evidence.file}`}>
          <FileSearch className="size-3.5" aria-hidden />
        </button>
      )}
    </span>
  );
}

function OptionGroup({ name, options, value, onChange, label }: { name: string; options: string[]; value?: string; onChange: (v: string) => void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1">
      {options.map((opt) => {
        const id = `${name}-${opt}`;
        const checked = value === opt;
        return (
          <span key={opt}>
            <input type="radio" id={id} name={name} value={opt} checked={checked} onChange={() => onChange(opt)} className="peer sr-only" />
            <label
              htmlFor={id}
              className={cn(
                "inline-flex h-7 items-center rounded-[var(--p-radius-1)] border px-2 text-xs transition-colors peer-focus-visible:outline-2 peer-focus-visible:outline-offset-1 peer-focus-visible:outline-focus",
                checked ? "border-ink bg-ink font-medium text-bg" : "border-rule-strong text-ink-2 hover:border-ink-3 hover:text-ink",
              )}
            >
              {opt}
            </label>
          </span>
        );
      })}
    </div>
  );
}

export interface RubricFormProps {
  sections: RubricSection[];
  prefill: Record<string, PrefilledAnswer>;
  checks: AutoCheck[];
  commentTemplate: string;
  graderCode: string;
  studentCode: string;
  onEvidence: (e: Evidence) => void;
}

export function RubricForm({ sections, prefill, checks, commentTemplate, graderCode, studentCode, onEvidence }: RubricFormProps) {
  const [answers, setAnswers] = useState<Record<string, string>>(() =>
    Object.fromEntries(Object.entries(prefill).flatMap(([row, p]) => (p.answer ? [[row, p.answer]] : []))),
  );
  const gridRows = sections.flatMap((s) => (s.kind === "grid" ? s.rows : []));
  const answered = gridRows.filter((r) => answers[r.text]).length;
  const needYou = gridRows.filter((r) => prefill[r.text]?.source === "needs-you").length;
  const set = (key: string) => (v: string) => setAnswers((a) => ({ ...a, [key]: v }));
  let paragraphIndex = 0;

  return (
    <section aria-labelledby="rubric-title" className="pb-4">
      <div className="flex items-baseline justify-between px-4 pt-5 pb-2">
        <h2 id="rubric-title" className="text-[0.8125rem] font-semibold">
          Rubric · Task 2 form
        </h2>
        <span className="font-mono text-xs text-ink-3 tabular-nums">
          {answered}/{gridRows.length} answered · <span className="text-needs-human">{needYou} need you</span>
        </span>
      </div>
      <dl className="mx-4 mb-3 grid grid-cols-2 gap-2 rounded-[var(--panel-radius)] bg-sunken px-3 py-2 text-xs">
        <div>
          <dt className="text-ink-3">Grader code</dt>
          <dd className="font-mono">{graderCode}</dd>
        </div>
        <div>
          <dt className="text-ink-3">Student code</dt>
          <dd className="font-mono">{studentCode}</dd>
        </div>
      </dl>
      {sections.map((section) => {
        if (section.kind === "short") return null;
        if (section.kind === "paragraph") {
          const id = `comment-${paragraphIndex}`;
          const isStudent = paragraphIndex++ === 0;
          return (
            <div key={section.title} className="grid gap-1.5 px-4 pt-3">
              <Label htmlFor={id} className="text-xs leading-snug">
                {section.title}
              </Label>
              <Textarea id={id} rows={isStudent ? 3 : 2} defaultValue={isStudent ? commentTemplate : ""} />
            </div>
          );
        }
        if (section.kind === "choice") {
          return (
            <fieldset key={section.title} className="border-t border-rule px-4 py-3">
              <legend className="sr-only">{section.title}</legend>
              <p className="mb-2 text-xs font-semibold" aria-hidden>
                {section.title}
              </p>
              <OptionGroup name={section.title} label={section.title} options={section.options} value={answers[section.title]} onChange={set(section.title)} />
            </fieldset>
          );
        }
        return (
          <fieldset key={section.title} className="border-t border-rule">
            <legend className="sr-only">{section.title}</legend>
            <p className="px-4 pt-3 pb-1 text-xs leading-snug font-semibold" aria-hidden>
              {section.title.length > 120 ? `${section.title.slice(0, 117)}…` : section.title}
            </p>
            {section.rows.map((row: GridRow) => {
              const pre = prefill[row.text];
              const check = checks.find((c) => c.id === pre?.checkId);
              return (
                <div
                  key={row.text}
                  className={cn("grid gap-1.5 px-4 py-2", pre?.source === "needs-you" && "bg-needs-human-bg/40 shadow-[inset_2px_0_0_var(--status-needs-human)]")}
                  data-testid="rubric-row"
                >
                  <div className="flex items-start justify-between gap-3">
                    <p className="text-[0.8125rem] leading-snug">{row.text}</p>
                    <RowMeta pre={pre} check={check} onEvidence={onEvidence} />
                  </div>
                  <OptionGroup name={row.text} label={row.text} options={row.options} value={answers[row.text]} onChange={set(row.text)} />
                </div>
              );
            })}
          </fieldset>
        );
      })}
    </section>
  );
}
