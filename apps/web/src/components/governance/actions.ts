"use server";

import { revalidatePath } from "next/cache";
import { actorOf, requireUser } from "@/lib/auth/server";
import { dismissAdminAdditions } from "@/lib/auth/governance";
import { DomainError } from "@/lib/auth/types";
import { getDb } from "@/lib/db/db";

/** "Dismiss" on the admin-additions banner: hides what this admin has seen; anything newer still shows. */
export async function dismissAdminAdditionsAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  try {
    dismissAdminAdditions(getDb(), actorOf(user), Number(formData.get("upTo")));
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
  }
  revalidatePath("/", "layout");
}
