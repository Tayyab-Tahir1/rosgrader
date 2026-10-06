import { and, count, desc, eq, isNull, notInArray, type SQL } from "drizzle-orm";
import type { Db } from "@/lib/db/db";
import { notifications, type NotifyKind, users } from "@/lib/db/schema";

export const INBOX_LIMIT = 100;
/** Kinds only admins receive: hidden again from someone who is no longer an admin. */
const ADMIN_KINDS: NotifyKind[] = ["review_waiting", "drop_needs_reassign", "invite_accepted"];
/** A plain app path: one leading "/", no second "/" or "\" after it, no whitespace or backslash anywhere. */
const APP_PATH = /^\/(?![/\\])[^\s\\]*$/;

/** The user's own rows, minus admin-only kinds when they are not an admin (any more). */
function visible(db: Pick<Db, "select">, userId: number): SQL {
  const role = db.select({ role: users.role }).from(users).where(eq(users.id, userId)).get()?.role;
  const own = eq(notifications.userId, userId);
  return role === "admin" ? own : and(own, notInArray(notifications.kind, ADMIN_KINDS))!;
}

export interface InboxItem {
  id: number;
  kind: NotifyKind;
  title: string;
  body: string;
  /** App path; always starts with "/". */
  link: string;
  createdAt: Date;
  readAt: Date | null;
}

const safeLink = (link: string) => (APP_PATH.test(link) ? link : "/notifications");

/** A user's own notifications, newest first (`/notifications`). */
export function listNotifications(db: Pick<Db, "select">, userId: number, limit = INBOX_LIMIT): InboxItem[] {
  return db
    .select()
    .from(notifications)
    .where(visible(db, userId))
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(limit)
    .all()
    .map((n) => ({
      id: n.id,
      kind: n.kind,
      title: n.payload.title,
      body: n.payload.body,
      // stored links are app paths; anything else is never rendered as a link target
      link: safeLink(n.payload.link),
      createdAt: n.createdAt,
      readAt: n.readAt,
    }));
}

/** The top-bar count (indexed on user + read_at). */
export function unreadCount(db: Pick<Db, "select">, userId: number): number {
  const [row] = db
    .select({ n: count() })
    .from(notifications)
    .where(and(visible(db, userId), isNull(notifications.readAt)))
    .all();
  return row?.n ?? 0;
}

/** "Mark all read" — the user's own rows only. */
export function markAllRead(db: Pick<Db, "update">, userId: number, now: Date = new Date()): void {
  db.update(notifications)
    .set({ readAt: now })
    .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)))
    .run();
}

/**
 * A click on one notification (S34): marks it read — only one the user may see — and returns where it leads, a plain
 * app path. An unknown, foreign or hidden id changes nothing and leads back to the list.
 */
export function openNotification(db: Pick<Db, "select" | "update">, userId: number, id: number, now: Date = new Date()): string {
  if (!Number.isSafeInteger(id) || id < 1) return "/notifications";
  const row = db
    .select({ payload: notifications.payload, readAt: notifications.readAt })
    .from(notifications)
    .where(and(visible(db, userId), eq(notifications.id, id)))
    .get();
  if (!row) return "/notifications";
  if (!row.readAt) db.update(notifications).set({ readAt: now }).where(and(eq(notifications.id, id), eq(notifications.userId, userId))).run();
  return safeLink(row.payload.link);
}
