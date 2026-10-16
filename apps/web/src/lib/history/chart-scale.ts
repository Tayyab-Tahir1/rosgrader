/**
 * Axis numbers for the history charts (S46): OriginPro-style linear axes that start at 0 and end on a "nice" major
 * tick (1, 2, 2.5 or 5 × 10^k), with one minor tick between majors. Pure, so the charts stay server components.
 */

const NICE = [1, 2, 2.5, 5, 10] as const;
const EPS = 1e-9;

/** The smallest nice number (1, 2, 2.5 or 5 × 10^k) at or above `n`; 1 for zero, negative or non-finite input. */
export function niceCeil(n: number): number {
  if (!Number.isFinite(n) || n <= 0) return 1;
  const pow = 10 ** Math.floor(Math.log10(n));
  const m = NICE.find((f) => f * pow >= n * (1 - EPS)) ?? 10;
  return round(m * pow);
}

/** A nice step that splits `span` into about `target` intervals; at least 1 for whole-number axes. */
export function niceStep(span: number, target = 5, integer = false): number {
  const raw = span > 0 && Number.isFinite(span) ? span / Math.max(1, target) : 1;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = round((NICE.find((f) => f * pow >= raw * (1 - EPS)) ?? 10) * pow);
  if (!integer) return step;
  // below 1 a count axis steps by 1; 2.5 is not a whole step, so it becomes 2 (a few more intervals, never fractions)
  return step < 1 ? 1 : Number.isInteger(step) ? step : Math.floor(step);
}

export interface Ticks {
  /** The axis end: the first major tick at or above the data's maximum. */
  max: number;
  step: number;
  /** Major ticks from 0 to `max`, both included. */
  major: number[];
  /** One minor tick between each pair of majors (none on a whole-number axis whose step is 1). */
  minor: number[];
}

/** Ticks for a 0-based axis that covers `max`. `integer` keeps every major tick a whole number (counts). */
export function niceTicks(max: number, opts: { target?: number; integer?: boolean } = {}): Ticks {
  const top = Number.isFinite(max) && max > 0 ? max : 1;
  const step = niceStep(top, opts.target ?? 5, opts.integer ?? false);
  const end = round(Math.ceil(top / step - EPS) * step);
  const major: number[] = [];
  for (let i = 0; i * step <= end + EPS; i += 1) major.push(round(i * step));
  const minor = opts.integer && step === 1 ? [] : major.slice(0, -1).map((v) => round(v + step / 2));
  return { max: end, step, major, minor };
}

/** A tick label: no trailing zeros, at most two decimals. */
export function tickLabel(v: number): string {
  return String(Math.round(v * 100) / 100);
}

/** Where `v` sits on a 0..`max` axis, as a percentage (clamped to the axis). */
export function pct(v: number, max: number): number {
  if (!(max > 0)) return 0;
  return Math.min(100, Math.max(0, (v / max) * 100));
}

function round(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}
