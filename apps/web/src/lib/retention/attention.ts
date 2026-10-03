import { dataDir } from "@/lib/db/db";
import type { Db } from "@/lib/db/db";
import { coursesToReview } from "./courses";
import { getRetentionSettings } from "./settings";
import { DISK_WARN_PERCENT, diskInfo } from "./usage";

/** What admins see on every page: the Storage nav badge and, from 80 % disk use, a banner (`diskPercent`). */
export async function storageAttention(db: Pick<Db, "select">, dir: string = dataDir(), now: Date = new Date()): Promise<{ coursesToReview: number; diskPercent: number | null }> {
  const disk = await diskInfo(dir);
  return {
    coursesToReview: coursesToReview(db, getRetentionSettings(db), now).length,
    diskPercent: disk && disk.usedPercent >= DISK_WARN_PERCENT ? disk.usedPercent : null,
  };
}
