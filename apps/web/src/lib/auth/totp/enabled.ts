import { and, eq, isNotNull } from "drizzle-orm";
import type { Db } from "@/lib/db/db";
import { userTotp } from "@/lib/db/schema";

/** An authenticator app is confirmed for this user (a setup in progress does not count). */
export function twoStepEnabled(db: Pick<Db, "select">, userId: number): boolean {
  return db.select({ id: userTotp.userId }).from(userTotp).where(and(eq(userTotp.userId, userId), isNotNull(userTotp.encSecret), isNotNull(userTotp.enabledAt))).get() !== undefined;
}
