import type { BoardGraderView, StudentRotation } from "@/components/allocation/types";
import type { Board } from "@/lib/allocation/board";
import { gradedBy, onlyAssigned, type PriorGrading, taskListLabel } from "@/lib/allocation/rotation";
import { rotationEntries } from "../../../../_lib/view";

export function initials(name: string): string {
  const parts = name.split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : (parts[0]?.[1] ?? ""))).toUpperCase();
}

/** Who graded (or, S46, holds) the student on earlier tasks: the reassign dialog's suggestions and rotation warning. */
export function rotationOf(prior: PriorGrading[], studentId: number): StudentRotation {
  const pairs: Record<number, number> = {};
  const byGrader: StudentRotation["byGrader"] = {};
  const labels: Record<number, string> = {};
  const assigned: Record<number, boolean> = {};
  for (const p of prior) if (p.by === "user") pairs[p.graderId] = Math.min(pairs[p.graderId] ?? Infinity, p.distance);
  for (const graderId of Object.keys(pairs).map(Number)) {
    const mine = prior.filter((p) => gradedBy(p, graderId));
    byGrader[graderId] = rotationEntries(mine, studentId, () => true);
    labels[graderId] = taskListLabel(mine.map((m) => m.taskTitle));
    assigned[graderId] = onlyAssigned(mine);
  }
  return { pairs, byGrader, labels, assigned };
}

/** The board's graders as the allocation components show them. */
export function graderViews(board: Pick<Board, "graders">, meId: number): BoardGraderView[] {
  return board.graders.map((g) => ({
    id: g.id,
    name: g.name,
    initials: initials(g.name),
    isAdmin: g.role === "admin",
    isMe: g.id === meId,
    load: g.load,
    graded: g.graded,
    target: g.target,
  }));
}
