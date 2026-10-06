import { and, eq } from "drizzle-orm";
import { baseUrl } from "@/lib/auth/invites";
import type { Db } from "@/lib/db/db";
import { moodleConnections, users } from "@/lib/db/schema";
import { tallinnDay } from "@/lib/notify/grade-by";
import { notify, type Writer } from "@/lib/notify/notify";
import { accessOf } from "./connections";

/**
 * S33 Moodle access alerts. Admins rarely open the app while graders use it daily, and password sign-in no longer
 * renews an admin's Moodle token, so an expiry must reach an admin before graders are blocked. In-app + mandatory mail.
 */
const PATH = "/admin/moodle";
const link = () => `${baseUrl()}${PATH}`;

/** Some active admin still has a working (ok, decryptable) Moodle connection: sync can go on for every grader. */
export function serviceOk(db: Pick<Db, "select">): boolean {
  const rows = db
    .select({ userId: moodleConnections.userId, encToken: moodleConnections.encToken })
    .from(moodleConnections)
    .innerJoin(users, eq(users.id, moodleConnections.userId))
    .where(and(eq(moodleConnections.status, "ok"), eq(users.role, "admin"), eq(users.active, true)))
    .all();
  return rows.some((row) => accessOf(row) !== null);
}

const activeAdminIds = (db: Writer) =>
  db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, "admin"), eq(users.active, true)))
    .all()
    .map((u) => u.id);

/** Every active admin, at most once per Tallinn calendar day (the alert and the daily reminder share the key). */
export function alertSyncStopped(db: Writer, kind: "stopped" | "reminder", now: Date): number {
  return notify(
    db,
    {
      kind: "moodle_access",
      userIds: activeAdminIds(db),
      dedupeKey: (userId) => `moodle_stopped:${tallinnDay(now)}:${userId}`,
      title: "Moodle sync has stopped for all graders",
      body: "No admin has a working Moodle connection. One admin needs to reconnect.",
      mail: { kind, link: link() },
    },
    now,
  );
}

/** On the ok → expired transition: tell the owner, and every admin when no working connection is left. */
export function alertAccessExpired(db: Writer, userId: number, now: Date): void {
  const connection = db.select({ connectedAt: moodleConnections.connectedAt }).from(moodleConnections).where(eq(moodleConnections.userId, userId)).get();
  notify(
    db,
    {
      kind: "moodle_access",
      userIds: [userId],
      dedupeKey: (id) => `moodle_expired:${id}:${connection?.connectedAt.getTime() ?? now.getTime()}`,
      title: "Your Moodle connection expired",
      body: "Reconnect it in Admin → Moodle connection.",
      mail: { kind: "expired", link: link() },
    },
    now,
  );
  if (!serviceOk(db)) alertSyncStopped(db, "stopped", now);
}

/** Once per token: its owner should renew the Moodle key before it expires (see the runbook: reset, then connect). */
export function alertAging(db: Writer, userId: number, token: { seenAt: Date; expiresBy: Date; estimated: boolean }, now: Date): number {
  return notify(
    db,
    {
      kind: "moodle_access",
      userIds: [userId],
      dedupeKey: (id) => `moodle_aging:${id}:${token.seenAt.getTime()}`,
      title: "Your Moodle key expires soon",
      body: "Moodle makes a new key only once this one expires: connect again here then. If your Moodle has Preferences → Security keys, you can reset the key there and connect again now.",
      mail: { kind: "aging", link: link(), expiresBy: token.expiresBy.toISOString(), estimated: token.estimated },
    },
    now,
  );
}
