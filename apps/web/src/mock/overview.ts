import type { Status } from "@/components/status/StatusChip";
import { GRADERS, STUDENTS, TASKS } from "./people";

export interface MatrixCell {
  status: Status;
  points?: number;
  grader?: string;
  late?: boolean;
}

/** Deterministic pseudo-random in [0, 1) so the mockup is stable between renders. */
function rand(a: number, b: number): number {
  const x = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
  return x - Math.floor(x);
}

function cellFor(studentIdx: number, taskIdx: number): MatrixCell {
  const r = rand(studentIdx + 1, taskIdx + 1);
  const grader = GRADERS[(studentIdx + taskIdx * 2) % GRADERS.length].initials;
  const late = rand(taskIdx + 7, studentIdx + 3) > 0.86;
  if (taskIdx >= 4) return { status: "missing" };
  if (taskIdx === 3) return r > 0.35 ? { status: "submitted", late } : { status: "missing" };
  if (r < 0.07) return { status: "missing" };
  if (taskIdx === 2 && r > 0.55) return { status: r > 0.8 ? "in-progress" : "submitted", grader, late };
  if (taskIdx === 1 && r > 0.82) return { status: "in-progress", grader, late };
  const points = Math.round((6 + rand(studentIdx, taskIdx + 11) * 4) * 2) / 2;
  return { status: "graded", points, grader, late };
}

export const MATRIX_TASKS = TASKS.slice(0, 6);
export const MATRIX: { student: (typeof STUDENTS)[number]; cells: MatrixCell[] }[] = STUDENTS.map((student, si) => ({
  student,
  cells: MATRIX_TASKS.map((_, ti) => cellFor(si, ti)),
}));

export function taskProgress(taskIdx: number) {
  const cells = MATRIX.map((row) => row.cells[taskIdx]);
  const submitted = cells.filter((c) => c.status !== "missing").length;
  const graded = cells.filter((c) => c.status === "graded").length;
  const late = cells.filter((c) => c.late).length;
  return { submitted, graded, late, total: cells.length };
}

export const WORKLOAD = GRADERS.map((g, i) => {
  const assigned = [11, 10, 10, 9, 10][i];
  const done = [7, 10, 4, 6, 2][i];
  return { ...g, assigned, done, avgMinutes: [14, 11, 19, 16, 22][i] };
});
