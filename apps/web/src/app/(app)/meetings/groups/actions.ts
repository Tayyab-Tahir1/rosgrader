"use server";

import { revalidatePath } from "next/cache";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
import { getDb } from "@/lib/db/db";
import { setGroupGrader } from "@/lib/meetings/groups";
import { currentCourse } from "../../_lib/context";

export type GroupFormState = { ok?: string; error?: string };

/** Set a Moodle group's TA: a user id, "none" for nobody, or "auto" to match it again automatically. */
export async function setGroupGraderAction(_prev: GroupFormState, formData: FormData): Promise<GroupFormState> {
  const admin = await requireAdmin();
  try {
    const course = await currentCourse();
    if (!course) throw new DomainError("course_not_found", "Add a course first");
    const groupId = Number(formData.get("groupId"));
    const value = String(formData.get("graderId") ?? "");
    if (!Number.isSafeInteger(groupId) || groupId <= 0) throw new DomainError("group_not_found", "Group not found");
    const graderId = value === "auto" ? "auto" : value === "none" ? null : /^\d{1,9}$/.test(value) ? Number(value) : NaN;
    if (Number.isNaN(graderId)) throw new DomainError("invalid_grader", "Choose a TA");
    setGroupGrader(getDb(), actorOf(admin), course.id, groupId, graderId);
    revalidatePath("/meetings/groups");
    return { ok: "Saved." };
  } catch (error) {
    if (error instanceof DomainError || error instanceof AccessDeniedError) return { error: error.message };
    throw error;
  }
}
