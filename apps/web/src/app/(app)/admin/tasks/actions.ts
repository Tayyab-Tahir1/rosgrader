"use server";

import { revalidatePath } from "next/cache";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
import { getDb } from "@/lib/db/db";
import { moodleClientFromEnv } from "@/lib/moodle/client";
import { addOrUpdateCourseFromMoodle, archiveCourse, listMyMoodleCourses, type MoodleCourseOption, unarchiveCourse } from "@/lib/moodle/courses";
import { syncCourse } from "@/lib/moodle/sync";
import { refreshLatePenalties } from "@/lib/grades/adjustments";
import { type MoodleAccess, markAccessOk, ownAccess } from "@/lib/moodle/access/connections";
import { serviceAccess } from "@/lib/moodle/access/service";
import { MoodleAuthError } from "@/lib/moodle/errors";
import { expireAccess, moodleErrorMessage } from "../../_lib/sync";

export type CourseActionState = { ok?: string; error?: string; options?: MoodleCourseOption[] };

function id(value: FormDataEntryValue | null): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) throw new DomainError("invalid_id", "Invalid id");
  return n;
}

/** Listing and adding courses: the admin's own Moodle access (Moodle shows them their own courses). */
async function withOwnAccess<T>(run: (token: string, actor: ReturnType<typeof actorOf>) => Promise<T>): Promise<T> {
  const admin = await requireAdmin();
  const access = ownAccess(getDb(), admin.id);
  if (!access) throw new DomainError("no_moodle_access", "Connect your Moodle access first (Admin → Moodle connection).");
  return withExpiry(access, () => run(access.token, actorOf(admin)));
}

/** A Moodle "invalid token" answer expires the access that was used, so it is not tried again. */
async function withExpiry<T>(access: MoodleAccess, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof MoodleAuthError) expireAccess(access);
    throw error;
  }
}

function fail(error: unknown): CourseActionState {
  if (error instanceof DomainError || error instanceof AccessDeniedError) return { error: error.message };
  return { error: moodleErrorMessage(error) };
}

/** List the admin's Moodle courses (to add one). */
export async function listMoodleCoursesAction(): Promise<CourseActionState> {
  try {
    return await withOwnAccess(async (token, actor) => ({ options: await listMyMoodleCourses({ db: getDb(), moodle: moodleClientFromEnv() }, actor, token) }));
  } catch (error) {
    return fail(error);
  }
}

export async function addCourseAction(_prev: CourseActionState, formData: FormData): Promise<CourseActionState> {
  try {
    const moodleCourseId = id(formData.get("moodleCourseId"));
    const r = await withOwnAccess((token, actor) => addOrUpdateCourseFromMoodle({ db: getDb(), moodle: moodleClientFromEnv() }, actor, moodleCourseId, token));
    revalidatePath("/admin/tasks");
    return { ok: `${r.created ? "Added" : "Updated"} ${r.course.name}: ${r.sync.tasks.created + r.sync.tasks.updated} tasks, ${r.sync.students.created} new students.` };
  } catch (error) {
    return fail(error);
  }
}

export async function syncCourseAction(_prev: CourseActionState, formData: FormData): Promise<CourseActionState> {
  try {
    await requireAdmin();
    const courseId = id(formData.get("courseId"));
    const access = serviceAccess(getDb(), courseId);
    if (!access) throw new DomainError("no_moodle_access", "No admin has connected Moodle access yet. Connect yours in Admin → Moodle connection.");
    const r = await withExpiry(access, () => syncCourse({ db: getDb(), moodle: moodleClientFromEnv() }, courseId, access.token));
    markAccessOk(getDb(), access.userId);
    refreshLatePenalties(getDb(), courseId);
    revalidatePath("/admin/tasks");
    return { ok: `Synced: ${r.submissions.created} new and ${r.submissions.updated} changed submissions.${r.warnings.length ? ` ${r.warnings.join(" ")}` : ""}` };
  } catch (error) {
    return fail(error);
  }
}

export async function setArchivedAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  const courseId = id(formData.get("courseId"));
  if (formData.get("archived") === "1") archiveCourse(getDb(), actorOf(admin), courseId);
  else unarchiveCourse(getDb(), actorOf(admin), courseId);
  revalidatePath("/admin/tasks");
}
