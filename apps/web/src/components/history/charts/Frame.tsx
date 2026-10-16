import type { ReactNode } from "react";
import { pct, type Ticks, tickLabel } from "@/lib/history/chart-scale";
import { cn } from "@/lib/utils";

/**
 * The history charts' axes (S46), OriginPro style: a box closed on all four sides, major and minor ticks pointing
 * inward on every side, bold axis titles, tick labels outside the box. Server-rendered, no client JS.
 *
 * The plot is an SVG without a viewBox: horizontal positions are percentages of its width and vertical ones pixels of
 * its fixed height, so the marks stretch with the panel while text stays at its real size. Tick and value labels are
 * HTML around and over the plot (crisp at any width); the theme reaches the marks through CSS classes.
 */

export const TICK = 5;
const MINOR = 3;

export interface LinearAxis {
  kind: "linear";
  title: string;
  ticks: Ticks;
}

export interface CategoryAxis {
  kind: "category";
  title: string;
  labels: string[];
  /** Print every n-th label only (each category still gets a tick). */
  every?: number;
}

export type Axis = LinearAxis | CategoryAxis;

/** Centre of category `i` of `n`, as a fraction of the axis. */
export const bandCentre = (i: number, n: number) => (i + 0.5) / Math.max(1, n);

interface FrameProps {
  /** The plot's accessible name (role="img"); the panel's sr-only table carries the numbers. */
  label: string;
  x: Axis;
  y: Axis;
  /** Plot height in pixels. */
  height: number;
  /** Marks, in plot coordinates: x as a percentage string, y in pixels from the top. */
  children: ReactNode;
  /** HTML laid over the plot (direct value labels), positioned by the chart. */
  overlay?: ReactNode;
  /** Direct value labels in a column right of the box, one per y category. */
  end?: string[];
  /** Width of the y tick-label column (a Tailwind class). */
  yLabelWidth?: string;
  compact?: boolean;
}

function XTicks({ axis, height }: { axis: Axis; height: number }) {
  const lines: { at: string; len: number }[] =
    axis.kind === "linear"
      ? [...axis.ticks.major.map((v) => ({ at: `${pct(v, axis.ticks.max)}%`, len: TICK })), ...axis.ticks.minor.map((v) => ({ at: `${pct(v, axis.ticks.max)}%`, len: MINOR }))]
      : axis.labels.map((_, i) => ({ at: `${bandCentre(i, axis.labels.length) * 100}%`, len: TICK }));
  return (
    <g data-axis="x">
      {lines.map((l, i) => (
        <g key={i} data-tick={l.len === TICK ? "major" : "minor"}>
          <line x1={l.at} x2={l.at} y1={height} y2={height - l.len} />
          <line x1={l.at} x2={l.at} y1={0} y2={l.len} />
        </g>
      ))}
    </g>
  );
}

function YTicks({ axis, height }: { axis: Axis; height: number }) {
  const lines: { at: number; len: number }[] =
    axis.kind === "linear"
      ? [...axis.ticks.major.map((v) => ({ at: height - (pct(v, axis.ticks.max) / 100) * height, len: TICK })), ...axis.ticks.minor.map((v) => ({ at: height - (pct(v, axis.ticks.max) / 100) * height, len: MINOR }))]
      : axis.labels.map((_, i) => ({ at: bandCentre(i, axis.labels.length) * height, len: TICK }));
  return (
    <g data-axis="y">
      {lines.map((l, i) => (
        <line key={i} data-tick={l.len === TICK ? "major" : "minor"} x1={0} x2={l.len} y1={l.at} y2={l.at} />
      ))}
      {/* the right-hand side: an origin at the box's right edge, so the ticks can point back in by pixels */}
      <svg x="100%" y={0} width={1} height={height} overflow="visible">
        {lines.map((l, i) => (
          <line key={i} x1={-l.len} x2={0} y1={l.at} y2={l.at} />
        ))}
      </svg>
    </g>
  );
}

function XLabels({ axis }: { axis: Axis }) {
  const items =
    axis.kind === "linear"
      ? axis.ticks.major.map((v) => ({ at: pct(v, axis.ticks.max), text: tickLabel(v) }))
      : axis.labels.flatMap((text, i) => (i % (axis.every ?? 1) === 0 ? [{ at: bandCentre(i, axis.labels.length) * 100, text }] : []));
  return items.map((t, i) => (
    <span key={i} className="absolute top-1 -translate-x-1/2 whitespace-nowrap" style={{ left: `${t.at}%` }}>
      {t.text}
    </span>
  ));
}

