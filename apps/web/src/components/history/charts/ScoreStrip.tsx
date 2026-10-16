import { niceTicks, pct, tickLabel } from "@/lib/history/chart-scale";
import type { TaskPastSummary } from "@/lib/history/responses/past-summary";
import { ChartPanel, DataTable, Frame } from "./Frame";

/**
 * (b) Every grade per task as a dot, the middle half as a box and the median as a bold tick, the median printed right
 * of the box. When the tasks are graded on different scales (out of 10 and out of 100) every value is a percentage of
 * its task's maximum, so the rows compare.
 */

const ROW = 32;
/** Golden-ratio offsets: a steady, overlap-avoiding vertical spread of the dots within a row. */
const jitter = (i: number) => ((i * 0.618_034) % 1) - 0.5;

interface Props {
  tasks: readonly TaskPastSummary[];
  mixedScales: boolean;
}

export function ScoreStrip({ tasks, mixedScales }: Props) {
  const shown = tasks.filter((t) => t.graded > 0);
  const scale = (t: TaskPastSummary, v: number) => (mixedScales ? (v / t.scaleMax) * 100 : v);
  const unit = mixedScales ? "%" : "";
  const fmt = (t: TaskPastSummary, v: number | null) => (v === null ? "n/a" : `${tickLabel(mixedScales ? Math.round(scale(t, v)) : v)}${unit}`);
  // percent of each task's maximum is rounded for the takeaway; points keep their halves (7.5 is not 8)
  const medians = shown.map((t) => (mixedScales ? Math.round(scale(t, t.median ?? 0)) : (t.median ?? 0)));
  const [low, high] = [Math.min(...medians), Math.max(...medians)];
  const of = mixedScales ? " of each task's maximum" : " points";
  const takeaway =
    shown.length === 0
      ? "No grades to compare yet"
      : shown.length === 1
        ? `${shown[0].taskTitle}: median ${fmt(shown[0], shown[0].median)}${mixedScales ? " of the maximum" : " points"}`
        : low === high
          ? `Every task's median is ${tickLabel(low)}${unit}${of}`
          : `Medians from ${tickLabel(low)}${unit} to ${tickLabel(high)}${unit}${of}`;
  if (shown.length === 0) {
    return (
      <ChartPanel name="Scores per task" takeaway={takeaway} testId="chart-score-strip">
        <p className="text-xs text-ink-3">The gradings listed have no points yet (a workbook Done mark waits for Moodle&apos;s points).</p>
      </ChartPanel>
    );
  }
  const x = niceTicks(mixedScales ? 100 : Math.max(...shown.map((t) => t.scaleMax)));
  const height = Math.max(2, shown.length) * ROW;
  const band = height / shown.length;
  const at = (t: TaskPastSummary, v: number) => `${pct(scale(t, v), x.max)}%`;
  return (
    <ChartPanel name="Scores per task" takeaway={takeaway} testId="chart-score-strip">
      <Frame
        label={`Scores per task${mixedScales ? " in % of each task's maximum" : ""}: ${shown.map((t) => `${t.taskTitle} median ${fmt(t, t.median)}`).join(", ")}`}
        height={height}
        x={{ kind: "linear", title: mixedScales ? "Score (% of the task's maximum)" : "Score (points)", ticks: x }}
        y={{ kind: "category", title: "Task", labels: shown.map((t) => t.taskTitle) }}
        yLabelWidth="w-20 sm:w-28"
        end={shown.map((t) => fmt(t, t.median))}
      >
        {shown.map((t, i) => {
          const mid = (i + 0.5) * band;
          return (
            <g key={t.taskId} data-task={t.taskId}>
              {t.grades.map((g, j) => (
                <circle key={j} cx={at(t, g)} cy={mid + jitter(j) * band * 0.55} r={2.75} className="fill-chart-bar/45 stroke-chart-bar" strokeWidth={0.75} data-dot>
                  <title>{`${t.taskTitle}: ${fmt(t, g)}`}</title>
                </circle>
              ))}
              {t.q1 !== null && t.q3 !== null && (
                <rect x={at(t, t.q1)} width={`${pct(scale(t, t.q3), x.max) - pct(scale(t, t.q1), x.max)}%`} y={mid - 4} height={8} className="fill-ink/10 stroke-ink" strokeWidth={1} shapeRendering="crispEdges" data-iqr>
                  <title>{`${t.taskTitle}: middle half ${fmt(t, t.q1)} to ${fmt(t, t.q3)}`}</title>
                </rect>
              )}
              {t.median !== null && (
                <line x1={at(t, t.median)} x2={at(t, t.median)} y1={mid - band * 0.32} y2={mid + band * 0.32} className="stroke-ink" strokeWidth={2.5} data-median>
                  <title>{`${t.taskTitle}: median ${fmt(t, t.median)}`}</title>
                </line>
              )}
            </g>
          );
        })}
      </Frame>
      <p className="text-xs text-ink-3">Each dot is a grade; the box spans the middle half, the bold tick is the median (printed at the right).</p>
      <DataTable
        caption={`Scores per task${mixedScales ? " in % of each task's maximum" : " in points"}`}
        head={["Task", "Graded", "Lowest", "Lower quartile", "Median", "Upper quartile", "Highest"]}
        rows={shown.map((t) => [t.taskTitle, t.graded, fmt(t, t.min), fmt(t, t.q1), fmt(t, t.median), fmt(t, t.q3), fmt(t, t.max)])}
      />
    </ChartPanel>
  );
}
