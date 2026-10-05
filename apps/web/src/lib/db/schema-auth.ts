import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { users } from "./schema";

const timestamp = (name: string) => integer(name, { mode: "timestamp_ms" });

/** S33: what a password link is for. `setup` = the user has no password yet; `reset` = they forgot it. */
export const PASSWORD_LINK_PURPOSES = ["setup", "reset"] as const;
export type PasswordLinkPurpose = (typeof PASSWORD_LINK_PURPOSES)[number];

/** S33 (PLAN §3 "Email + password sign-in"): a user's password as an scrypt string `scrypt$N$r$p$<salt>$<hash>`. */
export const userPasswords = sqliteTable("user_passwords", {
  userId: integer("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  hash: text("hash").notNull(),
  setAt: timestamp("set_at").notNull(),
});

/**
 * S33: the optional authenticator-app second step (TOTP). Secrets are AES-GCM encrypted (lib/crypto). A setup in
 * progress keeps its secret in `pending_enc_secret` until the first code confirms it; `last_used_step` stops replay.
 */
export const userTotp = sqliteTable("user_totp", {
  userId: integer("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  encSecret: text("enc_secret"),
  enabledAt: timestamp("enabled_at"),
  pendingEncSecret: text("pending_enc_secret"),
  /** When the pending secret was made; the daily cleanup drops pending secrets older than a day. */
  pendingAt: timestamp("pending_at"),
  lastUsedStep: integer("last_used_step"),
});

/** S33: one-time password set-up / reset links. Only the sha256 of the token is stored. */
export const passwordTokens = sqliteTable(
  "password_tokens",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userId: integer("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    /** CHECK (purpose in ('setup', 'reset')) is hand-added in 0026. */
    purpose: text("purpose", { enum: PASSWORD_LINK_PURPOSES }).notNull(),
    createdBy: integer("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    usedAt: timestamp("used_at"),
  },
  (t) => [uniqueIndex("password_tokens_hash_unique").on(t.tokenHash), index("password_tokens_user_idx").on(t.userId)],
);

export type UserPassword = typeof userPasswords.$inferSelect;
export type UserTotp = typeof userTotp.$inferSelect;
export type PasswordToken = typeof passwordTokens.$inferSelect;
