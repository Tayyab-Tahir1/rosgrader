import { roundPoints } from "@/lib/rubrics/points";
import { normKey } from "./form-parser";
import type { Rubric } from "./form-types";

/** Weights keyed by `normKey(header)` — look up with `weightFor`. */
export type WeightMap = Map<string, number>;

export function parseNumber(cell: unknown): number | null {
  if (typeof cell === "number") return Number.isFinite(cell) ? cell : null;
  if (typeof cell !== "string") return null;
  const t = cell.trim().replace(/−/g, "-").replace(",", ".");
  if (!/^[+-]?\d+(\.\d+)?$/.test(t)) return null;
  return Number(t);
}

/** Build the weight map from the `Numeric` tab's first two rows (headers, then "Weights"). */
export function weightsFromRows(rows: unknown[][]): WeightMap {
  const [headers = [], weights = []] = rows;
  const out: WeightMap = new Map();
  headers.forEach((h, i) => {
    const key = typeof h === "string" ? normKey(h) : "";
    const w = parseNumber(weights[i]);
    if (key !== "" && w !== null) out.set(key, w);
  });
  return out;
}

export function weightFor(weights: WeightMap, rowKeyOrColumn: string): number | undefined {
  return weights.get(normKey(rowKeyOrColumn));
}

/**
 * Value of an answer in [0, 1] from its position in the option list: first option = 1 (best), last = 0,
 * evenly spaced in between ("Yes / Almost / No" → 1, 0.5, 0). An unknown answer counts as 0.
 */
export function answerValue(answer: string, options: string[]): number {
  const i = options.indexOf(answer);
  if (i < 0 || options.length < 2) return i === 0 ? 1 : 0;
  return 1 - i / (options.length - 1);
}

export interface ScoreLine {
  key: string;
  weight: number;
  value: number;
  contribution: number;
}

/**
 * Preview points for a set of answers. Assumed Numeric-tab semantics (to be verified against the real
 * formulas): a positive weight is a reward earned in proportion to how good the answer is
 * (`weight × value`); a negative weight is a penalty applied in proportion to how bad it is
 * (`weight × (1 − value)`). Answers whose key has no weight contribute nothing, and a blank answer
 * scores 0. The total is rounded with the shared `roundPoints` (2 decimals), exactly like native scoring.
 */
export function scoreFromWeights(
  weights: WeightMap,
  answers: Record<string, string>,
  rubric: Rubric,
): { points: number; lines: ScoreLine[] } {
  const options = new Map(rubric.units.map((u) => [normKey(u.rowKey), u.options]));
  const lines: ScoreLine[] = [];
  for (const [key, answer] of Object.entries(answers)) {
    // Decision 2026-09-30 (S8 fix round): a blank row scores 0 — no penalty, no credit.
    if (typeof answer !== "string" || answer.trim() === "") continue;
    const w = weightFor(weights, key);
    if (w === undefined || w === 0) continue;
    const value = answerValue(answer, options.get(normKey(key)) ?? []);
    const contribution = w > 0 ? w * value : w * (1 - value);
    lines.push({ key, weight: w, value, contribution });
  }
  const points = roundPoints(lines.reduce((s, l) => s + l.contribution, 0));
  return { points, lines };
}
