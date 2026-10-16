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

/** S46: the Moodle account a publish uses, and whose it is (the page and the audit name it). */
export interface PublishAccess extends MoodleAccess {
  via: "own" | "fallback";
  name: string;
}

/** The Moodle web-service function a publish calls; a connection known to lack it is tried last. */
const SAVE_GRADE = "mod_assign_save_grade";

/**
 * S46 ("if Moodle is connected then it's fine"): the accounts a publish may use, in order — the acting admin's own
 * working connection, then every other connected active admin's (those whose check found `mod_assign_save_grade`
 * first, then the most recently confirmed). Moodle records the grade under the account used.
 */
export function publishAccessCandidates(db: Reader, actor: Actor): PublishAccess[] {
  const rows = db
    .select({ userId: moodleConnections.userId, encToken: moodleConnections.encToken, capabilities: moodleConnections.capabilities, lastOkAt: moodleConnections.lastOkAt, name: users.fullName })
    .from(moodleConnections)
    .innerJoin(users, eq(users.id, moodleConnections.userId))
    .where(and(eq(moodleConnections.status, "ok"), eq(users.role, "admin"), eq(users.active, true)))
    .orderBy(desc(moodleConnections.lastOkAt), asc(moodleConnections.userId))
    .all();
  const lacks = (r: (typeof rows)[number]) => Number(r.capabilities?.missing.includes(SAVE_GRADE) ?? false);
  const ordered = [...rows].sort((a, b) => Number(b.userId === actor.id) - Number(a.userId === actor.id) || lacks(a) - lacks(b));
  return ordered.flatMap((r) => {
    const access = accessOf(r);
    return access ? [{ ...access, via: r.userId === actor.id ? ("own" as const) : ("fallback" as const), name: r.name }] : [];
  });
}

/** The first account `publishAccessCandidates` offers; throws `no_moodle_access` only when no admin's connection works. */
export function publishAccess(db: Reader, actor: Actor): PublishAccess {
  const [first] = publishAccessCandidates(db, actor);
  if (first) return first;
  const expired = db.select({ status: moodleConnections.status }).from(moodleConnections).where(eq(moodleConnections.userId, actor.id)).get()?.status === "expired";
  throw new DomainError(
    "no_moodle_access",
    expired
      ? "Your Moodle access expired and no other admin's works. Reconnect it in Admin → Moodle connection, then publish again."
      : "Publishing needs a connected Moodle account, and no admin has one. Connect it in Admin → Moodle connection, then publish again.",
  );
}