function YLabels({ axis }: { axis: Axis }) {
  const items =
    axis.kind === "linear"
      ? axis.ticks.major.map((v) => ({ at: 100 - pct(v, axis.ticks.max), text: tickLabel(v) }))
      : axis.labels.flatMap((text, i) => (i % (axis.every ?? 1) === 0 ? [{ at: bandCentre(i, axis.labels.length) * 100, text }] : []));
  return items.map((t, i) => (
    <span key={i} className="absolute right-1.5 left-0 -translate-y-1/2 truncate text-right" style={{ top: `${t.at}%` }} title={t.text}>
      {t.text}
    </span>
  ));
}

export function Frame({ label, x, y, height, children, overlay, end, yLabelWidth = "w-8", compact = false }: FrameProps) {
  const tickText = cn("font-mono text-ink-2 tabular-nums", compact ? "text-[0.625rem]" : "text-2xs");
  const title = cn("font-semibold text-ink", compact ? "text-2xs" : "text-xs");
  return (
    <div className="grid grid-cols-[auto_auto_minmax(0,1fr)_auto]" data-chart-frame>
      <div className="col-start-1 row-start-1 flex items-center justify-center pr-0.5" aria-hidden>
        <span className={cn(title, "rotate-180 whitespace-nowrap [writing-mode:vertical-rl]")}>{y.title}</span>
      </div>
      <div className={cn("relative col-start-2 row-start-1", yLabelWidth, y.kind === "linear" ? tickText : "text-2xs text-ink-2")} style={{ height }} aria-hidden data-labels="y">
        <YLabels axis={y} />
      </div>
      <div className="relative col-start-3 row-start-1" style={{ height }}>
        <svg role="img" aria-label={label} width="100%" height={height} className="absolute inset-0 overflow-visible">
          {children}
          <g className="fill-none stroke-ink" strokeWidth={1} shapeRendering="crispEdges">
            <rect x={0} y={0} width="100%" height={height} data-box />
            <XTicks axis={x} height={height} />
            <YTicks axis={y} height={height} />
          </g>
        </svg>
        {overlay && (
          <div className={cn("pointer-events-none absolute inset-0", tickText)} aria-hidden data-labels="values">
            {overlay}
          </div>
        )}
      </div>
      <div className={cn("relative col-start-4 row-start-1", end ? "w-14" : "w-4", tickText)} style={{ height }} aria-hidden data-labels="end">
        {end?.map((text, i) => (
          <span key={i} className="absolute right-0 left-1.5 -translate-y-1/2 truncate text-ink" style={{ top: `${bandCentre(i, end.length) * 100}%` }}>
            {text}
          </span>
        ))}
      </div>
      <div className={cn("relative col-start-3 row-start-2", compact ? "h-4" : "h-5", tickText)} aria-hidden data-labels="x">
        <XLabels axis={x} />
      </div>
      <div className={cn("col-start-3 row-start-3 text-center", title)} aria-hidden>
        {x.title}
      </div>
    </div>
  );
}

/** A panel: a short name, a one-sentence takeaway as the title, the chart, its legend and an sr-only data table. */
export function ChartPanel({ name, takeaway, children, testId, className }: { name: string; takeaway: string; children: ReactNode; testId?: string; className?: string }) {
  return (
    <figure className={cn("relative grid min-w-0 content-start gap-3 bg-surface px-5 py-4", className)} data-testid={testId}>
      <figcaption className="grid gap-0.5">
        <span className="text-xs text-ink-3">{name}</span>
        <span className="text-[0.9375rem] font-semibold text-ink">{takeaway}</span>
      </figcaption>
      {children}
    </figure>
  );
}

/** Screen readers get the chart's numbers as a table. */
export function DataTable({ caption, head, rows }: { caption: string; head: string[]; rows: (string | number)[][] }) {
  return (
    // a clipped 1px wrapper: the table keeps its table semantics and its cells never widen the page
    <div className="sr-only">
      <table>
        <caption>{caption}</caption>
        <thead>
          <tr>
            {head.map((h, i) => (
              <th key={i} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) =>
                j === 0 ? (
                  <th key={j} scope="row">
                    {c}
                  </th>
                ) : (
                  <td key={j}>{c}</td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
