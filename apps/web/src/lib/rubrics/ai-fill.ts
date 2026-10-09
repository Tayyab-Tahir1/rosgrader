import { type Answers, type AnswerValue, own, setOwn, type Unit } from "./model";
import { type AutoAnswer, type AutoAnswers, sameAnswer, usableAuto } from "./sheet";

/**
 * S40: the AI's answers on the grading sheet. An AI run answers the rows that need the grader and cross-checks the
 * checker's own answers; this module decides what goes into the sheet (pure, so the rules are pinned by tests):
 *
 * - a row that needs the grader and is still empty gets the AI's option when it is at least
 *   {@link AI_OVERRIDE_CONFIDENCE} sure (S41; below that it is offered, not filled);
 * - a checker answer the grader hasn't changed is replaced only when the AI disagrees with at least
 *   {@link AI_OVERRIDE_CONFIDENCE} confidence and says why; otherwise the checker's answer stays and the row shows
 *   "AI disagrees";
 * - the grader's own answers are never overwritten: rows they set since the sheet opened, and (when they saved a draft
 *   before) rows holding the checker's answer. "Run again" may update a row that still holds the earlier run's answer,
 *   and clears a "needs you" row the new run no longer answers.
 */

/** The AI fills a row, or replaces a checker answer (then only with a reason), only at this confidence or above. */
export const AI_OVERRIDE_CONFIDENCE = 0.7;

/** One row the AI answered: its option exactly as the sheet spells it. */
export interface AiPick {
  key: string;
  option: string;
  confidence: number;
  reason: string;
}

/**
 * How a row stands against the AI's answer, for the marker on the row:
 * - `filled`: a row that needed the grader holds the AI's option;
 * - `changed`: the AI replaced the checker's answer (the row shows both);
 * - `agrees`: the AI picked the checker's answer;
 * - `disagrees`: the AI picked another option than the checker, which was kept (low confidence, no reason, or the
 *   grader's own answer is in the row);
 * - `suggests`: a row that needed the grader holds another answer than the AI's (the grader's own).
 */
export type AiRowStatus = "filled" | "changed" | "agrees" | "disagrees" | "suggests";

export interface AiRowNote {
  option: string;
  /** The value the row gets when the grader takes the AI's answer (a one-item list for a multi-choice row). */
  value: AnswerValue;
  confidence: number;
  reason: string;
  status: AiRowStatus;
  /** The checker's answer, when the row had one. */
  checker?: AnswerValue;
  /** Why an answer that isn't in the row wasn't used: the AI wasn't sure enough, or the row holds the grader's answer. */
  notUsed?: "unsure" | "yours";
}

const isEmpty = (v: AnswerValue | undefined) => v === undefined || v === "" || (Array.isArray(v) && v.length === 0);

const valueOf = (unit: Pick<Unit, "kind">, option: string): AnswerValue => (unit.kind === "multi_choice" ? [option] : option);

/** What the AI would put in the row, or null when it leaves the checker's answer. */
function proposed(unit: Pick<Unit, "key" | "kind">, auto: AutoAnswers, pick: AiPick): AnswerValue | null {
  const a = own(auto, unit.key);
  const value = valueOf(unit, pick.option);
  if (!usableAuto(a)) return pick.confidence >= AI_OVERRIDE_CONFIDENCE ? value : null;
  if (sameAnswer(a.answer, value)) return null;
  return pick.confidence >= AI_OVERRIDE_CONFIDENCE && pick.reason.trim() ? value : null;
}

export interface ApplyOptions {
  /** Rows the app fills (grader/student codes): never touched. */
  locked: readonly string[];
  /** Rows the grader set since the sheet opened (an answer, Undo, "Accept all auto"): never touched. */
  touched?: ReadonlySet<string>;
  /** The run this one replaces ("Run again"): a row still holding its answer is not the grader's own. */
  previous?: readonly AiPick[];
  /**
   * The grader saved a draft before: a row holding the checker's answer may be their own choice, so only rows that are
   * empty, or that still hold the earlier run's answer, are updated.
   */
  checkerMayBeGraders?: boolean;
}

