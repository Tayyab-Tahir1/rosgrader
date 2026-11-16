import { Gavel } from "lucide-react";
import { formatDelta, formatPoints } from "@/lib/grades/score";
import { cn } from "@/lib/utils";

export interface ScoreView {
  rubricScore: number | null;
  adjustments: { id: number; points: number; reason: string; system: boolean }[];
  override: { value: number; reason: string } | null;
  computed: number | null;
  final: number | null;
  /** S52: rubric + adjustments were above the task's maximum and count as this maximum. */
  cappedAt?: number | null;
  /** S53: the rubric score's compulsory and bonus parts (sheets with a bonus part only). */
  parts?: { compulsory: { points: number; max: number }; bonus: { points: number; max: number } } | null;
}

/** Read-only score parts (graders see admin adjustments and overrides with their reasons). */
export function ScoreBreakdown({ score, className }: { score: ScoreView; className?: string }) {
  return (
    <dl className={cn("grid gap-1 text-[0.8125rem]", className)} data-testid="score-breakdown">
      {score.parts && (
        <>
          <div className="flex justify-between gap-4" data-testid="score-compulsory">
            <dt className="text-ink-2">Compulsory part</dt>
            <dd className="font-mono tabular-nums">
              {formatPoints(score.parts.compulsory.points)} <span className="text-ink-3">of {formatPoints(score.parts.compulsory.max)}</span>
            </dd>
          </div>
          <div className="flex justify-between gap-4" data-testid="score-bonus">
            <dt className="text-bonus">Bonus part</dt>
            <dd className="font-mono tabular-nums text-bonus">
              +{formatPoints(score.parts.bonus.points)} <span className="text-ink-3">of {formatPoints(score.parts.bonus.max)}</span>
            </dd>
          </div>
        </>
      )}
      <div className="flex justify-between gap-4">
        <dt className="text-ink-2">{score.parts ? "Rubric score (both parts)" : "Rubric score"}</dt>
        <dd className="font-mono tabular-nums">{formatPoints(score.rubricScore)}</dd>
      </div>
      {score.adjustments.map((a) => (
        <div key={a.id} className="flex justify-between gap-4" data-testid="score-adjustment">
          <dt className="text-ink-2">
            {a.system ? "Automatic late penalty" : "Adjustment"} <span className="text-ink-3">· {a.reason}</span>
          </dt>
          <dd className={cn("font-mono tabular-nums", a.points < 0 ? "text-fail" : "text-pass")}>{formatDelta(a.points)}</dd>
        </div>
      ))}
      {score.cappedAt !== null && score.cappedAt !== undefined && !score.override && (
        <div className="flex justify-between gap-4" data-testid="score-capped">
          <dt className="text-ink-2">
            Task maximum <span className="text-ink-3">· bonus points only fill points lost elsewhere</span>
          </dt>
          <dd className="font-mono tabular-nums">{formatPoints(score.cappedAt)}</dd>
        </div>
      )}
      {score.override && (
        <div className="flex justify-between gap-4 text-accent" data-testid="score-override">
          <dt className="flex items-center gap-1">
            <Gavel className="size-3.5" aria-hidden /> Final score set by an admin <span className="text-ink-3">· {score.override.reason}</span>
          </dt>
          <dd className="font-mono tabular-nums">
            {formatPoints(score.override.value)} <span className="text-ink-3 line-through">{formatPoints(score.computed)}</span>
          </dd>
        </div>
      )}
      <div className="flex justify-between gap-4 border-t border-rule pt-1 font-semibold">
        <dt>Final</dt>
        <dd className="font-mono tabular-nums">{formatPoints(score.final)}</dd>
      </div>
    </dl>
  );
}
