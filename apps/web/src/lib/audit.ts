import { desc, eq } from "drizzle-orm";
import { assertAdmin } from "@/lib/auth/authorize";
import type { Actor } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { auditLog, users } from "@/lib/db/schema";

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

export interface AuditView {
  id: number;
  at: Date;
  action: string;
  target: string | null;
  meta: Record<string, unknown> | null;
  actorName: string | null;
}

/** Newest audit entries first; admin-only. */
export function listAudit(db: Db, actor: Actor, limit = 200): AuditView[] {
  assertAdmin(db, actor);
  return db
    .select({
      id: auditLog.id,
      at: auditLog.at,
      action: auditLog.action,
      target: auditLog.target,
      meta: auditLog.meta,
      actorName: users.fullName,
    })
    .from(auditLog)
    .leftJoin(users, eq(users.id, auditLog.actorId))
    .orderBy(desc(auditLog.at), desc(auditLog.id))
    .limit(limit)
    .all();
}
