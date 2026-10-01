"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { GoLiveState } from "@/components/safety/GoLiveDialog";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
import { getDb } from "@/lib/db/db";
import { goLive, goSafe } from "@/lib/safety/mode";

export async function goLiveAction(_prev: GoLiveState, formData: FormData): Promise<GoLiveState> {
  const admin = await requireAdmin();
  try {
    goLive(getDb(), actorOf(admin), { confirm: String(formData.get("confirm") ?? ""), discardTestGrades: formData.get("discard") === "on" });
  } catch (error) {
    if (error instanceof DomainError || error instanceof AccessDeniedError) return { error: error.message };
    throw error;
  }
  revalidatePath("/", "layout");
  redirect("/admin/settings?switched=live");
}

export async function goSafeAction(): Promise<void> {
  const admin = await requireAdmin();
  try {
    goSafe(getDb(), actorOf(admin));
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
  }
  revalidatePath("/", "layout");
  redirect("/admin/settings?switched=safe");
}
