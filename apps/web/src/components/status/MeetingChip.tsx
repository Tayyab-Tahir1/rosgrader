import { CalendarCheck, CalendarX2 } from "lucide-react";
import { type MeetingMark, meetingSummary } from "@/lib/meetings/mark-view";
import { cn } from "@/lib/utils";

const CHIP = "inline-flex h-[var(--chip-h)] shrink-0 items-center gap-1 rounded-[var(--chip-radius)] border px-1.5 text-xs font-medium whitespace-nowrap";

/**
 * S46: a student's TA meeting for one task, in its own colour (magenta) and icons so it never reads as a grading
 * status. `cell`: the overview's compact marker (nothing when no meeting was logged). `chip`: the Review views, which
 * also say "No TA meeting". `alarm`: Publish, where a student without an attended meeting is flagged red.
 */
export function MeetingChip({ mark, variant = "chip", legend, className }: { mark: MeetingMark | null; variant?: "cell" | "chip" | "alarm"; legend?: string; className?: string }) {
  const text = legend ?? meetingSummary(mark);
  // Publish passes "alarm" only for a flagged row: absent, no meeting, or rated below the course's minimum
  const flagged = variant === "alarm";
  if (!mark && variant === "cell") return null;
  const tone = flagged
    ? "border-fail/40 bg-fail-bg text-fail"
    : mark?.attended
      ? "border-meeting/30 bg-meeting-bg text-meeting"
      : mark
        ? "border-dashed border-meeting/50 text-meeting"
        : "border-dashed border-rule-strong bg-sunken text-ink-2";
  const Icon = mark?.attended ? CalendarCheck : CalendarX2;
  const label = mark?.attended
    ? mark.score === null
      ? variant === "cell"
        ? ""
        : "TA met"
      : `${mark.score}/10`
    : mark
      ? variant === "cell"
        ? ""
        : "TA absent"
      : "No TA meeting";
  const who = variant !== "cell" && mark && !legend ? ` · ${mark.taName}` : "";
  return (
    <span
      data-testid="meeting-chip"
      data-meeting={mark ? (mark.attended ? "attended" : "absent") : "none"}
      title={text}
      className={cn(CHIP, variant === "cell" && "h-4 gap-0.5 px-1 font-mono text-[0.6875rem] tabular-nums", tone, className)}
    >
      <Icon className="size-3" aria-hidden strokeWidth={2.5} />
      {legend ? <span aria-hidden>{legend}</span> : label && <span aria-hidden>{label}</span>}
      {who && <span aria-hidden className="max-w-32 truncate font-normal">{who}</span>}
      <span className="sr-only">{text}</span>
    </span>
  );
}
