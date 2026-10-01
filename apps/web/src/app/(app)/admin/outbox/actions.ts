"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { DomainError } from "@/lib/auth/types";
import { getDb } from "@/lib/db/db";
import { retryMail } from "@/lib/mail/outbox";
import { kickMailWorker } from "@/lib/mail/worker";

export async function retryMailAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  const id = Number(formData.get("id"));
  try {
    if (!Number.isInteger(id) || id <= 0) throw new DomainError("not_found", "Unknown mail");
    retryMail(getDb(), actorOf(admin), id);
  } catch (error) {
    if (error instanceof DomainError) redirect(`/admin/outbox?error=${encodeURIComponent(error.code)}`);
    throw error;
  }
  kickMailWorker();
  revalidatePath("/admin/outbox");
}
