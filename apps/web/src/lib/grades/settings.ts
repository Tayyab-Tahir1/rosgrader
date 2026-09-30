import { eq } from "drizzle-orm";
import type { Db } from "@/lib/db/db";
import { type LatePenaltyConfig, taskSettings } from "@/lib/db/schema";

export const DEFAULT_LATE_PENALTY: LatePenaltyConfig = { enabled: false, pointsPerDay: 1, cap: null, graceMinutes: 0 };

export interface EffectiveTaskSettings {
  latePenalty: LatePenaltyConfig;
  allowNegative: boolean;
  similarity: { flag: number; strong: number };
  appendToSheet: boolean;
}

/** Task settings with defaults (late penalty off, similarity 0.5 flag / 0.8 strong, no sheet append). */
export function taskSettingsOf(db: Pick<Db, "select">, taskId: number): EffectiveTaskSettings {
  const row = db.select().from(taskSettings).where(eq(taskSettings.taskId, taskId)).get();
  return {
    latePenalty: { ...DEFAULT_LATE_PENALTY, ...(row?.latePenalty ?? {}) },
    allowNegative: row?.allowNegative ?? false,
    similarity: { flag: row?.similarityFlag ?? 0.5, strong: row?.similarityStrong ?? 0.8 },
    appendToSheet: row?.appendToSheet ?? false,
  };
}
