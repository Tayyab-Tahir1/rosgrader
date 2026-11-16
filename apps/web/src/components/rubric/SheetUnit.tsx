"use client";

import { FileSearch, LoaderCircle, RotateCcw, Sparkles } from "lucide-react";
import type { ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import type { AiRowNote } from "@/lib/rubrics/ai-fill";
import type { AnswerValue, Unit } from "@/lib/rubrics/model";
import { type AutoAnswer, formatAnswer, type UnitState } from "@/lib/rubrics/sheet";
import { cn } from "@/lib/utils";
import { MediaFigure, type MediaUrl } from "./SheetMedia";
import { type StudentCodeAssist, StudentCodeField } from "./StudentCodeField";

function confidenceClass(c?: number): string {
  if (c === undefined) return "border border-dashed border-needs-human bg-transparent";
  if (c >= 0.85) return "bg-pass";
  if (c >= 0.6) return "bg-warn";
  return "bg-needs-human";
}

function pointsLabel(p: number): string {
  if (p === 0) return "0";
  return `${p > 0 ? "+" : "−"}${Math.abs(p)}`;
}

export interface UnitMetaProps {
  state: UnitState;
  auto?: AutoAnswer;
  /** S40: the row's AI marker. */
  ai?: AiRowNote;
  /** S40: an AI run under way may change this row. */
  aiChecking?: boolean;
  evidence?: ReactNode;
  onEvidence?: () => void;
}

const aiPct = (ai: Pick<AiRowNote, "confidence">) => `${Math.round(ai.confidence * 100)}%`;

/** Right-hand meta: confidence dot + auto/edited/needs-you chip (or "AI" when the row holds the AI's answer) + evidence opener. */
export function UnitMeta({ state, auto, ai, aiChecking, onEvidence }: UnitMetaProps) {
  const pct = auto?.confidence === undefined ? null : Math.round(auto.confidence * 100);
  // S43: the row's auto answer is the AI's own (on a row the checker didn't answer)
  const fromAi = auto?.source === "ai";
  const byAi = ai?.status === "filled" || ai?.status === "changed" || (fromAi && state === "auto");
  const aiConfidence = ai?.confidence ?? (fromAi ? auto?.confidence : undefined) ?? 0;
  return (
    <span className="flex shrink-0 items-center gap-1.5">
      {aiChecking && (
        <span className="inline-flex items-center gap-0.5 text-[0.6875rem] whitespace-nowrap text-accent" data-testid="ai-checking">
          <LoaderCircle className="size-3 animate-spin motion-reduce:animate-none" aria-hidden /> AI checking…
        </span>
      )}
      {state !== "needs" && (
        <span
          role="img"
          className={cn("size-2 rounded-full", confidenceClass(auto?.confidence))}
          aria-label={pct === null ? "No confidence given" : `${fromAi ? "AI" : "Checker"} confidence ${pct} percent`}
          title={pct === null ? "No confidence given" : `${fromAi ? "AI" : "Checker"} confidence ${pct} %`}
        />
      )}
      {byAi ? (
        <span className="inline-flex items-center gap-0.5 rounded-[var(--p-radius-1)] bg-accent-soft px-1 text-[0.6875rem] font-medium whitespace-nowrap text-accent" title={`The AI's answer (${aiPct({ confidence: aiConfidence })} confident) — verify it`} data-testid="ai-chip">
          <Sparkles className="size-3" aria-hidden /> AI
        </span>
      ) : (
        <span
          className={cn(
            "rounded-[var(--p-radius-1)] px-1 text-[0.6875rem] font-medium whitespace-nowrap",
            state === "auto" && "bg-sunken text-ink-2",
            state === "edited" && "bg-warn-bg text-warn",
            state === "needs" && "bg-needs-human-bg text-needs-human",
          )}
        >
          {state === "auto" ? "auto" : state === "edited" ? "edited" : "needs you"}
        </span>
      )}
      {ai?.status === "agrees" && (
        <span className="text-[0.6875rem] whitespace-nowrap text-ink-3" title={`The AI agrees (${aiPct(ai)})${ai.reason ? `: ${ai.reason}` : ""}`} data-testid="ai-agrees">
          AI agrees
        </span>
      )}
      {onEvidence && state !== "needs" && (
        <button type="button" onClick={onEvidence} className="rounded-[var(--p-radius-1)] p-0.5 text-accent hover:text-accent-hover" aria-label="Show evidence">
          <FileSearch className="size-3.5" aria-hidden />
        </button>
      )}
    </span>
  );
}

interface ControlProps {
  unit: Unit;
  name: string;
  labelId: string;
  value: AnswerValue | undefined;
  readOnly: boolean;
  showPoints: boolean;
  onChange: (v: AnswerValue) => void;
  mediaUrl?: MediaUrl;
}

function OptionChips({ unit, name, labelId, value, readOnly, showPoints, onChange, mediaUrl }: ControlProps) {
  const multi = unit.kind === "multi_choice";
  const selected = new Set(Array.isArray(value) ? value : value ? [value] : []);
  const optionMedia = unit.options.flatMap((o) => (o.media ?? []).map((m) => ({ option: o.label, media: m })));
  return (
    <div className="grid gap-2">
      <div role={multi ? "group" : "radiogroup"} aria-labelledby={labelId} className="flex flex-wrap gap-1">
        {unit.options.map((opt, i) => {
          const id = `${name}-o${i}`;
          const checked = selected.has(opt.label);
          return (
            <span key={opt.label}>
              <input
                type={multi ? "checkbox" : "radio"}
                id={id}
                name={name}
                value={opt.label}
                checked={checked}
                disabled={readOnly}
                onChange={() => {
                  if (!multi) return onChange(opt.label);
                  const next = checked ? [...selected].filter((l) => l !== opt.label) : [...selected, opt.label];
                  onChange(unit.options.map((o) => o.label).filter((l) => next.includes(l)));
                }}
                className="peer sr-only"
                data-digit={i + 1}
              />
              <label
                htmlFor={id}
                title={readOnly || i > 8 ? undefined : `Key ${i + 1}`}
                className={cn(
                  "inline-flex min-h-7 items-center gap-1.5 rounded-[var(--p-radius-1)] border px-2 py-0.5 text-xs transition-colors peer-focus-visible:outline-2 peer-focus-visible:outline-offset-1 peer-focus-visible:outline-focus",
                  checked ? "border-ink bg-ink font-medium text-bg" : "border-rule-strong text-ink-2",
                  !readOnly && !checked && "hover:border-ink-3 hover:text-ink",
                  readOnly && "cursor-default",
                )}
              >
                {opt.label}
                {showPoints && opt.points !== 0 && (
                  <span className={cn("font-mono text-[0.6875rem] tabular-nums", checked ? "text-bg/80" : opt.points < 0 ? "text-fail" : "text-pass")}>{pointsLabel(opt.points)}</span>
                )}
              </label>
            </span>
          );
        })}
      </div>
      {optionMedia.length > 0 && (
        <div className="grid gap-2 sm:grid-cols-2">
          {optionMedia.map(({ option, media }) => (
            <MediaFigure key={media.id} media={{ ...media, caption: media.caption ?? `Reference for “${option}”` }} mediaUrl={mediaUrl} compact />
          ))}
        </div>
      )}
    </div>
  );
}

function DropdownControl({ unit, name, labelId, value, readOnly, onChange }: ControlProps) {
  const current = typeof value === "string" ? value : "";
  // S35: a value the list lacks is shown as itself — a browser would otherwise show the first option ("Laura")
  const offList = current !== "" && !unit.options.some((o) => o.label === current);
  return (
    <NativeSelect
      id={name}
      aria-labelledby={labelId}
      value={current}
      disabled={readOnly}
      onChange={(e) => onChange(e.target.value)}
      className="w-full max-w-sm"
    >
      <option value="" disabled>
        Choose…
      </option>
      {offList && (
        <option value={current} disabled>
          {current} — {unit.role === "student_code" ? "not on the form's list" : "not on this list"}
        </option>
      )}
      {unit.options.map((o) => (
        <option key={o.label} value={o.label}>
          {o.label}
        </option>
      ))}
    </NativeSelect>
  );
}

function TextControl({ unit, name, labelId, value, readOnly, onChange }: ControlProps) {
  const text = typeof value === "string" ? value : "";
  if (unit.kind === "long_text") {
    return (
      <Textarea
        id={name}
        aria-labelledby={labelId}
        value={text}
        readOnly={readOnly}
        rows={unit.role === "student_comment" ? 4 : 3}
        onChange={(e) => onChange(e.target.value)}
        className={cn(readOnly && "bg-sunken")}
      />
    );
  }
  return <Input id={name} aria-labelledby={labelId} value={text} readOnly={readOnly} onChange={(e) => onChange(e.target.value)} className={cn("max-w-sm", readOnly && "bg-sunken")} />;
}

export interface SheetUnitProps {
  unit: Unit;
  /** Grid rows show their row label; other units their question title. */
  label: string;
  description?: string;
  value: AnswerValue | undefined;
  state: UnitState;
  auto?: AutoAnswer;
  readOnly: boolean;
  locked: boolean;
  active: boolean;
  showMeta: boolean;
  showPoints: boolean;
  missing: boolean;
  dense: boolean;
  evidence?: ReactNode;
  mediaUrl?: MediaUrl;
  children?: ReactNode;
  onChange: (v: AnswerValue) => void;
  onUndo: () => void;
  onEvidence?: () => void;
  onActivate: () => void;
  /** S40: the row's AI marker, and taking the AI's answer when it wasn't used. */
  ai?: AiRowNote;
  /** S40: an AI run under way may change this row. */
  aiChecking?: boolean;
  onUseAi?: (v: AnswerValue) => void;
  /** S44: the Student item while grading — the student's code, editable, with "Get from Moodle". */
  studentCode?: StudentCodeAssist;
  /** S53: a bonus part or a comment field: tinted with a left bar so the grader tells them apart at a glance. */
  zone?: SheetZone;
  /** Show the zone's chip next to the label (off for grid rows: the grid's title carries it). */
  zoneChip?: boolean;
}

export type SheetZone = "bonus" | "comment" | "teacher_comment";

/** Row tint + left bar per zone. */
export const ZONE_CLASS: Record<SheetZone, string> = {
  bonus: "bg-bonus-row shadow-[inset_3px_0_0_var(--status-bonus)]",
  comment: "bg-comment-row shadow-[inset_3px_0_0_var(--status-comment)]",
  teacher_comment: "bg-comment-row shadow-[inset_3px_0_0_var(--status-comment)]",
};

const ZONE_CHIP: Record<SheetZone, { label: string; title: string; className: string }> = {
  bonus: { label: "Bonus", title: "Bonus part: its points fill points lost elsewhere; the total stays at most 100", className: "bg-bonus-bg text-bonus" },
  comment: { label: "To the student", title: "This comment goes to the student in Moodle", className: "bg-comment-bg text-comment" },
  teacher_comment: { label: "To the teachers", title: "Only the teachers see this comment", className: "bg-comment-bg text-comment" },
};

/** The small label naming a sheet zone (bonus part, comment field). */
export function ZoneChip({ zone }: { zone: SheetZone }) {
  const chip = ZONE_CHIP[zone];
  return (
    <span className={cn("mr-1.5 inline-flex h-[1.125rem] items-center rounded-[var(--p-radius-1)] px-1.5 align-[0.0625rem] text-[0.6875rem] font-semibold tracking-[0.02em] uppercase", chip.className)} title={chip.title} data-testid={`zone-chip-${zone}`}>
      {chip.label}
    </span>
  );
}

/** One answerable row: label + meta, "edited · auto said X" with undo, the control, hint/evidence. */
export function SheetUnit(props: SheetUnitProps) {
  const { unit, label, value, state, auto, ai, readOnly, locked, active, showMeta, missing, dense } = props;
  const fromAi = auto?.source === "ai";
  const aiShown = showMeta && !readOnly && !locked ? ai : undefined;
  const name = `u-${hashKey(unit.key)}`;
  const labelId = `${name}-label`;
  const Control = unit.kind === "dropdown" ? DropdownControl : unit.kind === "short_text" || unit.kind === "long_text" ? TextControl : OptionChips;
  const needsAccent = showMeta && state === "needs" && !readOnly && !locked;
  return (
    <div
      role="group"
      aria-labelledby={labelId}
      tabIndex={-1}
      data-unit-key={unit.key}
      data-testid="sheet-unit"
      data-state={state}
      data-zone={props.zone}
      onFocusCapture={props.onActivate}
      onPointerDown={props.onActivate}
      className={cn(
        "grid gap-1.5 outline-none",
        dense ? "px-4 py-2" : "px-5 py-3",
        props.zone && ZONE_CLASS[props.zone],
        // a zone keeps its own tint (the "needs you" chip still says the row is open)
        needsAccent && !props.zone && "bg-needs-human-bg/40 shadow-[inset_2px_0_0_var(--status-needs-human)]",
        active && !readOnly && "ring-1 ring-focus/50 ring-inset",
        missing && "shadow-[inset_2px_0_0_var(--danger)]",
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <p id={labelId} className={cn("min-w-0 leading-snug font-semibold text-ink [overflow-wrap:anywhere]", dense ? "text-[0.8125rem]" : "text-sm")}>
          {props.zone && props.zoneChip !== false && <ZoneChip zone={props.zone} />}
          {label}
          {unit.required && !readOnly && (
            <span className="ml-0.5 text-danger" aria-hidden>
              *
            </span>
          )}
          {unit.required && !readOnly && <span className="sr-only"> (required)</span>}
        </p>
        {showMeta && !locked && <UnitMeta state={state} auto={auto} ai={aiShown} aiChecking={showMeta && !readOnly && props.aiChecking} onEvidence={props.onEvidence} />}
        {locked && <span className="shrink-0 rounded-[var(--p-radius-1)] bg-sunken px-1 text-[0.6875rem] text-ink-2">filled by the app</span>}
      </div>
      {props.description && <p className="text-xs whitespace-pre-line text-ink-2">{props.description}</p>}
      {props.children}
      {state === "edited" && auto && (
        <p className={cn("flex flex-wrap items-center gap-1.5 text-xs", aiShown?.status === "changed" ? "text-accent" : "text-warn")} data-testid={aiShown?.status === "changed" ? "ai-changed-note" : "edited-note"}>
          {aiShown?.status === "changed" ? "AI changed this · checker said" : fromAi ? "edited · AI said" : "edited · auto said"} <span className="font-medium">{formatAnswer(auto.answer)}</span>
          {!readOnly && (
            <button
              type="button"
              onClick={props.onUndo}
              className="inline-flex items-center gap-1 rounded-[var(--p-radius-1)] px-1 text-accent hover:bg-accent-soft hover:text-accent-hover"
              aria-label={`Undo — back to ${fromAi ? "the AI's" : "auto"} answer ${formatAnswer(auto.answer)}`}
            >
              <RotateCcw className="size-3" aria-hidden /> Undo
            </button>
          )}
        </p>
      )}
      {props.studentCode && !readOnly && !locked ? (
        <StudentCodeField unit={unit} name={name} labelId={labelId} value={value} assist={props.studentCode} onChange={props.onChange} />
      ) : (
        <Control unit={unit} name={name} labelId={labelId} value={value} readOnly={readOnly || locked} showPoints={props.showPoints} onChange={props.onChange} mediaUrl={props.mediaUrl} />
      )}
      {aiShown && (aiShown.status === "filled" || aiShown.status === "changed") && aiShown.reason && (
        <p className="text-xs text-ink-2" data-testid="ai-reason">
          <span className="font-medium text-accent">AI · {aiPct(aiShown)}:</span> {aiShown.reason}
        </p>
      )}
      {aiShown && (aiShown.status === "disagrees" || aiShown.status === "suggests") && (
        <p className="flex flex-wrap items-center gap-1.5 text-xs text-ink-2" data-testid="ai-disagrees">
          <span>
            <span className="font-medium text-accent">AI {aiShown.status === "disagrees" ? "disagrees" : "suggests"}:</span> <span className="font-medium">{aiShown.option}</span> · {aiPct(aiShown)}
            {aiShown.reason ? ` — ${aiShown.reason}` : ""}
          </span>
          {props.onUseAi && (
            <button type="button" onClick={() => props.onUseAi?.(aiShown.value)} className="rounded-[var(--p-radius-1)] px-1 text-accent hover:bg-accent-soft hover:text-accent-hover" data-testid="ai-use" aria-label={`Use the AI's answer ${aiShown.option}`}>
              Use AI answer
            </button>
          )}
        </p>
      )}
      {showMeta && state === "needs" && auto?.hint && !readOnly && <p className="text-xs text-needs-human">Hint: {auto.hint}</p>}
      {showMeta && state !== "needs" && fromAi && auto?.evidence && auto.confidence !== undefined && (
        <p className="text-xs text-ink-2" data-testid="ai-reason">
          <span className="font-medium text-accent">AI · {aiPct({ confidence: auto.confidence })}:</span> {auto.evidence}
        </p>
      )}
      {showMeta && state !== "needs" && !fromAi && (props.evidence ?? (auto?.evidence && <p className="truncate font-mono text-[0.6875rem] text-ink-3" title={auto.evidence}>{auto.evidence}</p>))}
    </div>
  );
}

/** Short stable hash so DOM ids stay unique per key without embedding long titles. */
function hashKey(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}
