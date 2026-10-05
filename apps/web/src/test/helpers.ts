import { randomBytes } from "node:crypto";
import { openDb, type Db } from "@/lib/db/db";
import { appSettings, invites, users, type Role, type User } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { createInvite, type CreateInviteInput } from "@/lib/auth/invites";
import type { Actor, VerifiedIdentity } from "@/lib/auth/types";
import { TEST_EPOCH } from "@/lib/allocation/testing/synthetic";

export const BOOTSTRAP_EMAIL = "admin.bootstrap@example.test";

export function testEnv(): void {
  process.env.ROSGRADER_SECRET_KEY = randomBytes(32).toString("base64");
  process.env.ROSGRADER_BOOTSTRAP_ADMIN_EMAIL = BOOTSTRAP_EMAIL;
  process.env.ROSGRADER_BASE_URL = "https://rosgrader.example.test";
}

/** A migrated in-memory database. Live mode by default (so existing behaviour is tested as before); `{ safe: true }` keeps the default safe mode. */
export function memoryDb(opts: { safe?: boolean } = {}): Db {
  const db = openDb(":memory:");
  if (!opts.safe) {
    db.insert(appSettings).values({ key: "safety.mode", value: "live", updatedAt: TEST_EPOCH }).run();
  }
  return db;
}

let seq = 0;
export function identity(overrides: Partial<VerifiedIdentity> = {}): VerifiedIdentity {
  seq += 1;
  return {
    moodleUserId: 5000 + seq,
    username: `synthetic${seq}`,
    email: `person${seq}@example.test`,
    fullName: `Synthetic Person ${seq}`,
    ...overrides,
  };
}

export function insertUser(db: Db, role: Role, overrides: Partial<typeof users.$inferInsert> = {}): User {
  seq += 1;
  const [user] = db
    .insert(users)
    .values({
      role,
      email: `user${seq}@example.test`,
      emailVouched: true,
      username: `user${seq}`,
      fullName: `User ${seq}`,
      createdAt: TEST_EPOCH,
      ...overrides,
    })
    .returning()
    .all();
  return user;
}

let legacySeq = 0;

/**
 * S33: every new invite needs an email, but databases still hold invites made without one, and the TalTech relay
 * gate (behind `ROSGRADER_TALTECH_SIGNIN`) still redeems them. Without `boundEmail` this makes such an unbound invite.
 */
export function legacyInvite(db: Db, actor: Actor, input: CreateInviteInput, now?: Date): ReturnType<typeof createInvite> {
  if (input.boundEmail) return createInvite(db, actor, input, now);
  legacySeq += 1;
  const made = createInvite(db, actor, { ...input, boundEmail: `legacy-unbound-${legacySeq}@example.test` }, now);
  db.update(invites).set({ boundEmail: null }).where(eq(invites.id, made.invite.id)).run();
  return { ...made, invite: { ...made.invite, boundEmail: null } };
}
