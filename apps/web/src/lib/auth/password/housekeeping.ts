import { and, isNotNull, lt, or } from "drizzle-orm";
import type { Db } from "@/lib/db/db";
import { passwordTokens, userTotp } from "@/lib/db/schema";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Used or expired links are kept this long (support questions), then deleted. */
const TOKEN_KEEP_MS = 7 * DAY_MS;
/** An authenticator setup nobody confirmed. */
const PENDING_KEEP_MS = DAY_MS;

/** S33, in the daily cleanup: drop old password links and unconfirmed two-step secrets. */
export function pruneAuthSecrets(db: Pick<Db, "delete" | "update">, now: Date): { tokens: number; pending: number } {
  const cutoff = new Date(now.getTime() - TOKEN_KEEP_MS);
  const tokens = db
    .delete(passwordTokens)
    .where(or(lt(passwordTokens.usedAt, cutoff), lt(passwordTokens.expiresAt, cutoff)))
    .run().changes;
  const pending = db
    .update(userTotp)
    .set({ pendingEncSecret: null, pendingAt: null })
    .where(and(isNotNull(userTotp.pendingEncSecret), lt(userTotp.pendingAt, new Date(now.getTime() - PENDING_KEEP_MS))))
    .run().changes;
  return { tokens, pending };
}
