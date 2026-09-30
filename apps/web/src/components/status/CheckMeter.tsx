import { cn } from "@/lib/utils";

export interface CheckCounts {
  pass: number;
  fail: number;
  needsHuman: number;
}

/**
 * Segmented instrument bar for an auto-check run: one segment per rubric row,
 * pass / fail / needs-a-human, followed by a compact textual reading.
 */
export function CheckMeter({ counts, className, compact = false }: { counts: CheckCounts; className?: string; compact?: boolean }) {
  const total = counts.pass + counts.fail + counts.needsHuman;
  const auto = counts.pass + counts.fail;
  const segments = [
    ...Array<string>(counts.pass).fill("bg-pass"),
    ...Array<string>(counts.fail).fill("bg-fail"),
    ...Array<string>(counts.needsHuman).fill("bg-needs-human/70"),
  ];
  const summary = `${auto}/${total} checked automatically, ${counts.fail} failing, ${counts.needsHuman} need you`;
  return (
    <div className={cn("flex items-center gap-2", className)} role="img" aria-label={summary} title={summary}>
      <div className="flex h-[var(--meter-h)] w-24 gap-[var(--meter-seg-gap)]" aria-hidden>
        {segments.map((cls, i) => (
          <span key={i} className={cn("h-full flex-1 rounded-[1px]", cls)} />
        ))}
      </div>
      <span className="font-mono text-xs whitespace-nowrap text-ink-2 tabular-nums" aria-hidden>
        {auto}/{total} auto
        {!compact && counts.needsHuman > 0 && <span className="text-needs-human max-xl:hidden"> · {counts.needsHuman} need you</span>}
      </span>
    </div>
  );
}
