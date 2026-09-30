import { eq } from "drizzle-orm";
import type { Db } from "@/lib/db/db";
import { type MoodleCapabilities, users } from "@/lib/db/schema";

/** Moodle web-service functions ROSGrader needs from a user's mobile-app token (PLAN §2 "Moodle"). */
export const NEEDED_FUNCTIONS = [
  "core_webservice_get_site_info",
  "core_user_get_users_by_field",
  "core_enrol_get_users_courses",
  "core_enrol_get_enrolled_users",
  "mod_assign_get_assignments",
  "mod_assign_get_submissions",
  "mod_assign_get_grades",
  "mod_assign_get_user_flags",
  "mod_assign_save_grade",
] as const;

export function capabilityReport(functions: readonly string[], now: Date = new Date()): MoodleCapabilities {
  const offered = new Set(functions);
  return {
    checkedAt: now.toISOString(),
    available: NEEDED_FUNCTIONS.filter((fn) => offered.has(fn)),
    missing: NEEDED_FUNCTIONS.filter((fn) => !offered.has(fn)),
  };
}

export function storeCapabilities(db: Pick<Db, "update">, userId: number, report: MoodleCapabilities): void {
  db.update(users).set({ moodleCapabilities: report }).where(eq(users.id, userId)).run();
}
