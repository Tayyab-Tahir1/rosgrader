import "server-only";
import { decrypt } from "@/lib/crypto";
import type { User } from "@/lib/db/schema";
import { getDb } from "@/lib/db/db";
import { moodleClientFromEnv } from "@/lib/moodle/client";
import { MoodleAuthError } from "@/lib/moodle/errors";
import { syncCourseIfStale } from "@/lib/moodle/sync";

export type SyncNotice = { kind: "relogin" } | { kind: "error"; message: string } | null;

/**
 * PLAN §5 data flow: opening a queue refreshes the course from Moodle when it is older than 5 minutes, with the
 * viewer's own stored token. Never blocks the page: failures come back as a notice.
 */
export async function syncIfStale(user: User, courseId: number): Promise<SyncNotice> {
  if (!user.encMoodleToken || !process.env.MOODLE_URL) return null;
  let token: string;
  try {
    token = decrypt(user.encMoodleToken);
  } catch {
    return { kind: "relogin" };
  }
  try {
    await Promise.race([
      syncCourseIfStale({ db: getDb(), moodle: moodleClientFromEnv() }, courseId, token),
      new Promise((_, reject) => setTimeout(() => reject(new Error("Moodle did not answer within 20 s")), 20_000)),
    ]);
    return null;
  } catch (error) {
    if (error instanceof MoodleAuthError) return { kind: "relogin" };
    return { kind: "error", message: error instanceof Error ? error.message : "Moodle sync failed" };
  }
}
