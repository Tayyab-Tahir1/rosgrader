"use client";

import { CircleCheck, Columns2, ListChecks, PanelRight, Send } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useId, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import type { AiRowNote } from "@/lib/rubrics/ai-fill";
import { type Answers, type AnswerValue, type Item, own, type Rubric, type Section, type Unit, unitsOf } from "@/lib/rubrics/model";
import { SCORE_CEILING, sheetTotals } from "@/lib/grades/score";
import { bonusKeys, isBonusText, validateAnswers } from "@/lib/rubrics/scoring";
import {
  answerForDigit,
  type AutoAnswer,
  type AutoAnswers,
  defaultFilter,
  inFilter,
  nextNeedingInput,
  type SheetFilter,
  stateOf,
  summarize,
} from "@/lib/rubrics/sheet";
import { cn } from "@/lib/utils";
import { MediaList, type MediaUrl } from "./SheetMedia";
import { SheetScore } from "./SheetScore";
import { type SheetZone, SheetUnit, ZONE_CLASS, ZoneChip } from "./SheetUnit";
import type { StudentCodeAssist } from "./StudentCodeField";

export type SheetLayout = "panel" | "full";

export interface GradingSheetProps {
  rubric: Rubric;
  answers: Answers;
  /** Checker suggestions keyed by unit key; rows without one are "needs you". */
  autoAnswers?: AutoAnswers;
  mode: "view" | "complete";
  /** Side panel next to code/screenshots (dense) or the full, form-like sheet. */
  layout?: SheetLayout;
  onLayoutChange?: (layout: SheetLayout) => void;
  onChange?: (answers: Answers) => void;
  onSubmit?: (answers: Answers) => void;
  submitLabel?: string;
  submitting?: boolean;
  /** View mode: "Submitted by … · time" (and anything else the host wants in the header). */
  submittedInfo?: ReactNode;
  headerExtra?: ReactNode;
  /** Keys the app fills itself (grader / student code): shown read-only. */
  lockedKeys?: readonly string[];
  mediaUrl?: MediaUrl;
  onEvidence?: (key: string, auto: AutoAnswer) => void;
  /** S40: each row's AI marker (complete mode); a row's "Use AI answer" goes through `onChange`. */
  aiNotes?: Record<string, AiRowNote>;
  /** S40: while an AI run is under way, the rows it may change ("AI checking…"). */
  aiChecking?: ReadonlySet<string>;
  /** S44: the Student item is editable while grading — the student's code on record, and "Get from Moodle". */
  studentCode?: StudentCodeAssist;
  renderEvidence?: (key: string, auto: AutoAnswer) => ReactNode;
  /** Show option points and the running total (off for graders who shouldn't see weights). */
  showPoints?: boolean;
  /** S53: the task's maximum (at most 100); the shown total never exceeds it. */
  scoreCap?: number;
  footerNote?: ReactNode;
  className?: string;
}

const FILTERS: { id: SheetFilter; label: string }[] = [
  { id: "needs", label: "Needs you" },
  { id: "auto", label: "Auto — verify" },
  { id: "edited", label: "Edited" },
  { id: "all", label: "All" },
];

const isAnswerableItem = (i: Item) => i.type !== "text_block" && i.type !== "media_block";

function unitElements(root: HTMLElement | null): HTMLElement[] {
  return root ? Array.from(root.querySelectorAll<HTMLElement>("[data-unit-key]")) : [];
}

/**
 * The grading sheet — every item type, images and videos at their form positions, Google-Form-like
 * sections. `complete` mode: filter tabs, progress, auto/edited/needs-you rows with undo, keyboard
 * (1–9 option, n/p next/previous row needing input) and Submit gated on every required item.
 * `view` mode: read-only with a "Submitted by … · time" slot. Stateless: the host owns `answers`.
 */
