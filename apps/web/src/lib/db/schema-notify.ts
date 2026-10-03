import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { EMAIL_KINDS, NOTIFY_KINDS } from "./notify-kinds";
import { users } from "./schema";

export * from "./notify-kinds";

const timestamp = (name: string) => integer(name, { mode: "timestamp_ms" });

export interface NotificationPayload {
  title: string;
  body: string;
  /** App path ("/queue/12"), never an absolute URL. */
  link: string;
}

/**
 * S20: a user's in-app notification. Emails identify students by code only; these rows do too. `dedupeKey` makes
 * every emitter idempotent: the same event never lands twice for the same person.
 */
export const notifications = sqliteTable(
  "notifications",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: NOTIFY_KINDS }).notNull(),
    payload: text("payload", { mode: "json" }).$type<NotificationPayload>().notNull(),
    dedupeKey: text("dedupe_key").notNull(),
    readAt: timestamp("read_at"),
    createdAt: timestamp("created_at").notNull(),
  },
  (t) => [uniqueIndex("notifications_user_dedupe_unique").on(t.userId, t.dedupeKey), index("notifications_user_read_idx").on(t.userId, t.readAt)],
);

/** S20: per-person email switch per kind. No row = on. */
export const notificationPrefs = sqliteTable(
  "notification_prefs",
  {
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: EMAIL_KINDS }).notNull(),
    emailEnabled: integer("email_enabled", { mode: "boolean" }).notNull(),
    updatedAt: timestamp("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.kind] })],
);

export type NotificationRow = typeof notifications.$inferSelect;
