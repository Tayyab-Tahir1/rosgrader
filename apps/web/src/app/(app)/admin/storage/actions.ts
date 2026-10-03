"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
import { dataDir, getDb } from "@/lib/db/db";
import { keepCourseData, purgeCourseFiles } from "@/lib/retention/courses";
import { runRetentionNow } from "@/lib/retention/run";
import { saveRetentionSettings } from "@/lib/retention/settings";

const back = (query: string) => redirect(`/admin/storage?${query}`);
/** Only known codes travel in the URL; the page maps them to fixed text (no message from a link is ever shown). */
const failed = (error: DomainError, anchor: string) => back(`error=${encodeURIComponent(error.code)}#${anchor}`);

/** "Run cleanup now": the same pass as the 04:00 run, recorded as manual. */
export async function runCleanupAction(): Promise<void> {
  const admin = await requireAdmin();
  const run = await runRetentionNow({ db: getDb(), dataDir: dataDir() }, actorOf(admin));
  revalidatePath("/admin/storage");
  back(`ran=${run.id}#cleanup`);
}

export async function saveRetentionAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  try {
    saveRetentionSettings(getDb(), actorOf(admin), {
      enabled: formData.get("enabled") === "on",
      purgeAfterPublishDays: formData.get("purgeAfterPublishDays"),
      archivedCourseDays: formData.get("archivedCourseDays"),
      outboxDays: formData.get("outboxDays"),
      reminderAfterEndDays: formData.get("reminderAfterEndDays"),
    });
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
    failed(error, "settings");
  }
  revalidatePath("/admin/storage");
  back("saved=1#settings");
}

function courseIdOf(formData: FormData): number {
  const id = Number(formData.get("courseId"));
  if (!Number.isSafeInteger(id) || id <= 0) throw new DomainError("course_not_found", "Course not found");
  return id;
}

export async function keepCourseAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  try {
    keepCourseData(getDb(), actorOf(admin), courseIdOf(formData));
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
    failed(error, "review");
  }
  revalidatePath("/", "layout");
  back("kept=1#review");
}

export async function purgeCourseAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  let freed = 0;
  try {
    freed = (await purgeCourseFiles(getDb(), actorOf(admin), courseIdOf(formData), String(formData.get("confirm") ?? ""), dataDir())).bytes;
  } catch (error) {
    if (error instanceof AccessDeniedError) throw error;
    if (!(error instanceof DomainError)) throw error;
    failed(error, "review");
  }
  revalidatePath("/admin/storage");
  back(`purged=${freed}#review`);
}
