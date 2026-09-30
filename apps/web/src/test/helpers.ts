import { randomBytes } from "node:crypto";
import { openDb, type Db } from "@/lib/db/db";
import { users, type Role, type User } from "@/lib/db/schema";
import type { VerifiedIdentity } from "@/lib/auth/types";

export const BOOTSTRAP_EMAIL = "admin.bootstrap@example.test";

export function testEnv(): void {
  process.env.ROSGRADER_SECRET_KEY = randomBytes(32).toString("base64");
  process.env.ROSGRADER_BOOTSTRAP_ADMIN_EMAIL = BOOTSTRAP_EMAIL;
  process.env.ROSGRADER_BASE_URL = "https://rosgrader.example.test";
}

export function memoryDb(): Db {
  return openDb(":memory:");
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
      username: `user${seq}`,
      fullName: `User ${seq}`,
      createdAt: new Date(),
      ...overrides,
    })
    .returning()
    .all();
  return user;
}
