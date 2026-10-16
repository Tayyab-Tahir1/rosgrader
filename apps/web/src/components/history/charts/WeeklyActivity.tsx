import { niceTicks, pct } from "@/lib/history/chart-scale";
import type { WeekCount } from "@/lib/history/weeks";
import { ChartPanel, DataTable, Frame } from "./Frame";

/** (d) Gradings per week (Monday to Sunday, Tallinn time), counts above the bars. */

const HEIGHT = 140;
const LABEL_ROOM = 14;
const MAX_LABELS = 6;
/** Every week's count fits above its bar up to this many weeks; beyond it only the busiest week is labelled. */
const ALL_COUNTS_UP_TO = 12;
const BAR = 0.7;

function takeaway(weeks: readonly WeekCount[]): string {
  const total = weeks.reduce((n, w) => n + w.count, 0);
  if (weeks.length === 1) return `All ${total} ${total === 1 ? "grading" : "gradings"} in the week of ${weeks[0].label}`;
  const top = weeks.reduce((a, b) => (b.count > a.count ? b : a));
  return `Busiest week: ${top.label}, ${top.count} ${top.count === 1 ? "grading" : "gradings"}`;
}

export function WeeklyActivity({ weeks, truncated }: { weeks: readonly WeekCount[]; truncated: boolean }) {
  if (weeks.length === 0) {
    return (
      <ChartPanel name="Gradings per week" takeaway="No grading activity yet" testId="chart-weekly">
        <p className="text-xs text-ink-3">Weeks appear once a grading is saved or imported.</p>
      </ChartPanel>
    );
  }
  const peak = Math.max(1, ...weeks.map((w) => w.count));
  const y = niceTicks((peak * HEIGHT) / (HEIGHT - LABEL_ROOM), { integer: true });
  const n = weeks.length;
  const top = weeks.reduce((a, b) => (b.count > a.count ? b : a));
  const labelled = n <= ALL_COUNTS_UP_TO ? weeks.filter((w) => w.count > 0) : [top];
  const h = (count: number) => (pct(count, y.max) / 100) * HEIGHT;
  const left = (i: number) => ((i + (1 - BAR) / 2) / n) * 100;
  return (
    <ChartPanel name="Gradings per week" takeaway={takeaway(weeks)} testId="chart-weekly">
      <Frame
        label={`Gradings per week: ${weeks.map((w) => `${w.label} ${w.count}`).join(", ")}`}
        height={HEIGHT}
        x={{ kind: "category", title: "Week starting (Monday, Tallinn time)", labels: weeks.map((w) => w.label), every: Math.ceil(n / MAX_LABELS) }}
        y={{ kind: "linear", title: "Gradings", ticks: y }}
        overlay={labelled.map((w) => {
          const i = weeks.indexOf(w);
          return (
            <span key={w.week} className="absolute -translate-x-1/2 text-ink" style={{ left: `${((i + 0.5) / n) * 100}%`, bottom: h(w.count) + 2 }}>
              {w.count}
            </span>
          );
        })}
      >
        {weeks.map((w, i) =>
          w.count > 0 ? (
            <rect key={w.week} x={`${left(i)}%`} width={`${(BAR / n) * 100}%`} y={HEIGHT - h(w.count)} height={h(w.count)} className="fill-chart-bar stroke-ink/40" strokeWidth={1} shapeRendering="crispEdges" data-bar>
              <title>{`Week of ${w.label}: ${w.count} ${w.count === 1 ? "grading" : "gradings"}`}</title>
            </rect>
          ) : null,
        )}
      </Frame>
      {truncated && <p className="text-xs text-ink-3">The latest {n} weeks; earlier ones are in the table.</p>}
      <DataTable caption="Gradings per week" head={["Week starting", "Gradings"]} rows={weeks.map((w) => [w.label, w.count])} />
    </ChartPanel>
  );
}
