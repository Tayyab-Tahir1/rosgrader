import { niceTicks, pct, tickLabel } from "@/lib/history/chart-scale";
import { DataTable, Frame } from "./charts/Frame";

/**
 * A task's grade distribution (S27b, S46): ten equal bins over 0 to the task's scale (its sheet's best score, or 100
 * for imported grades), drawn on boxed OriginPro axes. Bars start at 0 with a thin dark edge, the median is a dashed
 * line, each bar has a hover title, counts sit above the bars (never on them) and a screen-reader table has the same
 * numbers. No client JS.
 */

const LABEL_ROOM = 14;
const gradings = (n: number) => `${n} ${n === 1 ? "grading" : "gradings"}`;

/** Half-open ranges: the last bin closes at the scale's top. */
function range(i: number, width: number, scaleMax: number): string {
  const lo = tickLabel(i * width);
  return i === 9 ? `${lo}–${tickLabel(scaleMax)}` : `${lo}–<${tickLabel((i + 1) * width)}`;
}

interface Props {
  bins: readonly number[];
  median: number | null;
  /** The top of the task's score axis (GradeStats.scaleMax). */
  scaleMax: number;
  label: string;
  /** The small version on My queue's task cards: shorter, no count labels. */
  compact?: boolean;
}

export function GradeHistogram({ bins, median, scaleMax, label, compact = false }: Props) {
  const total = bins.reduce((a, b) => a + b, 0);
  const width = scaleMax / bins.length;
  const name = `${label}: grade distribution of ${gradings(total)}, 0 to ${tickLabel(scaleMax)} in ten bins of ${tickLabel(width)}${median === null ? "" : `; median ${median}`}`;
  if (total === 0) {
    return (
      <figure className="grid gap-1" data-testid="grade-histogram">
        <p className="flex h-12 items-center text-xs text-ink-3">No grades to plot yet</p>
      </figure>
    );
  }
  const height = compact ? 56 : 120;
  const peak = Math.max(1, ...bins);
  const x = niceTicks(scaleMax);
  const y = niceTicks(compact ? peak : (peak * height) / (height - LABEL_ROOM), { integer: true });
  const at = (v: number) => pct(v, x.max);
  const bars = bins.map((n, i) => ({ n, i, x0: at(i * width), x1: at((i + 1) * width), h: (n / y.max) * height }));
  return (
    <figure className="grid gap-1" data-testid="grade-histogram">
      <Frame
        label={name}
        height={height}
        compact={compact}
        x={{ kind: "linear", title: "Score (points)", ticks: x }}
        y={{ kind: "linear", title: "Gradings", ticks: y }}
        yLabelWidth={compact ? "w-5" : "w-7"}
        overlay={
          compact
            ? undefined
            : bars
                .filter((b) => b.n > 0)
                .map((b) => (
                  <span key={b.i} className="absolute -translate-x-1/2 text-ink" style={{ left: `${(b.x0 + b.x1) / 2}%`, bottom: b.h + 2 }}>
                    {b.n}
                  </span>
                ))
        }
      >
        {bars.map((b) => (
          <g key={b.i}>
            {b.n > 0 && (
              <rect x={`${b.x0}%`} width={`${b.x1 - b.x0}%`} y={height - b.h} height={b.h} className="fill-chart-bar stroke-ink/40" strokeWidth={1} shapeRendering="crispEdges" data-bar data-h={b.h}>
                <title>{`${range(b.i, width, scaleMax)}: ${gradings(b.n)}`}</title>
              </rect>
            )}
          </g>
        ))}
        {median !== null && (
          <g data-median>
            <line x1={`${at(median)}%`} x2={`${at(median)}%`} y1={0} y2={height} className="stroke-surface" strokeWidth={4} />
            <line x1={`${at(median)}%`} x2={`${at(median)}%`} y1={0} y2={height} className="stroke-ink-2" strokeWidth={1.5} strokeDasharray="3 2" />
            <title>{`Median ${median}`}</title>
          </g>
        )}
      </Frame>
      <DataTable caption={`${label}: gradings per grade range`} head={["Grade", "Gradings"]} rows={bins.map((n, i) => [range(i, width, scaleMax), n])} />
    </figure>
  );
}
