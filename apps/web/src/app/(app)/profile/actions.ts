"use server";

import { revalidatePath } from "next/cache";
import { actorOf, requireUser } from "@/lib/auth/server";
import { DomainError } from "@/lib/auth/types";
import { setGraderCode } from "@/lib/auth/users";
import { getDb } from "@/lib/db/db";

export interface ProfileState {
  error?: string;
  saved?: boolean;
}

export async function saveGraderCode(_prev: ProfileState, formData: FormData): Promise<ProfileState> {
  const user = await requireUser();
  try {
    setGraderCode(getDb(), actorOf(user), String(formData.get("graderCode") ?? ""));
  } catch (error) {
    if (error instanceof DomainError) return { error: error.message };
    throw error;
  }
  revalidatePath("/profile");
  return { saved: true };
}
