import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { users } from "./schema";

const timestamp = (name: string) => integer(name, { mode: "timestamp_ms" });

export const RETENTION_TRIGGERS = ["schedule", "manual"] as const;
export type RetentionTrigger = (typeof RETENTION_TRIGGERS)[number];

/** Per-rule result of one cleanup run (lib/retention). */
export interface RetentionCounts {
  submissions: number;
  peers: number;
  reports: number;
  outbox: number;
  tmp: number;
  reminders: number;
}

/** S13: one automatic or manual cleanup run. A skipped run (update in progress) is recorded too, with `skipped`. */
export const retentionRuns = sqliteTable(
  "retention_runs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    trigger: text("trigger", { enum: RETENTION_TRIGGERS }).notNull(),
    actorId: integer("actor_id").references(() => users.id),
    startedAt: timestamp("started_at").notNull(),
    finishedAt: timestamp("finished_at"),
    counts: text("counts", { mode: "json" }).$type<RetentionCounts>(),
    bytesFreed: integer("bytes_freed").notNull().default(0),
    skipped: text("skipped"),
    error: text("error"),
  },
  (t) => [index("retention_runs_started_idx").on(t.startedAt)],
);

export type RetentionRun = typeof retentionRuns.$inferSelect;
