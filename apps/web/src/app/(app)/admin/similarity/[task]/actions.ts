"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { DomainError } from "@/lib/auth/types";
import { getDb } from "@/lib/db/db";
import { updateTaskSettings } from "@/lib/grades/settings";

export async function saveThresholdsAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  const taskId = Number(formData.get("taskId"));
  try {
    updateTaskSettings(getDb(), actorOf(admin), taskId, {
      similarity: { flag: Number(formData.get("flag")), strong: Number(formData.get("strong")) },
    });
  } catch (error) {
    if (error instanceof DomainError) redirect(`/admin/similarity/${taskId}?error=${encodeURIComponent(error.message)}`);
    throw error;
  }
  revalidatePath(`/admin/similarity/${taskId}`);
  redirect(`/admin/similarity/${taskId}`);
}
