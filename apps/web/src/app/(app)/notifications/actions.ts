"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { markAllRead } from "@/lib/notify/inbox";

/** "Mark all read": the signed-in user's own notifications only. */
export async function markAllReadAction(): Promise<void> {
  const user = await requireUser();
  markAllRead(getDb(), user.id);
  revalidatePath("/", "layout");
}
