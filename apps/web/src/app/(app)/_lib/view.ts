import "server-only";
import type { RotationEntryView } from "@/components/allocation/RotationCard";
import type { ScoreView } from "@/components/grades/ScoreBreakdown";
import type { ScoreRecord } from "@/lib/grades/repo";
import type { PriorGrading } from "@/lib/allocation/rotation";
import { formatPoints } from "@/lib/grades/score";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const PARTS = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "numeric",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: "Europe/Tallinn",
});

function parts(date: Date) {
  return Object.fromEntries(PARTS.formatToParts(date).map((x) => [x.type, x.value]));
}

/** "18 Sep 11:42" (course-local, no year) for dense tables. */
export function shortDateTime(date: Date | null | undefined): string {
  if (!date) return "—";
  const p = parts(date);
  return `${Number(p.day)} ${MONTHS[Number(p.month) - 1]} ${p.hour}:${p.minute}`;
}

/** "18 Sep" */
export function shortDate(date: Date | null | undefined): string {
  if (!date) return "—";
  const p = parts(date);
  return `${Number(p.day)} ${MONTHS[Number(p.month) - 1]}`;
}

/** "2 h 19 min", "3 d 4 h", "12 min" */
export function duration(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h${min % 60 ? ` ${min % 60} min` : ""}`;
  const d = Math.floor(h / 24);
  return `${d} d${h % 24 ? ` ${h % 24} h` : ""}`;
}

/** "3 min ago", "2 h ago", "4 d ago" */
export function relative(date: Date, now = new Date()): string {
  const ms = now.getTime() - date.getTime();
  if (ms < 60_000) return "just now";
  return `${duration(ms)} ago`;
}

/**
 * Hover-card entries; "Open that grade" links only where the viewer may open them (their own or admin), and only for
 * a grading (S46: an earlier allocation not graded yet has none).
 * `private` keeps other graders' points, dates and comments out of a grader's page payload (task + name only).
 */
export function rotationEntries(
  list: PriorGrading[],
  studentId: number,
  canOpen: (p: PriorGrading) => boolean,
  opts: { private?: boolean } = {},
): RotationEntryView[] {
  if (opts.private) {
    return list.map((p) => ({ taskId: p.taskId, taskTitle: p.taskTitle, graderName: p.graderName, gradedAt: null, points: "", comment: null, href: null, assigned: p.assigned === true }));
  }
  return list.map((p) => ({
    taskId: p.taskId,
    taskTitle: p.taskTitle,
    graderName: p.graderName,
    gradedAt: p.gradedAt ? shortDate(p.gradedAt) : null,
    points: formatPoints(p.points),
    comment: p.commentFirstLine,
    // S46: an allocation not graded yet has no grade to open
    href: !p.assigned && canOpen(p) ? `/review/${p.taskId}/${studentId}?view=1` : null,
    assigned: p.assigned === true,
  }));
}

/** Read-only score parts for the grader / admin views. */
export function scoreView(r: ScoreRecord, parts: ScoreView["parts"] = null): ScoreView {
  return {
    rubricScore: r.rubricScore,
    adjustments: r.adjustments.map((a) => ({ id: a.id, points: a.points, reason: a.reason, system: a.kind === "late_penalty" })),
    override: r.override ? { value: r.override.value, reason: r.override.reason } : null,
    computed: r.computed,
    final: r.final,
    cappedAt: r.cappedAtMax ? r.maxScore : null,
    parts,
  };
}
