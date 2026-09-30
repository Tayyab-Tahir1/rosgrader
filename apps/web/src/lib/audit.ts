import type { Db } from "@/lib/db/db";
import { auditLog } from "@/lib/db/schema";

export interface AuditEntry {
  actorId: number | null;
  action: string;
  target?: string;
  meta?: Record<string, unknown>;
}

/** Append an entry to the audit log. Every mutation in the app calls this. */
export function audit(db: Pick<Db, "insert">, entry: AuditEntry, now: Date = new Date()): void {
  db.insert(auditLog)
    .values({
      actorId: entry.actorId,
      action: entry.action,
      target: entry.target ?? null,
      meta: entry.meta ?? null,
      at: now,
    })
    .run();
}