export function GradingSheet(props: GradingSheetProps) {
  const { rubric, answers, mode, layout = "panel", showPoints = false } = props;
  const auto = useMemo(() => props.autoAnswers ?? {}, [props.autoAnswers]);
  const units = useMemo(() => unitsOf(rubric), [rubric]);
  const unitByKey = useMemo(() => new Map(units.map((u) => [u.key, u])), [units]);
  const locked = useMemo(() => new Set(props.lockedKeys ?? []), [props.lockedKeys]);
  const readOnly = mode === "view";
  const dense = layout === "panel";
  const summary = summarize(units, answers, auto);
  const [filter, setFilter] = useState<SheetFilter>(() => (readOnly ? "all" : defaultFilter(summarize(units, answers, auto))));
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [showMissing, setShowMissing] = useState(false);
  const rootRef = useRef<HTMLElement>(null);
  const ids = useId();
  const validation = validateAnswers(rubric, answers);
  const missingKeys = new Set(validation.missing.map((m) => m.key));
  const score = showPoints ? sheetTotals(rubric, answers, props.scoreCap ?? SCORE_CEILING) : null;
  const bonus = useMemo(() => bonusKeys(rubric), [rubric]);
  const zoneOf = (unit: Unit): SheetZone | undefined =>
    bonus.has(unit.key) ? "bonus" : unit.role === "student_comment" ? "comment" : unit.role === "teacher_comment" ? "teacher_comment" : undefined;
  const effectiveFilter: SheetFilter = readOnly ? "all" : filter;
  // rows get their auto/needs-you chips once anything helps with the sheet: the checker, or an AI run (S43)
  const assisted = Object.keys(auto).length > 0 || Object.keys(props.aiNotes ?? {}).length > 0 || (props.aiChecking?.size ?? 0) > 0;
  // the Student item while grading (S44): the app fills it, the grader may edit it
  const editableCode = (u: Unit) => u.role === "student_code" && Boolean(props.studentCode) && !readOnly;
  // with no code on record when the sheet opened it needs the grader, and stays under Needs you for the visit once
  // typed or found (a row never vanishes under the grader's cursor)
  const [codeMissingAtOpen] = useState(() => props.studentCode?.recorded === null);
  // App-filled identity rows never "need you"; they only appear under All.
  const identityRow = (u: Unit) => locked.has(u.key) || (editableCode(u) && !codeMissingAtOpen);
  const visible = (u: Unit) => (identityRow(u) ? effectiveFilter === "all" : inFilter(effectiveFilter, u, answers, auto));

  const setAnswer = (key: string, value: AnswerValue) => {
    if (readOnly || locked.has(key)) return;
    props.onChange?.({ ...answers, [key]: value });
  };
  const undo = (key: string) => {
    const a = own(auto, key);
    if (a?.answer !== undefined) setAnswer(key, a.answer);
  };

  const focusUnit = (key: string) => {
    const unit = unitByKey.get(key);
    if (unit && !visible(unit)) setFilter("all");
    setActiveKey(key);
    requestAnimationFrame(() => {
      const el = unitElements(rootRef.current).find((e) => e.dataset.unitKey === key);
      if (!el) return;
      el.scrollIntoView?.({ block: "nearest" });
      const control = el.querySelector<HTMLElement>("input:checked") ?? el.querySelector<HTMLElement>("input, textarea, select");
      (control ?? el).focus({ preventScroll: true });
    });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (readOnly || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target as HTMLElement;
    const typing =
      t.tagName === "TEXTAREA" ||
      t.tagName === "SELECT" ||
      t.isContentEditable ||
      (t.tagName === "INPUT" && !["radio", "checkbox"].includes((t as HTMLInputElement).type));
    if (typing) return;
    if (/^[1-9]$/.test(e.key) && activeKey) {
      const unit = unitByKey.get(activeKey);
      if (!unit || locked.has(unit.key)) return;
      const next = answerForDigit(unit, own(answers, unit.key), Number(e.key));
      if (next !== null) {
        e.preventDefault();
        setAnswer(unit.key, next);
      }
      return;
    }
    if (e.key === "n" || e.key === "p") {
      const key = nextNeedingInput(units, answers, activeKey, e.key === "n" ? 1 : -1, visible);
      if (key) {
        e.preventDefault();
        focusUnit(key);
      }
    }
  };

  const renderUnit = (unit: Unit, label: string, description?: string, children?: ReactNode, zoneChip = true) => {
    const a = own(auto, unit.key);
    const state = stateOf(unit, answers, auto);
    return (
      <SheetUnit
        key={unit.key}
        unit={unit}
        label={label}
        description={description}
        value={own(answers, unit.key)}
        state={state}
        auto={a}
        readOnly={readOnly}
        locked={locked.has(unit.key)}
        active={activeKey === unit.key}
        showMeta={!readOnly && (a !== undefined || assisted) && !editableCode(unit)}
        showPoints={showPoints}
        missing={showMissing && missingKeys.has(unit.key)}
        dense={dense}
        mediaUrl={props.mediaUrl}
        evidence={a && a.source !== "ai" && props.renderEvidence ? props.renderEvidence(unit.key, a) : undefined}
        onChange={(v) => setAnswer(unit.key, v)}
        onUndo={() => undo(unit.key)}
        ai={readOnly ? undefined : props.aiNotes?.[unit.key]}
        aiChecking={!readOnly && (props.aiChecking?.has(unit.key) ?? false)}
        onUseAi={(v) => setAnswer(unit.key, v)}
        studentCode={editableCode(unit) ? props.studentCode : undefined}
        zone={zoneOf(unit)}
        zoneChip={zoneChip}
        onEvidence={a && a.source !== "ai" && props.onEvidence ? () => props.onEvidence?.(unit.key, a) : undefined}
        onActivate={() => setActiveKey(unit.key)}
      >
        {children}
      </SheetUnit>
    );
  };

  const renderItem = (section: Section, item: Item, sectionHasVisible: boolean): ReactNode => {
    const pad = dense ? "px-4" : "px-5";
    if (item.type === "text_block" || item.type === "media_block") {
      if (!sectionHasVisible) return null;
      return (
        <div key={item.id} className={cn("grid gap-2 py-3", pad)}>
          {item.title && <p className={cn("font-semibold", dense ? "text-xs" : "text-sm")}>{item.title}</p>}
          {item.description && <p className="text-xs whitespace-pre-line text-ink-2">{item.description}</p>}
          <MediaList media={item.media} mediaUrl={props.mediaUrl} compact={dense} />
        </div>
      );
    }
    const itemUnits = units.filter((u) => u.itemId === item.id && u.sectionId === section.id);
    const shown = itemUnits.filter(visible);
    if (shown.length === 0) return null;
    if (item.type === "grid") {
      const showTitle = item.title.trim() !== section.title.trim();
      // a grid titled as a bonus part is one tinted block; its title carries the chip, not every row
      const bonusGrid = isBonusText(item.title) || isBonusText(section.title);
      return (
        <fieldset key={item.id} className={cn("min-w-0 border-t border-rule first:border-t-0", bonusGrid && ZONE_CLASS.bonus)} data-zone={bonusGrid ? "bonus" : undefined}>
          <legend className="sr-only">{item.title}</legend>
          {(showTitle || item.description || item.media?.length) && (
            <div className={cn("grid gap-2 pt-3 pb-1", pad)}>
              {showTitle && (
                <p className={cn("leading-snug font-semibold", dense ? "text-xs" : "text-sm")} aria-hidden>
                  {bonusGrid && <ZoneChip zone="bonus" />}
                  {item.title}
                </p>
              )}
              {item.description && <p className="text-xs whitespace-pre-line text-ink-2">{item.description}</p>}
              <MediaList media={item.media} mediaUrl={props.mediaUrl} compact={dense} />
            </div>
          )}
          {shown.map((u) => renderUnit(u, u.row ?? u.title, undefined, undefined, !(bonusGrid && showTitle)))}
        </fieldset>
      );
    }
    const media = item.media?.length ? <MediaList media={item.media} mediaUrl={props.mediaUrl} compact={dense} /> : undefined;
    return (
      <div key={item.id} className="border-t border-rule first:border-t-0">
        {renderUnit(shown[0], item.title, item.description, media)}
      </div>
    );
  };

  const sections = rubric.sections.map((section) => {
    const sectionUnits = units.filter((u) => u.sectionId === section.id);
    const hasVisible = effectiveFilter === "all" || sectionUnits.some(visible);
    if (!hasVisible) return null;
    const body = section.items.map((item) => renderItem(section, item, hasVisible)).filter(Boolean);
    if (body.length === 0 && !section.description && !section.media?.length) return null;
    return (
      <section
        key={section.id}
        aria-labelledby={`${ids}-${section.id}`}
        className={cn(dense ? "border-t border-rule" : "overflow-hidden rounded-[var(--panel-radius)] border border-rule bg-surface")}
        data-testid="sheet-section"
      >
        <header className={cn("grid gap-1.5", dense ? "px-4 pt-4 pb-2" : "border-b border-rule bg-sunken/60 px-5 py-4")}>
          <h3 id={`${ids}-${section.id}`} className={cn("leading-snug font-semibold", dense ? "text-[0.8125rem]" : "text-base")}>
            {section.title || "Untitled section"}
          </h3>
          {section.description && <p className="text-xs whitespace-pre-line text-ink-2">{section.description}</p>}
          <MediaList media={section.media} mediaUrl={props.mediaUrl} compact={dense} />
        </header>
        <div>{body}</div>
      </section>
    );
  });
  const anyVisible = sections.some(Boolean);
  const answerable = rubric.sections.some((s) => s.items.some(isAnswerableItem));

  return (
    <section
      ref={rootRef}
      aria-label={`Grading sheet: ${rubric.title}`}
      onKeyDown={onKeyDown}
      className={cn("flex min-h-0 flex-col", !dense && "mx-auto w-full max-w-3xl", props.className)}
      data-testid="grading-sheet"
      data-mode={mode}
    >
      <header className={cn("grid gap-2", dense ? "px-4 pt-4 pb-2" : "pb-4")}>
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <h2 className={cn("font-semibold tracking-[-0.01em]", dense ? "text-[0.8125rem]" : "text-xl")}>{rubric.title}</h2>
          <span className="font-mono text-[0.6875rem] text-ink-3">
            v{rubric.version} · {rubric.status}
          </span>
        </div>
        {!dense && rubric.description && <p className="text-sm whitespace-pre-line text-ink-2">{rubric.description}</p>}
        {readOnly && props.submittedInfo && (
          <p className="flex items-center gap-1.5 text-xs text-ink-2" data-testid="submitted-info">
            <CircleCheck className="size-3.5 text-graded" aria-hidden />
            {props.submittedInfo}
          </p>
        )}
        {answerable && (
          <div className="grid gap-1">
            <p className="font-mono text-xs text-ink-2 tabular-nums" data-testid="sheet-progress" aria-live="polite">
              {summary.answered}/{summary.total} answered
              {!readOnly && (
                <>
                  {" · "}
                  {summary.requiredLeft === 0 ? <span className="text-pass">all required answered</span> : <span className="text-needs-human">{summary.requiredLeft} left</span>}
                </>
              )}
              {score && (
                <>
                  {" · "}
                  <SheetScore totals={score} variant="inline" />
                </>
              )}
            </p>
            <div className="h-1 overflow-hidden rounded-full bg-sunken" aria-hidden>
              <div className="h-full bg-accent transition-[width] duration-200" style={{ width: `${summary.total ? (summary.answered / summary.total) * 100 : 0}%` }} />
            </div>
          </div>
        )}
        {(props.onLayoutChange || props.headerExtra) && (
          <div className="flex flex-wrap items-center gap-2">
            {props.onLayoutChange && (
              <div role="group" aria-label="Sheet layout" className="inline-flex rounded-[var(--control-radius)] border border-rule-strong p-0.5">
                {(
                  [
                    ["panel", "Side panel", PanelRight],
                    ["full", "Full sheet", Columns2],
                  ] as const
                ).map(([id, label, Icon]) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={layout === id}
                    onClick={() => props.onLayoutChange?.(id)}
                    className={cn("inline-flex h-7 items-center gap-1 rounded-[var(--p-radius-1)] px-2 text-xs", layout === id ? "bg-ink text-bg" : "text-ink-2 hover:text-ink")}
                  >
                    <Icon className="size-3.5" aria-hidden /> {label}
                  </button>
                ))}
              </div>
            )}
            {props.headerExtra}
          </div>
        )}
      </header>

      {!readOnly && answerable && (
        <div role="tablist" aria-label="Filter rows" className={cn("flex items-stretch gap-0 overflow-x-auto border-b border-rule", dense ? "px-2" : "")}>
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              role="tab"
              id={`${ids}-tab-${f.id}`}
              aria-selected={filter === f.id}
              aria-controls={`${ids}-rows`}
              onClick={() => setFilter(f.id)}
              className={cn(
                "-mb-px inline-flex h-9 items-center gap-1.5 border-b-2 border-transparent px-2.5 text-[0.8125rem] font-medium whitespace-nowrap text-ink-2 transition-colors hover:text-ink",
                filter === f.id && "border-accent text-ink",
              )}
            >
              {f.label}
              <span className={cn("rounded-[var(--p-radius-1)] px-1 font-mono text-[0.6875rem] tabular-nums", f.id === "needs" && summary.counts.needs > 0 ? "bg-needs-human-bg text-needs-human" : "bg-sunken text-ink-2")}>
                {summary.counts[f.id]}
              </span>
            </button>
          ))}
        </div>
      )}

      <div
        id={`${ids}-rows`}
        role={readOnly ? undefined : "tabpanel"}
        aria-labelledby={readOnly ? undefined : `${ids}-tab-${filter}`}
        className={cn("min-h-0 flex-1", dense ? "" : "grid gap-4 pt-4")}
      >
        {anyVisible ? (
          sections
        ) : (
          <p className="flex items-center gap-2 px-4 py-8 text-sm text-ink-2" data-testid="sheet-empty">
            <ListChecks className="size-4 text-ink-3" aria-hidden />
            {filter === "needs" ? "Nothing needs you — every row has a checker answer." : filter === "edited" ? "No auto answers changed." : "No rows here."}
          </p>
        )}
      </div>

      {!readOnly && answerable && (
        <footer className={cn("sticky bottom-0 z-10 grid gap-2 border-t border-rule bg-surface/95 py-3 backdrop-blur", dense ? "px-4" : "mt-4 rounded-[var(--panel-radius)] border px-5")}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 text-xs text-ink-2">
              {validation.ok ? (
                <span className="inline-flex items-center gap-1 text-pass">
                  <CircleCheck className="size-3.5" aria-hidden /> Every required item is answered
                </span>
              ) : (
                <button type="button" onClick={() => setShowMissing((v) => !v)} aria-expanded={showMissing} aria-controls={`${ids}-missing`} className="text-left text-needs-human underline-offset-2 hover:underline">
                  {validation.missing.length > 0
                    ? `${validation.missing.length} required ${validation.missing.length === 1 ? "item" : "items"} left — ${showMissing ? "hide" : "show"}`
                    : "Some answers don't match the sheet's options"}
                </button>
              )}
              {props.footerNote && <div className="mt-0.5 text-ink-3">{props.footerNote}</div>}
            </div>
            <Button onClick={() => props.onSubmit?.(answers)} disabled={!validation.ok || props.submitting || !props.onSubmit} data-testid="sheet-submit">
              <Send aria-hidden /> {props.submitLabel ?? "Submit grade"}
            </Button>
          </div>
          {showMissing && !validation.ok && (
            <ul id={`${ids}-missing`} className="grid max-h-40 gap-0.5 overflow-auto text-xs" data-testid="missing-list">
              {validation.missing.map((m) => (
                <li key={m.key}>
                  <button type="button" className="w-full truncate rounded-[var(--p-radius-1)] px-1 py-0.5 text-left text-ink-2 hover:bg-sunken hover:text-ink" onClick={() => focusUnit(m.key)}>
                    {m.row ? `${m.title} — ${m.row}` : m.title}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="hidden text-[0.6875rem] text-ink-3 sm:block">
            <Kbd>1</Kbd>–<Kbd>9</Kbd> pick an option · <Kbd>n</Kbd> / <Kbd>p</Kbd> next / previous row needing input
          </p>
        </footer>
      )}
    </section>
  );
}
