/**
 * Final score of a student's task result (PLAN §3 "Points"):
 *   final = override ?? (rubric score + Σ adjustments), clamped at 0 unless the task allows negatives.
 * Pure — the DB loaders live in `./repo.ts`.
 */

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
  const computed = raw === null ? null : clampedAtZero ? 0 : raw;
  if (input.override) {
    const value = input.override.value < 0 && !input.allowNegative ? 0 : round2(input.override.value);
    return { rubricScore: input.rubricScore, adjustmentTotal, computed, final: value, overridden: true, clampedAtZero };
  }
  return { rubricScore: input.rubricScore, adjustmentTotal, computed, final: computed, overridden: false, clampedAtZero };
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
