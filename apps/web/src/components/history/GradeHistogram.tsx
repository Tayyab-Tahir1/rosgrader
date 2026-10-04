/**
 * A small grade distribution (S27b): ten 10-point bins over 0–100 as inline SVG, one series in the chart token
 * (--chart-bar, checked with the dataviz palette checks in light and dark), a dashed median marker, a native hover
 * title per bin and a screen-reader table with the same numbers. No client JS.
 */

const W = 200;
const H = 48;
const GAP = 2;
const RADIUS = 3;
const BAR_W = (W - GAP * 9) / 10;

/** Half-open ranges: 9.5 is in "0–<10"; the last bin closes at 100. */
const range = (i: number) => (i === 9 ? "90–100" : `${i * 10}–<${i * 10 + 10}`);
const gradings = (n: number) => `${n} ${n === 1 ? "grading" : "gradings"}`;

/** A bar with rounded top corners, standing on the baseline. */
function barPath(x: number, h: number): string {
  const r = Math.min(RADIUS, h, BAR_W / 2);
  const y = H - h;
  return `M${x},${H}V${y + r}Q${x},${y} ${x + r},${y}H${x + BAR_W - r}Q${x + BAR_W},${y} ${x + BAR_W},${y + r}V${H}Z`;
}

/** `max` is the task's highest grade: grades over 100 (imports allow them) are counted in the last bin, and said so. */
export function GradeHistogram({ bins, median, max, label }: { bins: readonly number[]; median: number | null; max: number | null; label: string }) {
  const total = bins.reduce((a, b) => a + b, 0);
  const peak = Math.max(1, ...bins);
  const over = max !== null && max > 100 ? `; grades over 100 (highest ${max}) are counted in 90–100` : "";
  const name = `${label}: grade distribution of ${gradings(total)}, 0 to 100 in steps of 10${median === null ? "" : `; median ${median}`}${over}`;
  const medianX = median === null ? null : (Math.min(100, Math.max(0, median)) / 100) * W;
  return (
    <figure className="grid gap-1" data-testid="grade-histogram">
      {total === 0 ? (
        <p className="flex h-12 items-center text-xs text-ink-3">No grades to plot</p>
      ) : (
        <svg viewBox={`0 0 ${W} ${H + 1}`} preserveAspectRatio="none" className="h-12 w-full overflow-visible" role="img" aria-label={name}>
          {bins.map((n, i) => {
            const x = i * (BAR_W + GAP);
            const h = (n / peak) * H;
            return (
              <g key={i} className="group">
                {/* the hit target is the whole column, bigger than the bar */}
                <rect x={x} y={0} width={BAR_W} height={H} fill="transparent" />
                {n > 0 && <path d={barPath(x, h)} className="fill-chart-bar transition-opacity group-hover:opacity-80" data-bar data-h={h} />}
                <title>{`${range(i)}: ${gradings(n)}`}</title>
              </g>
            );
          })}
          <line x1={0} x2={W} y1={H + 0.5} y2={H + 0.5} className="stroke-rule-strong" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          {medianX !== null && (
            <g data-median>
              {/* a surface halo keeps the marker readable where it crosses a bar */}
              <line x1={medianX} x2={medianX} y1={0} y2={H} className="stroke-surface" strokeWidth={4} vectorEffect="non-scaling-stroke" />
              <line x1={medianX} x2={medianX} y1={0} y2={H} className="stroke-ink-2" strokeWidth={1.5} strokeDasharray="3 2" vectorEffect="non-scaling-stroke" />
              <title>{`Median ${median}`}</title>
            </g>
          )}
        </svg>
      )}
      <div className="flex justify-between font-mono text-[0.6875rem] text-ink-3 tabular-nums" aria-hidden>
        <span>0</span>
        <span>50</span>
        <span>100</span>
      </div>
      {over && (
        <p className="text-[0.6875rem] text-ink-3" aria-hidden>
          Over 100 counted in the last bar
        </p>
      )}
      <table className="sr-only">
        <caption>{`${label}: gradings per grade range${over}`}</caption>
        <thead>
          <tr>
            <th scope="col">Grade</th>
            <th scope="col">Gradings</th>
          </tr>
        </thead>
        <tbody>
          {bins.map((n, i) => (
            <tr key={i}>
              <th scope="row">{range(i)}</th>
              <td>{n}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
