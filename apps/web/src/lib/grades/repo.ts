import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "@/lib/db/db";
import { gradeAdjustments, grades, scoreOverrides, taskSettings, tasks } from "@/lib/db/schema";
import { getSafetyMode } from "@/lib/safety/mode";
import { type AdjustmentLine, computeFinalScore, type ScoreResult } from "./score";

type Reader = Pick<Db, "select">;

export const scoreKey = (taskId: number, studentId: number) => `${taskId}:${studentId}`;

export interface ScoreRecord extends ScoreResult {
  adjustments: (AdjustmentLine & { id: number; createdAt: Date; createdBy: number | null })[];
  override: { id: number; value: number; reason: string; createdAt: Date; createdBy: number } | null;
  gradeId: number | null;
  graderId: number | null;
}

/**
 * Final scores for every task × student that has a current grade, an active adjustment or an override, over the
 * given tasks. Keyed by `scoreKey(taskId, studentId)`.
 */
export function loadScores(db: Reader, taskIds: number[], env: Record<string, string | undefined> = process.env): Map<string, ScoreRecord> {
  const out = new Map<string, ScoreRecord>();
  if (taskIds.length === 0) return out;
  const current = db
    .select({ id: grades.id, taskId: grades.taskId, studentId: grades.studentId, graderId: grades.graderId, points: grades.points })
    .from(grades)
    .where(and(inArray(grades.taskId, taskIds), eq(grades.isCurrent, true)))
    .all();
  // Test adjustments/overrides (entered in safe mode) count while testing, but never once the app is live.
  const live = getSafetyMode(db, env).mode === "live";
  const activeAdjustments = db
    .select()
    .from(gradeAdjustments)
    .where(and(inArray(gradeAdjustments.taskId, taskIds), isNull(gradeAdjustments.removedAt)))
    .all()
    .filter((a) => !(live && a.isTest));
  // a test tombstone hides the real adjustment it names (safe mode only: in live mode no test row is read at all)
  const hidden = new Set(activeAdjustments.flatMap((a) => (a.tombstoneOf !== null ? [a.tombstoneOf] : [])));
  const adjustments = activeAdjustments.filter((a) => a.tombstoneOf === null && !hidden.has(a.id));
  // one override per task × student: while testing, the test override (or a tombstone = "none") shadows the real one
  const shown = new Map<string, typeof scoreOverrides.$inferSelect>();
  for (const o of db
    .select()
    .from(scoreOverrides)
    .where(and(inArray(scoreOverrides.taskId, taskIds), isNull(scoreOverrides.clearedAt)))
    .all()
    .filter((o) => !(live && o.isTest))) {
    const k = scoreKey(o.taskId, o.studentId);
    const prev = shown.get(k);
    if (!prev || (o.isTest && !prev.isTest)) shown.set(k, o);
  }
  const overrides = [...shown.values()].filter((o) => !o.isTombstone);
  // S52: the task's maximum (Moodle's) caps rubric + adjustments
  const maxima = new Map(
    db
      .select({ id: tasks.id, max: tasks.maxGrade })
      .from(tasks)
      .where(inArray(tasks.id, taskIds))
      .all()
      .map((t) => [t.id, t.max]),
  );
  const negative = new Map(
    db
      .select({ taskId: taskSettings.taskId, allow: taskSettings.allowNegative })
      .from(taskSettings)
      .where(inArray(taskSettings.taskId, taskIds))
      .all()
      .map((s) => [s.taskId, s.allow]),
  );

  const keys = new Set<string>();
  const gradeBy = new Map(current.map((g) => [scoreKey(g.taskId, g.studentId), g]));
  const adjBy = new Map<string, typeof adjustments>();
  for (const a of adjustments) {
    const k = scoreKey(a.taskId, a.studentId);
    adjBy.set(k, [...(adjBy.get(k) ?? []), a]);
  }
  const ovBy = new Map(overrides.map((o) => [scoreKey(o.taskId, o.studentId), o]));
  for (const k of [...gradeBy.keys(), ...adjBy.keys(), ...ovBy.keys()]) keys.add(k);

  for (const k of keys) {
    const taskId = Number(k.split(":")[0]);
    const g = gradeBy.get(k);
    const adj = (adjBy.get(k) ?? []).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id - b.id);
    const ov = ovBy.get(k);
    const result = computeFinalScore({
      rubricScore: g?.points ?? null,
      adjustments: adj,
      override: ov ? { value: ov.value, reason: ov.reason } : null,
      allowNegative: negative.get(taskId) ?? false,
      maxScore: maxima.get(taskId) ?? null,
    });
    out.set(k, {
      ...result,
      adjustments: adj.map((a) => ({ id: a.id, points: a.points, reason: a.reason, kind: a.kind, createdAt: a.createdAt, createdBy: a.createdBy })),
      override: ov ? { id: ov.id, value: ov.value, reason: ov.reason, createdAt: ov.createdAt, createdBy: ov.createdBy } : null,
      gradeId: g?.id ?? null,
      graderId: g?.graderId ?? null,
    });
  }
  return out;
}
