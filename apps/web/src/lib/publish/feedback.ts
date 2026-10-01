import { formatDelta, formatPoints } from "@/lib/grades/score";

export interface FeedbackParts {
  comment: string | null;
  adjustments: { points: number; reason: string; kind: "manual" | "late_penalty" }[];
  override: { value: number; reason: string } | null;
}

/**
 * The comment-to-student that goes to Moodle. With `includeAdjustments`, the point adjustments (and an
 * exceptional override) follow with their reasons, so the student can see why the total differs from the sheet.
 */
export function buildFeedback(parts: FeedbackParts, includeAdjustments: boolean): string {
  const lines: string[] = [];
  const comment = parts.comment?.trim();
  if (comment) lines.push(comment);
  if (includeAdjustments && (parts.adjustments.length > 0 || parts.override)) {
    const extra = ["Adjustments:", ...parts.adjustments.map((a) => `${formatDelta(a.points)} — ${a.reason}`)];
    if (parts.override) extra.push(`Final score set to ${formatPoints(parts.override.value)} — ${parts.override.reason}`);
    lines.push(extra.join("\n"));
  }
  return lines.join("\n\n");
}
