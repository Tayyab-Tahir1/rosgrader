/**
 * Final score of a student's task result (PLAN §3 "Points"):
 *   final = override ?? (rubric score + Σ adjustments), clamped at 0 unless the task allows negatives, and — S52 — at
 *   the task's maximum (Moodle's): a sheet with bonus parts can reach more, but bonus points only fill points lost
 *   elsewhere (85 + 5 bonus = 90; 100 + 5 bonus = 100). An admin's override is taken as set.
 * Pure — the DB loaders live in `./repo.ts`.
 */
import type { Rubric } from "@/lib/rubrics/model";
import { type ScoreParts, scoreParts, scoreRubric, type UntrustedAnswers } from "@/lib/rubrics/scoring";

export interface AdjustmentLine {
  points: number;
  reason: string;
  kind: "manual" | "late_penalty";
}

export interface ScoreInput {
  /** Rubric score as saved with the grade; null when the student has no grade yet. */
  rubricScore: number | null;
  adjustments: readonly AdjustmentLine[];
  override: { value: number; reason: string } | null;
  allowNegative?: boolean;
  /** S52: the task's maximum; null/undefined = no cap (a scale, an ungraded assignment, not synced yet). */
  maxScore?: number | null;
}

export interface ScoreResult {
  rubricScore: number | null;
  adjustmentTotal: number;
  /** rubric + adjustments, before an override (null without a grade). */
  computed: number | null;
  /** What exports and Moodle publish use; null while there is neither a grade nor an override. */
  final: number | null;
  overridden: boolean;
  clampedAtZero: boolean;
  /** S52: rubric + adjustments went above the task's maximum and were brought down to it. */
  cappedAtMax: boolean;
  /** The maximum the cap used (null = none). */
  maxScore: number | null;
}

/** S53: no task is worth more than this, whatever the sheet (bonus parts) or Moodle says. */
export const SCORE_CEILING = 100;

/** The cap a task's scores get: Moodle's maximum when it is lower, else SCORE_CEILING (also when Moodle's is unknown). */
export function taskCap(moodleMax: number | null | undefined): number {
  return moodleMax !== null && moodleMax !== undefined && moodleMax > 0 ? Math.min(moodleMax, SCORE_CEILING) : SCORE_CEILING;
}

/** What a filled-in sheet counts for (S53): its total and best total, both at most `cap`, and the compulsory/bonus split. */
export interface SheetTotals {
  points: number;
  max: number;
  /** The sheet's own sum, bonus included (above `points` when capped). */
  raw: number;
  capped: boolean;
  parts: ScoreParts | null;
}

export function sheetTotals(rubric: Pick<Rubric, "sections">, answers: UntrustedAnswers, cap: number = SCORE_CEILING): SheetTotals {
  const s = scoreRubric(rubric, answers);
  return { points: Math.min(s.points, cap), max: Math.min(s.max, cap), raw: s.points, capped: s.points > cap, parts: scoreParts(rubric, answers) };
}

/** Round half away from zero to 2 decimals (scores are shown and exported with at most 2). */
export function round2(n: number): number {
  const r = Math.round((Math.abs(n) + Number.EPSILON) * 100) / 100;
  return n < 0 ? -r : r;
}

export function computeFinalScore(input: ScoreInput): ScoreResult {
  const adjustmentTotal = round2(input.adjustments.reduce((sum, a) => sum + a.points, 0));
  const raw = input.rubricScore === null ? null : round2(input.rubricScore + adjustmentTotal);
  const clampedAtZero = raw !== null && raw < 0 && !input.allowNegative;
  const floored = raw === null ? null : clampedAtZero ? 0 : raw;
  const maxScore = input.maxScore !== null && input.maxScore !== undefined && input.maxScore > 0 ? input.maxScore : null;
  const cappedAtMax = floored !== null && maxScore !== null && floored > maxScore;
  const computed = cappedAtMax ? maxScore : floored;
  const base = { rubricScore: input.rubricScore, adjustmentTotal, computed, clampedAtZero, cappedAtMax, maxScore };
  if (input.override) {
    const value = input.override.value < 0 && !input.allowNegative ? 0 : round2(input.override.value);
    return { ...base, final: value, overridden: true };
  }
  return { ...base, final: computed, overridden: false };
}

/** "9.5", "10", "-1.25" — compact score text for tables. */
export function formatPoints(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—";
  return String(round2(n));
}

/** "+2", "−1.5" with a real minus sign, for adjustment chips. */
export function formatDelta(n: number): string {
  const v = round2(n);
  return v > 0 ? `+${v}` : v < 0 ? `−${Math.abs(v)}` : "±0";
}
