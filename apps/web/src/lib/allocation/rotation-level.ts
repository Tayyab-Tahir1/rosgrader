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

/**
 * S46: a student allocated to a grader on an earlier task counts for the rotation before it is graded. At the closest
 * distance, does every entry come from such an allocation (no grading there yet)? Then the wording says "assigned".
 */
export function onlyAssigned(list: readonly { distance: number; assigned?: boolean }[]): boolean {
  if (list.length === 0) return false;
  const closest = Math.min(...list.map((p) => p.distance));
  return list.every((p) => p.distance !== closest || p.assigned === true);
}

/**
 * "You graded Student 01 in the previous task" / "Grader Alpha graded this student 2 tasks ago", or for an allocation
 * not graded yet "Student 01 was assigned to you in the previous task (not graded yet)". `grader` null = the viewer;
 * `when` is a `rotationPhrase` or "before".
 */
export function rotationSentence(student: string, grader: string | null, when: string, assigned: boolean): string {
  if (!assigned) return `${grader ?? "You"} graded ${student} ${when}`;
  const text = `${student} was assigned to ${grader ?? "you"} ${when} (not graded yet)`;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The viewer's chip: "You graded them in the previous task" / "Assigned to you in the previous task". */
export function rotationChip(when: string, assigned: boolean): string {
  return assigned ? `Assigned to you ${when}` : `You graded them ${when}`;
}

/** "2 strong, 1 light repeats could not be avoided (marked below)." — the distribute preview line. */
export function repeatSummary(byLevel: Record<RotationLevel, number>): string {
  const parts = (["strong", "medium", "light"] as const).filter((l) => byLevel[l] > 0).map((l) => `${byLevel[l]} ${l}`);
  const total = byLevel.strong + byLevel.medium + byLevel.light;
  if (total === 0) return "No repeat grader–student pairs in the last three tasks.";
  return `${parts.join(", ")} repeat${total > 1 ? "s" : ""} could not be avoided (marked below).`;
}
