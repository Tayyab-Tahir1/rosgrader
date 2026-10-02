"use server";

import { revalidatePath } from "next/cache";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
import { getDb } from "@/lib/db/db";
import { markAccessOk } from "@/lib/moodle/access/connections";
import { serviceAccess } from "@/lib/moodle/access/service";
import { moodleClientFromEnv } from "@/lib/moodle/client";
import { MoodleAuthError } from "@/lib/moodle/errors";
import { importMoodleGradeHistory } from "@/lib/moodle/grade-history";
import { expireAccess, moodleErrorMessage } from "../../_lib/sync";
import { currentCourse } from "../../_lib/context";

export type HistoryImportState = { ok?: string; error?: string };

/** "Import Moodle grades as history": read-only `mod_assign_get_grades` through the course's service access. */
export async function importMoodleHistoryAction(_prev: HistoryImportState, formData: FormData): Promise<HistoryImportState> {
  const admin = await requireAdmin();
  const course = await currentCourse();
  if (!course) return { error: "Add a course first" };
  if (Number(formData.get("courseId")) !== course.id) return { error: "The current course changed in another tab — reload this page first" };
  const db = getDb();
  const access = serviceAccess(db, course.id);
  if (!access) return { error: "No admin has connected Moodle access yet. Connect yours in Admin → Moodle connection." };
  try {
    const r = await importMoodleGradeHistory({ db, moodle: moodleClientFromEnv() }, actorOf(admin), course.id, access.token);
    markAccessOk(db, access.userId);
    revalidatePath("/admin/overview");
    return { ok: `Moodle history: ${r.created} new, ${r.updated} changed, ${r.unchanged} unchanged, ${r.removed} removed, ${r.skipped} skipped (no grade, not in this course, or the app's own published grade).` };
  } catch (error) {
    if (error instanceof MoodleAuthError) expireAccess(access);
    if (error instanceof DomainError || error instanceof AccessDeniedError) return { error: error.message };
    return { error: moodleErrorMessage(error) };
  }
}
