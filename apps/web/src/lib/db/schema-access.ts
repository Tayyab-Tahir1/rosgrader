import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { type MoodleCapabilities, users } from "./schema";

export const MOODLE_CONNECTION_STATUSES = ["ok", "expired"] as const;
export type MoodleConnectionStatus = (typeof MOODLE_CONNECTION_STATUSES)[number];

/**
 * A user's own Moodle access (PLAN §3 "Sign in with Microsoft"): the Moodle mobile-app token of the **same person**
 * (bound by Moodle user id), AES-GCM encrypted. Only admins keep one; sync and downloads use a connected admin's.
 */
export const moodleConnections = sqliteTable(
  "moodle_connections",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    encToken: text("enc_token").notNull(),
    moodleUserId: integer("moodle_user_id").notNull(),
    username: text("username").notNull(),
    capabilities: text("capabilities", { mode: "json" }).$type<MoodleCapabilities>(),
    connectedAt: integer("connected_at", { mode: "timestamp_ms" }).notNull(),
    lastOkAt: integer("last_ok_at", { mode: "timestamp_ms" }),
    status: text("status", { enum: MOODLE_CONNECTION_STATUSES }).notNull().default("ok"),
    /**
     * S33: when this token was first seen. Moodle's mobile launch reuses a still-valid token, so a reconnect can bring
     * back the same token (and expiry); only a new token resets this. Backfilled from connected_at in 0026.
     */
    tokenSeenAt: integer("token_seen_at", { mode: "timestamp_ms" }),
    /** S33: the token's expiry as the admin read it in Moodle (Preferences → Security keys); null = estimated. */
    tokenValidUntil: integer("token_valid_until", { mode: "timestamp_ms" }),
  },
  (t) => [
    uniqueIndex("moodle_connections_user_unique").on(t.userId),
    uniqueIndex("moodle_connections_moodle_user_unique").on(t.moodleUserId),
    index("moodle_connections_status_idx").on(t.status),
  ],
);

export type MoodleConnection = typeof moodleConnections.$inferSelect;
