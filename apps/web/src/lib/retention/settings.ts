import { eq } from "drizzle-orm";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { assertAdmin } from "@/lib/auth/authorize";
import { type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { appSettings } from "@/lib/db/schema";

/** PLAN §3 "Data retention" defaults; admins adjust them in Admin → Storage. */
export const RETENTION_DEFAULTS = {
  enabled: true,
  /** Downloaded files of a student whose grade for that task was really published (never a dry run) this long ago. */
  purgeAfterPublishDays: 30,
  /** Files of an archived course's published students this long after archiving (they cannot be fetched again). */
  archivedCourseDays: 30,
  /** Sent, suppressed and failed outbox rows. */
  outboxDays: 90,
  /** Admins are asked "delete or keep?" this long after a course ended. */
  reminderAfterEndDays: 365,
} as const;

export type RetentionSettings = { -readonly [K in keyof typeof RETENTION_DEFAULTS]: (typeof RETENTION_DEFAULTS)[K] extends boolean ? boolean : number };

const KEY = "retention.settings";
const days = (max: number) => z.coerce.number().int().min(1).max(max);
const schema = z.object({
  enabled: z.boolean(),
  purgeAfterPublishDays: days(3650),
  archivedCourseDays: days(3650),
  outboxDays: days(3650),
  reminderAfterEndDays: days(3650),
});

export function getRetentionSettings(db: Pick<Db, "select">): RetentionSettings {
  const row = db.select().from(appSettings).where(eq(appSettings.key, KEY)).get();
  if (!row) return { ...RETENTION_DEFAULTS };
  try {
    const parsed = schema.partial().safeParse(JSON.parse(row.value));
    return { ...RETENTION_DEFAULTS, ...(parsed.success ? parsed.data : {}) };
  } catch {
    return { ...RETENTION_DEFAULTS };
  }
}

/** Admin only, validated, audited (`retention.settings` with the old and new values). */
export function saveRetentionSettings(db: Db, actor: Actor, input: unknown, now: Date = new Date()): RetentionSettings {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new DomainError("invalid_retention_settings", "Each period must be a whole number of days between 1 and 3650.");
  return db.transaction((tx) => {
    assertAdmin(tx, actor);
    const before = getRetentionSettings(tx);
    const value = JSON.stringify(parsed.data);
    tx.insert(appSettings)
      .values({ key: KEY, value, updatedBy: actor.id, updatedAt: now })
      .onConflictDoUpdate({ target: appSettings.key, set: { value, updatedBy: actor.id, updatedAt: now } })
      .run();
    audit(tx, { actorId: actor.id, action: "retention.settings", meta: { before, after: parsed.data } }, now);
    return parsed.data;
  });
}
