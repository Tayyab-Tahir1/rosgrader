import { eq } from "drizzle-orm";
import type { Db } from "@/lib/db/db";
import { type User, users } from "@/lib/db/schema";
import { AccessDeniedError, type Actor } from "./types";

/** Re-read the actor from the database and require an active admin. */
export function assertAdmin(db: Pick<Db, "select">, actor: Actor): User {
  const user = db.select().from(users).where(eq(users.id, actor.id)).get();
  if (!user || !user.active || user.role !== "admin") {
    throw new AccessDeniedError();
  }
  return user;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}
