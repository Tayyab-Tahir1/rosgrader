import "server-only";
import type { User } from "@/lib/db/schema";
import { getDb } from "@/lib/db/db";
import { type MoodleAccess, markAccessExpired, markAccessOk } from "@/lib/moodle/access/connections";
import { kickMailWorker } from "@/lib/mail/worker";
import { serviceAccess, serviceAccessState } from "@/lib/moodle/access/service";
import { moodleClientFromEnv } from "@/lib/moodle/client";
import { MoodleAuthError } from "@/lib/moodle/errors";
import { syncCourseIfStale } from "@/lib/moodle/sync";
import { refreshLatePenalties } from "@/lib/grades/adjustments";

/**
 * What the queue says about Moodle: admins are asked to `connect` (nobody has) or to reconnect their `expired` access;
 * graders only ever see `waiting` (they never need Moodle access themselves).
 */
export type SyncNotice = { kind: "connect" } | { kind: "expired" } | { kind: "waiting" } | { kind: "error"; message: string } | null;

/**
 * PLAN §5 data flow: opening a queue refreshes the course from Moodle when it is older than 5 minutes, with the
 * course's service access (a connected admin's, lib/moodle/access). Never blocks the page: failures come back as a notice.
 */
export async function syncIfStale(viewer: User, courseId: number): Promise<SyncNotice> {
  if (!process.env.MOODLE_URL) return null;
  const db = getDb();
  const access = serviceAccess(db, courseId);
  if (!access) {
    const state = serviceAccessState(db, courseId, viewer);
    return state.kind === "ok" ? null : state;
  }
  try {
    const result = await Promise.race([
      syncCourseIfStale({ db, moodle: moodleClientFromEnv() }, courseId, access.token),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Moodle did not answer within 20 s")), 20_000)),
    ]);
    if (result) {
      markAccessOk(db, access.userId);
      // submission times and extensions may have moved: keep the automatic late penalties in line
      refreshLatePenalties(db, courseId);
    }
    return null;
  } catch (error) {
    if (error instanceof MoodleAuthError) {
      expireAccess(access);
      const state = serviceAccessState(db, courseId, viewer);
      return state.kind === "ok" ? null : state;
    }
    return { kind: "error", message: error instanceof Error ? error.message : "Moodle sync failed" };
  }
}

/** Moodle refused this access: stop using it (audited) until its admin reconnects. The lib raises the admin alerts (S33): send their mail now. */
export function expireAccess(access: MoodleAccess): void {
  if (markAccessExpired(getDb(), access.userId)) kickMailWorker();
}

/** Human copy for Moodle failures in admin actions. */
export function moodleErrorMessage(error: unknown): string {
  if (error instanceof MoodleAuthError) return "The Moodle access expired. Reconnect it in Admin → Moodle connection, then retry.";
  return error instanceof Error ? error.message : "Moodle request failed";
}
