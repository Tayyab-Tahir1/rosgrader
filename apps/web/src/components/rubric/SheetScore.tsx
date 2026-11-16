import { formatPoints, type SheetTotals } from "@/lib/grades/score";
import { cn } from "@/lib/utils";

const of = (max: number) => <span className="font-normal text-ink-3">of {formatPoints(max)}</span>;

/**
 * S53: the sheet's points as they count. A sheet with a bonus part shows the compulsory part, the bonus part and the
 * total; the total never shows more than the task's maximum (at most 100), and says so when the bonus was cut.
 * `inline` sits in the sheet header's progress line, `rows` in the Submit summary.
 */
export function SheetScore({ totals, variant }: { totals: SheetTotals; variant: "inline" | "rows" }) {
  const { parts } = totals;
  const cut = totals.capped ? ` · ${formatPoints(totals.raw)} on the sheet, capped at ${formatPoints(totals.points)}` : "";
  if (variant === "inline") {
    return (
      <span data-testid="sheet-points">
        {parts && (
          <>
            <span data-testid="sheet-points-compulsory">
              Compulsory {formatPoints(parts.compulsory.points)}/{formatPoints(parts.compulsory.max)}
            </span>
            {" · "}
            <span className="text-bonus" data-testid="sheet-points-bonus">
              Bonus +{formatPoints(parts.bonus.points)}/{formatPoints(parts.bonus.max)}
            </span>
            {" · "}
          </>
        )}
        <span className={cn(parts && "font-semibold text-ink")} data-testid="sheet-points-total">
          {parts ? "Total " : ""}
          {formatPoints(totals.points)} pts <span className="font-normal text-ink-3">(max {formatPoints(totals.max)})</span>
        </span>
        {cut && <span className="text-ink-3">{cut}</span>}
      </span>
    );
  }
  return (
    <>
      {parts && (
        <>
          <div className="flex justify-between gap-4">
            <dt className="text-ink-2">Compulsory part</dt>
            <dd className="font-mono" data-testid="summary-compulsory">
              {formatPoints(parts.compulsory.points)} {of(parts.compulsory.max)}
            </dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-bonus">Bonus part</dt>
            <dd className="font-mono text-bonus" data-testid="summary-bonus">
              +{formatPoints(parts.bonus.points)} {of(parts.bonus.max)}
            </dd>
          </div>
        </>
      )}
      <div className={cn("flex justify-between gap-4", parts && "border-t border-rule pt-1.5")}>
        <dt className="text-ink-2">{parts ? "Total (rubric)" : "Points (rubric)"}</dt>
        <dd className="font-mono font-semibold" data-testid="summary-points">
          {formatPoints(totals.points)} {of(totals.max)}
        </dd>
      </div>
    </>
  );
}

/** Under the Submit summary when the bonus was cut: why the total is lower than the sheet's sum. */
export function CappedNote({ totals }: { totals: SheetTotals }) {
  if (!totals.capped) return null;
  return (
    <p className="text-xs text-ink-3" data-testid="summary-capped">
      The sheet adds up to {formatPoints(totals.raw)}; a task counts at most {formatPoints(totals.points)}, so bonus points only fill points lost elsewhere.
    </p>
  );
}
