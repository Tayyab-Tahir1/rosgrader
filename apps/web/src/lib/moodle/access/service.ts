import { and, asc, desc, eq } from "drizzle-orm";
import { type Actor, DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { moodleConnections, type User, users } from "@/lib/db/schema";
import { effectiveReviewer } from "@/lib/review/reviewer";
import { accessOf, type MoodleAccess, ownAccess } from "./connections";

type Reader = Pick<Db, "select">;

/**
 * The course-wide Moodle access for **sync and file downloads** (reads only): the reviewing admin's own connection,
 * else any connected active admin (most recently confirmed first). Null when no admin has connected Moodle.
 */
export function serviceAccess(db: Reader, courseId: number): MoodleAccess | null {
  const reviewer = effectiveReviewer(db, courseId);
  const preferred = reviewer ? ownAccess(db, reviewer.id) : null;
  if (preferred) return preferred;
  const candidates = db
    .select({ userId: moodleConnections.userId, encToken: moodleConnections.encToken })
    .from(moodleConnections)
    .innerJoin(users, eq(users.id, moodleConnections.userId))
    .where(and(eq(moodleConnections.status, "ok"), eq(users.role, "admin"), eq(users.active, true)))
    .orderBy(desc(moodleConnections.lastOkAt), asc(moodleConnections.userId))
    .all();
  for (const candidate of candidates) {
    const access = accessOf(candidate);
    if (access) return access;
  }
  return null;
}

/**
 * What a page should say about Moodle access for this course: `ok`; for admins `connect` (nobody connected) or
 * `expired` (their own connection expired and nobody else's works); for graders only `waiting`.
 */
export type ServiceAccessState = { kind: "ok" } | { kind: "connect" } | { kind: "expired" } | { kind: "waiting" };

export function serviceAccessState(db: Reader, courseId: number, viewer: Pick<User, "id" | "role">): ServiceAccessState {
  if (serviceAccess(db, courseId)) return { kind: "ok" };
  if (viewer.role !== "admin") return { kind: "waiting" };
  const mine = db.select({ status: moodleConnections.status }).from(moodleConnections).where(eq(moodleConnections.userId, viewer.id)).get();
  return mine?.status === "expired" ? { kind: "expired" } : { kind: "connect" };
}

/** Where admins connect or reconnect their Moodle access. */
export const MOODLE_CONNECTION_PATH = "/admin/moodle";

/**
 * Publishing (and any other Moodle write) uses the acting admin's **own** Moodle access, never the service access:
 * Moodle records who graded. Throws `no_moodle_access` with copy pointing at the connection page.
 */
export function publishAccess(db: Reader, actor: Actor): MoodleAccess {
  const access = ownAccess(db, actor.id);
  if (access) return access;
  const expired = db.select({ status: moodleConnections.status }).from(moodleConnections).where(eq(moodleConnections.userId, actor.id)).get()?.status === "expired";
  throw new DomainError(
    "no_moodle_access",
    expired
      ? "Your Moodle access expired. Reconnect it in Admin → Moodle connection, then publish again."
      : "Publishing uses your own Moodle access. Connect it in Admin → Moodle connection, then publish again.",
  );
}
