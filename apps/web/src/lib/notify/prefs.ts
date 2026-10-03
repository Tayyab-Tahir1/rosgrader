import { and, eq } from "drizzle-orm";
import { audit } from "@/lib/audit";
import { DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { notificationPrefs, users } from "@/lib/db/schema";
import { EMAIL_KINDS, type EmailKind } from "./kinds";

type Reader = Pick<Db, "select">;

/** Is this kind of email on for the user? Every kind is on until they switch it off. */
export function emailEnabled(db: Reader, userId: number, kind: EmailKind): boolean {
  const row = db
    .select({ on: notificationPrefs.emailEnabled })
    .from(notificationPrefs)
    .where(and(eq(notificationPrefs.userId, userId), eq(notificationPrefs.kind, kind)))
    .get();
  return row?.on ?? true;
}

export function emailPrefsOf(db: Reader, userId: number): Record<EmailKind, boolean> {
  const stored = new Map(
    db
      .select({ kind: notificationPrefs.kind, on: notificationPrefs.emailEnabled })
      .from(notificationPrefs)
      .where(eq(notificationPrefs.userId, userId))
      .all()
      .map((r) => [r.kind, r.on]),
  );
  return Object.fromEntries(EMAIL_KINDS.map((k) => [k, stored.get(k) ?? true])) as Record<EmailKind, boolean>;
}

/**
 * Profile → Notifications: switch email kinds on or off for yourself (audited once per save). `grade_due` also keeps
 * the legacy `users.reminders_opt_out` column in step, so a rollback to a version without prefs keeps the choice.
 */
export function setEmailPrefs(db: Db, userId: number, prefs: Partial<Record<EmailKind, boolean>>, now: Date = new Date()): void {
  db.transaction((tx) => {
    const user = tx.select({ id: users.id, active: users.active }).from(users).where(eq(users.id, userId)).get();
    if (!user?.active) throw new DomainError("not_found", "Account not found");
    const changed: Partial<Record<EmailKind, boolean>> = {};
    for (const kind of EMAIL_KINDS) {
      const on = prefs[kind];
      if (on === undefined || emailEnabled(tx, userId, kind) === on) continue;
      tx.insert(notificationPrefs)
        .values({ userId, kind, emailEnabled: on, updatedAt: now })
        .onConflictDoUpdate({ target: [notificationPrefs.userId, notificationPrefs.kind], set: { emailEnabled: on, updatedAt: now } })
        .run();
      if (kind === "grade_due") tx.update(users).set({ remindersOptOut: !on }).where(eq(users.id, userId)).run();
      changed[kind] = on;
    }
    if (Object.keys(changed).length > 0) audit(tx, { actorId: userId, action: "user.notify_prefs", target: `user:${userId}`, meta: changed }, now);
  });
}

export function setEmailPref(db: Db, userId: number, kind: EmailKind, enabled: boolean, now: Date = new Date()): void {
  setEmailPrefs(db, userId, { [kind]: enabled }, now);
}
