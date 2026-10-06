"use client";

import { FileSearch, RotateCcw } from "lucide-react";
import type { ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import type { AnswerValue, Unit } from "@/lib/rubrics/model";
import { type AutoAnswer, formatAnswer, type UnitState } from "@/lib/rubrics/sheet";
import { cn } from "@/lib/utils";
import { MediaFigure, type MediaUrl } from "./SheetMedia";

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
  evidence?: ReactNode;
  onEvidence?: () => void;
}

/** Right-hand meta: confidence dot + auto/edited/needs-you chip + evidence opener. */
export function UnitMeta({ state, auto, onEvidence }: UnitMetaProps) {
  const pct = auto?.confidence === undefined ? null : Math.round(auto.confidence * 100);
  return (
    <span className="flex shrink-0 items-center gap-1.5">
      {state !== "needs" && (
        <span
          role="img"
          className={cn("size-2 rounded-full", confidenceClass(auto?.confidence))}
          aria-label={pct === null ? "No confidence given" : `Checker confidence ${pct} percent`}
          title={pct === null ? "No confidence given" : `Checker confidence ${pct} %`}
        />
      )}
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
          {current} — not on this list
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
}

/** One answerable row: label + meta, "edited · auto said X" with undo, the control, hint/evidence. */
export function SheetUnit(props: SheetUnitProps) {
  const { unit, label, value, state, auto, readOnly, locked, active, showMeta, missing, dense } = props;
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
      onFocusCapture={props.onActivate}
      onPointerDown={props.onActivate}
      className={cn(
        "grid gap-1.5 outline-none",
        dense ? "px-4 py-2" : "px-5 py-3",
        needsAccent && "bg-needs-human-bg/40 shadow-[inset_2px_0_0_var(--status-needs-human)]",
        active && !readOnly && "ring-1 ring-focus/50 ring-inset",
        missing && "shadow-[inset_2px_0_0_var(--danger)]",
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <p id={labelId} className={cn("leading-snug", dense ? "text-[0.8125rem]" : "text-sm")}>
          {label}
          {unit.required && !readOnly && (
            <span className="ml-0.5 text-danger" aria-hidden>
              *
            </span>
          )}
          {unit.required && !readOnly && <span className="sr-only"> (required)</span>}
        </p>
        {showMeta && !locked && <UnitMeta state={state} auto={auto} onEvidence={props.onEvidence} />}
        {locked && <span className="shrink-0 rounded-[var(--p-radius-1)] bg-sunken px-1 text-[0.6875rem] text-ink-2">filled by the app</span>}
      </div>
      {props.description && <p className="text-xs whitespace-pre-line text-ink-2">{props.description}</p>}
      {props.children}
      {state === "edited" && auto && (
        <p className="flex flex-wrap items-center gap-1.5 text-xs text-warn" data-testid="edited-note">
          edited · auto said <span className="font-medium">{formatAnswer(auto.answer)}</span>
          {!readOnly && (
            <button type="button" onClick={props.onUndo} className="inline-flex items-center gap-1 rounded-[var(--p-radius-1)] px-1 text-accent hover:bg-accent-soft hover:text-accent-hover" aria-label={`Undo — back to auto answer ${formatAnswer(auto.answer)}`}>
              <RotateCcw className="size-3" aria-hidden /> Undo
            </button>
          )}
        </p>
      )}
      <Control unit={unit} name={name} labelId={labelId} value={value} readOnly={readOnly || locked} showPoints={props.showPoints} onChange={props.onChange} mediaUrl={props.mediaUrl} />
      {showMeta && state === "needs" && auto?.hint && !readOnly && <p className="text-xs text-needs-human">Hint: {auto.hint}</p>}
      {showMeta && state !== "needs" && (props.evidence ?? (auto?.evidence && <p className="truncate font-mono text-[0.6875rem] text-ink-3" title={auto.evidence}>{auto.evidence}</p>))}
    </div>
  );
}

/** Short stable hash so DOM ids stay unique per key without embedding long titles. */
function hashKey(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}
