"use server";

import { revalidatePath } from "next/cache";
import type { ReassignState } from "@/components/allocation/types";
import { assertAssignable } from "@/lib/admin/submissions";
import { reassignStudent } from "@/lib/allocation/board";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
import { getDb } from "@/lib/db/db";

function id(value: FormDataEntryValue | null): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) throw new DomainError("invalid_id", "Invalid id");
  return n;
}

/** "Assign to…" from the Submissions tab: the allocation board's reassign, with the same rotation confirmation. */
export async function assignAction(_prev: ReassignState, formData: FormData): Promise<ReassignState> {
  const admin = await requireAdmin();
  try {
    const taskId = id(formData.get("taskId"));
    assertAssignable(getDb(), taskId);
    reassignStudent(getDb(), actorOf(admin), taskId, id(formData.get("studentId")), id(formData.get("graderId")), {
      confirmRotation: formData.get("confirmRotation") === "1",
    });
    revalidatePath(`/admin/tasks/${taskId}/submissions`);
    revalidatePath(`/admin/tasks/${taskId}/allocation`);
    return { ok: true };
  } catch (error) {
    if (error instanceof DomainError && error.code === "rotation_confirm_required") return { error: error.message, needsConfirm: true };
    if (error instanceof DomainError || error instanceof AccessDeniedError) return { error: error.message };
    throw error;
  }
}
