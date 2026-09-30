"use server";

import { revalidatePath } from "next/cache";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
import { getDb } from "@/lib/db/db";
import { moodleClientFromEnv } from "@/lib/moodle/client";
import { addOrUpdateCourseFromMoodle, archiveCourse, listMyMoodleCourses, type MoodleCourseOption, unarchiveCourse } from "@/lib/moodle/courses";
import { syncCourse } from "@/lib/moodle/sync";
import { refreshLatePenalties } from "@/lib/grades/adjustments";
import { moodleErrorMessage, ownMoodleToken } from "../../_lib/sync";

export type CourseActionState = { ok?: string; error?: string; options?: MoodleCourseOption[] };

function id(value: FormDataEntryValue | null): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) throw new DomainError("invalid_id", "Invalid id");
  return n;
}

async function withToken<T>(run: (token: string, actor: ReturnType<typeof actorOf>) => Promise<T>): Promise<T> {
  const admin = await requireAdmin();
  const token = ownMoodleToken(admin);
  if (!token) throw new DomainError("no_moodle_token", "Sign in with Uni-ID first: Moodle calls use your own Moodle token.");
  return run(token, actorOf(admin));
}

function fail(error: unknown): CourseActionState {
  if (error instanceof DomainError || error instanceof AccessDeniedError) return { error: error.message };
  return { error: moodleErrorMessage(error) };
}

/** List the admin's Moodle courses (to add one). */
export async function listMoodleCoursesAction(): Promise<CourseActionState> {
  try {
    return await withToken(async (token, actor) => ({ options: await listMyMoodleCourses({ db: getDb(), moodle: moodleClientFromEnv() }, actor, token) }));
  } catch (error) {
    return fail(error);
  }
}

export async function addCourseAction(_prev: CourseActionState, formData: FormData): Promise<CourseActionState> {
  try {
    const moodleCourseId = id(formData.get("moodleCourseId"));
    const r = await withToken((token, actor) => addOrUpdateCourseFromMoodle({ db: getDb(), moodle: moodleClientFromEnv() }, actor, moodleCourseId, token));
    revalidatePath("/admin/tasks");
    return { ok: `${r.created ? "Added" : "Updated"} ${r.course.name}: ${r.sync.tasks.created + r.sync.tasks.updated} tasks, ${r.sync.students.created} new students.` };
  } catch (error) {
    return fail(error);
  }
}

export async function syncCourseAction(_prev: CourseActionState, formData: FormData): Promise<CourseActionState> {
  try {
    const courseId = id(formData.get("courseId"));
    const r = await withToken((token) => syncCourse({ db: getDb(), moodle: moodleClientFromEnv() }, courseId, token));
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
