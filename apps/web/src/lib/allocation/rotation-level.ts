/** Pure (client-safe): no database imports here — the reassign dialog and the planner use it in the browser too. */

/**
 * S27: how strongly a repeat pair warns, by distance. The previous task is strong and two back medium (both ask the
 * grader or admin to confirm); three back is a light note; further back counts as never graded.
 */
export type RotationLevel = "strong" | "medium" | "light";
export const ROTATION_REACH = 3;

export function rotationLevel(distance: number): RotationLevel | null {
  return distance === 1 ? "strong" : distance === 2 ? "medium" : distance === 3 ? "light" : null;
}

/** Strong and medium repeats need a confirmation; light ones and none do not. */
export function needsRotationConfirm(distance: number | null): boolean {
  return distance !== null && distance <= 2;
}

/** "in the previous task" / "2 tasks ago" / "3 tasks ago". */
export function rotationPhrase(distance: number): string {
  return distance === 1 ? "in the previous task" : `${distance} tasks ago`;
}

/** "2 strong, 1 light repeats could not be avoided (marked below)." — the distribute preview line. */
export function repeatSummary(byLevel: Record<RotationLevel, number>): string {
  const parts = (["strong", "medium", "light"] as const).filter((l) => byLevel[l] > 0).map((l) => `${byLevel[l]} ${l}`);
  const total = byLevel.strong + byLevel.medium + byLevel.light;
  if (total === 0) return "No repeat grader–student pairs in the last three tasks.";
  return `${parts.join(", ")} repeat${total > 1 ? "s" : ""} could not be avoided (marked below).`;
}
