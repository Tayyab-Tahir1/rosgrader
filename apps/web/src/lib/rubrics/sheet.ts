import { type Answers, type AnswerValue, own, type Rubric, setOwn, type Unit, unitsOf } from "./model";
import { isAnswered } from "./scoring";

/**
 * Pure state of the grading sheet in "complete" mode: which rows the checker pre-answered, which the grader
 * changed, which still need a human, and the counts shown on the filter tabs. The component (and S4's
 * review workspace) render from this; tests pin the rules here.
 */

/** A checker suggestion for one unit (from the S3 report, keyed by the unit's `key`). */
export interface AutoAnswer {
  answer?: AnswerValue;
  /** 0–1; drives the confidence dot. */
  confidence?: number;
  /** `needs_human` rows with confidence < 0.5 are never pre-selected. */
  basis?: "auto" | "needs_human";
  /** One-line evidence ("wheel spacing 0.35 m in robot.urdf.xacro:42"). */
  evidence?: string;
  /** Hint for a row that needs a human. */
  hint?: string;
  /** S43: the answer is the AI's (its reason is `evidence`), on a row the checker didn't answer. */
  source?: "ai";
}
export type AutoAnswers = Record<string, AutoAnswer>;

export type Origin = "auto" | "needs";
export type UnitState = "auto" | "edited" | "needs";
export type SheetFilter = "needs" | "auto" | "edited" | "all";

/** A suggestion counts as a pre-answer unless it is a low-confidence "needs human" guess. */
export function usableAuto(a: AutoAnswer | undefined): a is AutoAnswer & { answer: AnswerValue } {
  if (!a || a.answer === undefined) return false;
  if (a.basis === "needs_human" && (a.confidence ?? 0) < 0.5) return false;
  return true;
}

export function sameAnswer(a: AnswerValue | undefined, b: AnswerValue | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  if (Array.isArray(a) || Array.isArray(b)) {
    const x = [...(Array.isArray(a) ? a : [a])].sort();
    const y = [...(Array.isArray(b) ? b : [b])].sort();
    return x.length === y.length && x.every((v, i) => v === y[i]);
  }
  return a === b;
}

export function originOf(unit: Pick<Unit, "key">, auto: AutoAnswers): Origin {
  return usableAuto(own(auto, unit.key)) ? "auto" : "needs";
}

export function stateOf(unit: Pick<Unit, "key">, answers: Answers, auto: AutoAnswers): UnitState {
  const a = own(auto, unit.key);
  if (!usableAuto(a)) return "needs";
  return sameAnswer(own(answers, unit.key), a.answer) ? "auto" : "edited";
}

/** Initial answers for a fresh sheet: every usable checker suggestion pre-selected. */
export function seedAnswers(rubric: Pick<Rubric, "sections">, auto: AutoAnswers, existing: Answers = {}): Answers {
  const out: Answers = { ...existing };
  for (const unit of unitsOf(rubric)) {
    const a = own(auto, unit.key);
    if (own(out, unit.key) === undefined && usableAuto(a)) setOwn(out, unit.key, a.answer);
  }
  return out;
}

export interface SheetSummary {
  total: number;
  answered: number;
  requiredLeft: number;
  counts: Record<SheetFilter, number>;
  /** Grader-facing summary for the submit dialog: "27 auto kept · 3 edited · 2 answered manually". */
  autoKept: number;
  edited: number;
  manual: number;
}

export function summarize(units: Unit[], answers: Answers, auto: AutoAnswers): SheetSummary {
  let answered = 0;
  let requiredLeft = 0;
  let needsLeft = 0;
  let autoOrigin = 0;
  let edited = 0;
  let autoKept = 0;
  let manual = 0;
  for (const u of units) {
    const done = isAnswered(u, own(answers, u.key));
    if (done) answered += 1;
    else if (u.required) requiredLeft += 1;
    const state = stateOf(u, answers, auto);
    if (state === "needs") {
      if (!done) needsLeft += 1;
      else manual += 1;
    } else {
      autoOrigin += 1;
      if (state === "edited") edited += 1;
      else autoKept += 1;
    }
  }
  return {
    total: units.length,
    answered,
    requiredLeft,
    counts: { needs: needsLeft, auto: autoOrigin, edited, all: units.length },
    autoKept,
    edited,
    manual,
  };
}

/**
 * Whether a unit is listed under a filter tab. "Needs you" and "Auto — verify" are fixed by origin so a row
 * never vanishes under the grader's cursor; "Edited" follows the live answers.
 */
export function inFilter(filter: SheetFilter, unit: Unit, answers: Answers, auto: AutoAnswers): boolean {
  if (filter === "all") return true;
  if (filter === "edited") return stateOf(unit, answers, auto) === "edited";
  return originOf(unit, auto) === filter;
}

export function defaultFilter(summary: SheetSummary): SheetFilter {
  return summary.counts.needs > 0 ? "needs" : "all";
}

/**
 * Next (dir = 1) or previous (dir = −1) unit needing input after `fromKey`, wrapping; null when none.
 * "Needing input" = required and unanswered (optional rows are skipped unless nothing is required).
 */
export function nextNeedingInput(units: Unit[], answers: Answers, fromKey: string | null, dir: 1 | -1, visible?: (u: Unit) => boolean): string | null {
  const anyRequired = units.some((u) => u.required);
  const pool = units.filter((u) => (visible ? visible(u) : true) && (u.required || !anyRequired || u.key === fromKey));
  if (pool.length === 0) return null;
  const start = fromKey === null ? (dir === 1 ? -1 : pool.length) : pool.findIndex((u) => u.key === fromKey);
  for (let step = 1; step <= pool.length; step++) {
    const i = (((start + dir * step) % pool.length) + pool.length) % pool.length;
    const u = pool[i];
    if (!isAnswered(u, own(answers, u.key))) return u.key;
  }
  return null;
}

/** Keyboard "1–9" on a unit: the option label for that digit, or null. Multi-choice toggles it. */
export function answerForDigit(unit: Unit, current: AnswerValue | undefined, digit: number): AnswerValue | null {
  const option = unit.options[digit - 1];
  if (!option) return null;
  if (unit.kind !== "multi_choice") return option.label;
  const selected = Array.isArray(current) ? current : current ? [current] : [];
  return selected.includes(option.label) ? selected.filter((l) => l !== option.label) : [...selected, option.label];
}

export function formatAnswer(a: AnswerValue | undefined): string {
  if (a === undefined) return "—";
  return Array.isArray(a) ? (a.length ? a.join(", ") : "nothing") : a;
}
