/**
 * The one rounding rule for grade totals (native scoring and S2's Numeric-tab score): 2 decimals, half away
 * from zero (like the sheet's ROUND), after stripping binary float noise (0.1 + 0.2 → 0.3, 1.005 → 1.01).
 * Option points are stored unrounded; only totals are rounded.
 */
export function roundPoints(n: number): number {
  if (!Number.isFinite(n)) return 0;
  const cents = Number((Math.abs(n) * 100).toPrecision(12));
  return (Math.sign(n) * Math.round(cents)) / 100 || 0;
}
