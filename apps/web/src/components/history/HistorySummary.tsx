import { ArrowRight, TriangleAlert } from "lucide-react";
import Link from "next/link";
import type { PastGradingSummary, TaskPastSummary } from "@/lib/history/responses/past-summary";
import { fmtGrade } from "./format";
import { GradeHistogram } from "./GradeHistogram";

/** Past grading as a summary (S27b): KPI tiles and one card per task, instead of a card per student. */

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

interface SummaryProps {
  totals: PastGradingSummary["totals"];
  tasks: TaskPastSummary[];
  /** The latest activity, already formatted by the page (its time zone). */
  latestText: string;
  taskHref: (taskId: number) => string;
  /** The task link's text; its accessible name adds the task's title. */
  taskLinkLabel: string;
}

export function HistorySummary({ totals, tasks, latestText, taskHref, taskLinkLabel }: SummaryProps) {
  // the latest grading per student and task, like the cards below (totals.gradings also counts earlier ones)
  const kpis: [string, string][] = [
    ["Gradings", String(tasks.reduce((n, t) => n + t.count, 0))],
    ["Tasks covered", String(totals.tasks)],
    ["Average grade", fmtGrade(totals.mean)],
    ["Latest activity", latestText],
  ];
  return (
    <div className="grid gap-px bg-rule" data-testid="history-summary">
      <ul aria-label="Totals" className="grid grid-cols-2 gap-px lg:grid-cols-4">
        {kpis.map(([label, value]) => (
          <li key={label} className="grid min-w-0 grid-cols-1 gap-0.5 bg-surface px-5 py-3">
            <span className="text-xs text-ink-3">{label}</span>
            <span className="truncate font-mono text-lg font-semibold tracking-[-0.01em] tabular-nums">{value}</span>
          </li>
        ))}
      </ul>
      <ul aria-label="Per task" className="grid grid-cols-1 gap-px sm:grid-cols-2 xl:grid-cols-3">
        {tasks.map((t) => (
          <TaskCard key={t.taskId} t={t} href={taskHref(t.taskId)} linkLabel={taskLinkLabel} />
        ))}
      </ul>
    </div>
  );
}

function TaskCard({ t, href, linkLabel }: { t: TaskPastSummary; href: string; linkLabel: string }) {
  const ungraded = t.count - t.graded;
  return (
    <li className="grid min-w-0 grid-cols-1 content-start gap-3 bg-surface px-5 py-4" data-testid="history-task">
      <div className="flex items-baseline justify-between gap-3">
        <div className="min-w-0">
          <h3 className="line-clamp-2 text-[0.9375rem] font-semibold break-words" title={t.taskTitle}>
            {t.taskTitle}
          </h3>
          <p className="text-xs text-ink-3">
            {plural(t.count, "grading")}
            {ungraded > 0 && ` · ${ungraded} without a grade`}
          </p>
        </div>
        <p className="shrink-0 text-right">
          <span className="mr-1 text-xs text-ink-3">avg</span>
          <span className="font-mono text-xl font-semibold tabular-nums">{fmtGrade(t.mean)}</span>
        </p>
      </div>
      <GradeHistogram bins={t.bins} median={t.median} max={t.max} label={t.taskTitle} />
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <ul aria-label={`${t.taskTitle}: lowest, median and highest grade`} className="flex gap-3 font-mono text-xs tabular-nums">
          {(
            [
              ["min", t.min],
              ["median", t.median],
              ["max", t.max],
            ] as const
          ).map(([k, v]) => (
            <li key={k}>
              <span className="mr-1 text-ink-3">{k}</span>
              <span className="text-ink">{fmtGrade(v)}</span>
            </li>
          ))}
        </ul>
        <Link href={href} aria-label={`${linkLabel}: ${t.taskTitle}`} className="group inline-flex items-center gap-1 text-xs text-accent hover:underline">
          {linkLabel}
          <ArrowRight className="size-3.5 transition-transform group-hover:translate-x-0.5" aria-hidden />
        </Link>
      </div>
    </li>
  );
}

/** Admins: gradings per grader as labelled bars (one series, so no legend), and the rows nobody could be matched to. */
export function GraderBreakdown({ byGrader, unmatched }: { byGrader: NonNullable<PastGradingSummary["byGrader"]>; unmatched: number | null }) {
  const most = Math.max(1, ...byGrader.map((g) => g.count));
  return (
    <section aria-labelledby="by-grader-title" className="grid gap-3 bg-surface px-5 py-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id="by-grader-title" className="text-[0.9375rem] font-semibold">
          Gradings per grader
        </h3>
        {!!unmatched && (
          <span className="inline-flex items-center gap-1 rounded-[var(--chip-radius)] border border-rule bg-sunken px-2 text-xs text-ink-2" data-testid="unmatched-rows">
            <TriangleAlert className="size-3.5 text-late" aria-hidden />
            {plural(unmatched, "row")} under a sheet email that matches nobody
          </span>
        )}
      </div>
      <ul className="grid max-w-3xl gap-1.5">
        {byGrader.map((g) => (
          <li key={g.name} className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)_2.5rem] items-center gap-3 text-[0.8125rem]" data-testid="grader-bar">
            <span className="truncate text-ink-2">{g.name}</span>
            <span className="h-2 rounded-r-[3px] bg-sunken" aria-hidden>
              <span data-share className="block h-full rounded-r-[3px] bg-chart-bar" style={{ width: `${(g.count / most) * 100}%` }} />
            </span>
            <span className="text-right font-mono text-xs tabular-nums">{g.count}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
