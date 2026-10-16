import { dayLabel } from "./dates";

/**
 * S46: a student's TA meeting for one task, as the overview, Review and Publish show it. Client-safe (no database).
 * Only meetings logged for that task count ("General / other" never does): `attended` when any of them was attended —
 * then rating, TA and day are the latest attended meeting's — else the latest absent one's.
 */
export interface MeetingMark {
  attended: boolean;
  /** 0–10; null when absent or not rated. */
  score: number | null;
  taName: string;
  /** Tallinn day, "2026-10-12". */
  date: string;
  /** Meetings logged for this task. */
  count: number;
}

export interface MarkInput {
  attended: boolean;
  score: number | null;
  taName: string;
  date: string;
}

/** The mark of one (task, student) from its meetings, newest first; null without any. */
export function markOf(rows: readonly MarkInput[]): MeetingMark | null {
  if (rows.length === 0) return null;
  const pick = rows.find((r) => r.attended) ?? rows[0];
  return { attended: pick.attended, score: pick.attended ? pick.score : null, taName: pick.taName, date: pick.date, count: rows.length };
}

/** "Attended Mon 12 Oct with Anna Tamm · rating 7/10" — the tooltip and screen-reader text. */
export function meetingSummary(m: MeetingMark | null): string {
  if (!m) return "No TA meeting logged for this task";
  const more = m.count > 1 ? ` (${m.count} logged)` : "";
  if (!m.attended) return `Absent from the TA meeting on ${dayLabel(m.date)} with ${m.taName}${more}`;
  return `Attended the TA meeting on ${dayLabel(m.date)} with ${m.taName} · ${m.score === null ? "not rated" : `rating ${m.score}/10`}${more}`;
}
