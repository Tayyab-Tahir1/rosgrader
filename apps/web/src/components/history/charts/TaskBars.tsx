import { niceTicks, pct } from "@/lib/history/chart-scale";
import type { TaskPastSummary } from "@/lib/history/responses/past-summary";
import { Legend, SERIES, SERIES_STYLE, type Series } from "../status-style";
import { ChartPanel, DataTable, Frame } from "./Frame";

/** (a) Gradings per task, stacked by review state, the total printed right of the box. */

const ROW = 28;
const BAR = 0.6;

/** A task's non-empty review states, each starting where the previous one ends. */
function segments(t: TaskPastSummary): { s: Series; from: number; n: number }[] {
  return SERIES.filter((s) => t.byStatus[s] > 0).reduce<{ s: Series; from: number; n: number }[]>((acc, s) => {
    const prev = acc[acc.length - 1];
    return [...acc, { s, from: prev ? prev.from + prev.n : 0, n: t.byStatus[s] }];
  }, []);
}

function takeaway(tasks: readonly TaskPastSummary[]): string {
  const total = tasks.reduce((n, t) => n + t.count, 0);
  if (tasks.length === 1) return `${tasks[0].taskTitle}: ${total} ${total === 1 ? "grading" : "gradings"}`;
  const top = tasks.reduce((a, b) => (b.count > a.count ? b : a));
  return `${total} gradings in ${tasks.length} tasks, most in ${top.taskTitle} (${top.count})`;
}

export function TaskBars({ tasks }: { tasks: readonly TaskPastSummary[] }) {
  const height = Math.max(2, tasks.length) * ROW;
  const band = height / Math.max(1, tasks.length);
  const x = niceTicks(Math.max(1, ...tasks.map((t) => t.count)), { integer: true });
  const totals = Object.fromEntries(SERIES.map((s) => [s, tasks.reduce((n, t) => n + t.byStatus[s], 0)])) as Record<Series, number>;
  return (
    <ChartPanel name="Gradings per task" takeaway={takeaway(tasks)} testId="chart-task-bars">
      <Frame
        label={`Gradings per task, by review state: ${tasks.map((t) => `${t.taskTitle} ${t.count}`).join(", ")}`}
        height={height}
        x={{ kind: "linear", title: "Gradings", ticks: x }}
        y={{ kind: "category", title: "Task", labels: tasks.map((t) => t.taskTitle) }}
        yLabelWidth="w-20 sm:w-28"
        end={tasks.map((t) => String(t.count))}
      >
        {tasks.map((t, i) => (
          <g key={t.taskId}>
            {segments(t).map(({ s, from, n }) => (
              <rect
                key={s}
                x={`${pct(from, x.max)}%`}
                width={`${pct(n, x.max)}%`}
                y={i * band + (band * (1 - BAR)) / 2}
                height={band * BAR}
                className={`${SERIES_STYLE[s].fill} stroke-ink/40`}
                strokeWidth={1}
                shapeRendering="crispEdges"
                data-segment={s}
              >
                <title>{`${t.taskTitle}, ${SERIES_STYLE[s].label}: ${n}`}</title>
              </rect>
            ))}
          </g>
        ))}
      </Frame>
      <Legend counts={totals} />
      <DataTable
        caption="Gradings per task, by review state"
        head={["Task", ...SERIES.map((s) => SERIES_STYLE[s].label), "Total"]}
        rows={tasks.map((t) => [t.taskTitle, ...SERIES.map((s) => t.byStatus[s]), t.count])}
      />
    </ChartPanel>
  );
}
