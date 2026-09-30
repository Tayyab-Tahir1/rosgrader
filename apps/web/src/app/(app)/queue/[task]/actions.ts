"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { DropActionState } from "@/components/queue/DropDialog";
import { confirmRotation, dropStudent } from "@/lib/allocation/drops";
import { actorOf, requireUser } from "@/lib/auth/server";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
import { getDb } from "@/lib/db/db";

function id(value: FormDataEntryValue | null): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) throw new DomainError("invalid_id", "Invalid id");
  return n;
}

/** Drop one of the viewer's own students (optional reason) → admin's Unassigned pool. */
export async function dropStudentAction(_prev: DropActionState, formData: FormData): Promise<DropActionState> {
  const user = await requireUser();
  try {
    const taskId = id(formData.get("taskId"));
    dropStudent(getDb(), actorOf(user), taskId, id(formData.get("studentId")), String(formData.get("reason") ?? ""));
    revalidatePath(`/queue/${taskId}`);
    return { ok: true };
  } catch (error) {
    if (error instanceof DomainError || error instanceof AccessDeniedError) return { error: error.message };
    throw error;
  }
}

/** "Open anyway" for a student graded before: record the confirmation, then open the review workspace. */
export async function confirmRotationAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const taskId = id(formData.get("taskId"));
  const studentId = id(formData.get("studentId"));
  try {
    confirmRotation(getDb(), actorOf(user), taskId, studentId);
  } catch (error) {
    // reassigned meanwhile (or deactivated): back to the queue, which shows the current list
    if (error instanceof AccessDeniedError || error instanceof DomainError) redirect(`/queue/${taskId}`);
    throw error;
  }
  redirect(`/review/${taskId}/${studentId}`);
}
