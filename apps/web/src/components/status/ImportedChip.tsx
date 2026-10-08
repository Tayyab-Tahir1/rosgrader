import { History, RotateCcw } from "lucide-react";
import { WORKBOOK_GRADER } from "@/lib/history/responses/workbook-grader";
import { cn } from "@/lib/utils";

/**
 * S27: a grading imported from a responses sheet. Neutral and dashed — never the look of an app grade — with who graded
 * it and when in its title. It is never published, appended or exported.
 */

export interface ImportedView {
  label: string;
  title: string;
  resubmitted: boolean;
}

const fmt = (n: number) => String(Math.round(n * 100) / 100);

export function importedView(
  g: { source?: "sheet" | "excel"; grade: number | null; gradedAt: Date; graderName: string; resubmitted: boolean },
  date: (d: Date) => string,
): ImportedView {
  // S39: Done in the grading workbook; the points come from Moodle once it has them
  if (g.source === "excel") {
    return {
      label: g.grade === null ? "Graded · points pending" : `${fmt(g.grade)} · Moodle`,
      title: `Marked done in the grading workbook${g.graderName === WORKBOOK_GRADER ? "" : ` (held by ${g.graderName})`}, imported ${date(g.gradedAt)}; ${g.grade === null ? "the points show once Moodle has them" : "points from Moodle"} — not an app grade`,
      resubmitted: g.resubmitted,
    };
  }
  return {
    label: g.grade === null ? "Imported · no grade" : `${fmt(g.grade)} · imported`,
    title: `Graded on the responses sheet by ${g.graderName} on ${date(g.gradedAt)} — not an app grade`,
    resubmitted: g.resubmitted,
  };
}

const CHIP = "inline-flex h-[var(--chip-h)] shrink-0 items-center gap-1 rounded-[var(--chip-radius)] border px-1.5 text-xs font-medium whitespace-nowrap";

export function ImportedChip({ view, className }: { view: ImportedView; className?: string }) {
  return (
    <span data-testid="imported-chip" title={view.title} className={cn(CHIP, "border-dashed border-rule-strong bg-sunken text-ink-2", className)}>
      <History className="size-3" aria-hidden strokeWidth={2.5} />
      {view.label}
      <span className="sr-only">. {view.title}</span>
    </span>
  );
}

export function ResubmittedChip({ title }: { title: string }) {
  return (
    <span data-testid="resubmitted-chip" title={title} className={cn(CHIP, "border-warn/40 bg-warn-bg text-warn")}>
      <RotateCcw className="size-3" aria-hidden strokeWidth={2.5} />
      Resubmitted after the imported grade
    </span>
  );
}
