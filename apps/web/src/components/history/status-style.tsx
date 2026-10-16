import { AppWindow, CircleCheckBig, FileInput, FileSpreadsheet, FileUp, FlaskConical, Hourglass, type LucideIcon, Send, Sheet, TriangleAlert, Undo2 } from "lucide-react";
import { HISTORY_STATUSES, type HistorySource, type HistoryStatus, SOURCE_LABEL, STATUS_LABEL } from "@/lib/history/status";
import { cn } from "@/lib/utils";

/**
 * The history's one colour map (S46): each review state has a fixed status token, icon and label, used by the chips,
 * the chart marks and the legends alike, so a colour always means the same thing. Imported gradings (no review in the
 * app) are slate. Colour is never the only cue: every chip and legend entry has its icon and text.
 */

export type Series = HistoryStatus | "imported";
/** Stack and legend order: finished work first, imported last. */
export const SERIES: readonly Series[] = ["published", "approved", "changed", "returned", "awaiting_review", "imported"];

interface SeriesStyle {
  label: string;
  icon: LucideIcon;
  /** SVG fill for chart marks. */
  fill: string;
  /** A legend swatch. */
  swatch: string;
  /** The icon colour on a plain surface. */
  text: string;
  /** Chip colours (AA on both themes: the status token pairs). */
  chip: string;
}

export const SERIES_STYLE: Record<Series, SeriesStyle> = {
  awaiting_review: { label: STATUS_LABEL.awaiting_review, icon: Hourglass, fill: "fill-in-progress", swatch: "bg-in-progress", text: "text-in-progress", chip: "bg-in-progress-bg text-in-progress" },
  returned: { label: STATUS_LABEL.returned, icon: Undo2, fill: "fill-fail", swatch: "bg-fail", text: "text-fail", chip: "bg-fail-bg text-fail" },
  changed: { label: STATUS_LABEL.changed, icon: TriangleAlert, fill: "fill-warn", swatch: "bg-warn", text: "text-warn", chip: "bg-warn-bg text-warn" },
  approved: { label: STATUS_LABEL.approved, icon: CircleCheckBig, fill: "fill-graded", swatch: "bg-graded", text: "text-graded", chip: "bg-graded-bg text-graded" },
  published: { label: STATUS_LABEL.published, icon: Send, fill: "fill-pass", swatch: "bg-pass", text: "text-pass", chip: "bg-pass-bg text-pass" },
  imported: { label: "Imported", icon: FileInput, fill: "fill-submitted", swatch: "bg-submitted", text: "text-submitted", chip: "bg-submitted-bg text-submitted" },
};

const SOURCE_STYLE: Record<HistorySource, { icon: LucideIcon; title: string }> = {
  app: { icon: AppWindow, title: "Graded in ROSGrader" },
  sheet: { icon: Sheet, title: "Imported from the task's Google responses sheet" },
  upload: { icon: FileUp, title: "Imported from an uploaded responses file" },
  workbook: { icon: FileSpreadsheet, title: "Marked Done in the grading workbook; points from Moodle" },
};

const CHIP = "inline-flex h-[var(--chip-h)] shrink-0 items-center gap-1 rounded-[var(--chip-radius)] border px-1.5 text-xs font-medium whitespace-nowrap";

export function StatusBadge({ status, className }: { status: HistoryStatus; className?: string }) {
  const s = SERIES_STYLE[status];
  const Icon = s.icon;
  return (
    <span data-testid="history-status" data-status={status} className={cn(CHIP, "border-current/20", s.chip, className)}>
      <Icon className="size-3" aria-hidden strokeWidth={2.5} />
      {s.label}
    </span>
  );
}

export function SourceBadge({ source }: { source: HistorySource }) {
  const s = SOURCE_STYLE[source];
  const Icon = s.icon;
  return (
    <span data-testid="history-source" title={s.title} className={cn(CHIP, "border-rule bg-sunken font-normal text-ink-2")}>
      <Icon className="size-3 text-ink-3" aria-hidden />
      {SOURCE_LABEL[source]}
    </span>
  );
}

export function TestBadge() {
  return (
    <span data-testid="history-test" title="Saved in safe mode: never published to Moodle" className={cn(CHIP, "border-warn/40 bg-warn-bg text-warn")}>
      <FlaskConical className="size-3" aria-hidden />
      Test
    </span>
  );
}

/** The series present in `counts`, in stack order, each with its swatch, icon and label. */
export function Legend({ counts, className }: { counts: Partial<Record<Series, number>>; className?: string }) {
  const shown = SERIES.filter((s) => (counts[s] ?? 0) > 0);
  if (shown.length === 0) return null;
  return (
    <ul aria-label="Legend" className={cn("flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-2", className)}>
      {shown.map((s) => {
        const Icon = SERIES_STYLE[s].icon;
        return (
          <li key={s} className="inline-flex items-center gap-1.5">
            <span className={cn("size-2.5 rounded-[2px] border border-ink/30", SERIES_STYLE[s].swatch)} aria-hidden />
            <Icon className="size-3 text-ink-3" aria-hidden />
            {SERIES_STYLE[s].label}
          </li>
        );
      })}
    </ul>
  );
}

/** Every review state (for filters), in review order. */
export const STATUS_OPTIONS: readonly [HistoryStatus, string][] = HISTORY_STATUSES.map((s) => [s, STATUS_LABEL[s]]);