/** The sheet's answers with the AI run applied: a new object when a row changed, else `answers` itself (never mutated). */
export function applyAiPicks(units: readonly Unit[], answers: Answers, auto: AutoAnswers, picks: readonly AiPick[], opts: ApplyOptions): Answers {
  const out: Answers = { ...answers };
  let changed = false;
  const byKey = new Map(units.map((u) => [u.key, u]));
  const locked = new Set(opts.locked);
  const fresh = new Map(picks.map((p) => [p.key, p]));
  const before = new Map((opts.previous ?? []).map((p) => [p.key, p]));
  for (const key of new Set([...fresh.keys(), ...before.keys()])) {
    const unit = byKey.get(key);
    if (!unit || locked.has(key) || opts.touched?.has(key) || unit.options.length === 0) continue;
    const a = own(auto, key);
    const checker = usableAuto(a) ? a.answer : undefined;
    const current = own(out, key);
    const prev = before.get(key);
    const earlierAi = prev ? (proposed(unit, auto, prev) ?? undefined) : undefined;
    const heldByAi = earlierAi !== undefined && sameAnswer(current, earlierAi);
    const notTheGraders = isEmpty(current) || heldByAi || (!opts.checkerMayBeGraders && checker !== undefined && sameAnswer(current, checker));
    if (!notTheGraders) continue;
    const pick = fresh.get(key);
    // the new run's answer for the row; with none, an auto row goes back to the checker's answer
    const target = (pick ? proposed(unit, auto, pick) : null) ?? checker;
    if (target === undefined) {
      // a row that needs the grader, which the new run no longer answers: the earlier run's answer goes
      if (heldByAi) {
        delete out[key];
        changed = true;
      }
      continue;
    }
    if (!sameAnswer(current, target)) {
      setOwn(out, key, target);
      changed = true;
    }
  }
  return changed ? out : answers;
}

/**
 * Each row's AI marker against the sheet's current answers. A row the grader moved away from an answer the AI and the
 * checker agree on gets none (its "edited · auto said" note offers the way back); a multi-choice row whose selection
 * already holds the AI's option gets none either, and one that doesn't is offered the option added to it.
 */
export function aiNotes(units: readonly Unit[], answers: Answers, auto: AutoAnswers, picks: readonly AiPick[]): Record<string, AiRowNote> {
  const byKey = new Map(units.map((u) => [u.key, u]));
  const out: Record<string, AiRowNote> = {};
  for (const pick of picks) {
    const unit = byKey.get(pick.key);
    if (!unit) continue;
    const a = own(auto, pick.key);
    const checker = usableAuto(a) ? a.answer : undefined;
    const value = valueOf(unit, pick.option);
    const current = own(answers, pick.key);
    let use = value;
    let status: AiRowStatus;
    if (checker !== undefined && sameAnswer(checker, value)) {
      if (!sameAnswer(current, value)) continue;
      status = "agrees";
    } else if (sameAnswer(current, value)) {
      status = checker === undefined ? "filled" : "changed";
    } else if (unit.kind === "multi_choice" && Array.isArray(current) && current.length > 0) {
      if (current.includes(pick.option)) continue;
      status = "suggests";
      use = [...current, pick.option];
    } else {
      status = checker === undefined ? "suggests" : "disagrees";
    }
    // an answer the rules would have put in the row, but the row holds something else: the grader's
    const notUsed = status === "suggests" || status === "disagrees" ? (proposed(unit, auto, pick) === null ? "unsure" : "yours") : undefined;
    out[pick.key] = { option: pick.option, value: use, confidence: pick.confidence, reason: pick.reason, status, ...(checker !== undefined ? { checker } : {}), ...(notUsed ? { notUsed } : {}) };
  }
  return out;
}

/**
 * S43: the sheet's auto answers with the AI's included, so an AI answer is treated like the checker's — listed under
 * "Auto — verify", marked with its confidence and reason, "edited · AI said" with Undo once the grader changes it, and
 * taken by "Accept all auto". Only the answers the AI fills by itself: confident ones ({@link AI_OVERRIDE_CONFIDENCE})
 * on rows the checker didn't answer. Where the checker answered, its answer stays the row's auto answer and the AI's
 * shows on the row as before. Returns `auto` itself when nothing is added (never mutated).
 */
export function withAiAnswers(units: readonly Unit[], auto: AutoAnswers, picks: readonly AiPick[], locked: readonly string[]): AutoAnswers {
  const byKey = new Map(units.map((u) => [u.key, u]));
  const out: AutoAnswers = { ...auto };
  let added = false;
  for (const pick of picks) {
    const unit = byKey.get(pick.key);
    if (!unit || locked.includes(pick.key) || usableAuto(own(auto, pick.key))) continue;
    if (pick.confidence < AI_OVERRIDE_CONFIDENCE || !unit.options.some((o) => o.label === pick.option)) continue;
    setOwn<AutoAnswer>(out, pick.key, { answer: valueOf(unit, pick.option), confidence: pick.confidence, basis: "auto", evidence: pick.reason, source: "ai" });
    added = true;
  }
  return added ? out : auto;
}
