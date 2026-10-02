"use server";

import { revalidatePath } from "next/cache";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { AccessDeniedError, DomainError } from "@/lib/auth/types";
import { getDb } from "@/lib/db/db";
import { setManualCode } from "@/lib/moodle/student-code";

export interface CodeFormState {
  error?: string;
  saved?: string;
}

/** Admin → Students inline edit: set a student's code by hand (six digits, audited). */
export async function setStudentCodeAction(_prev: CodeFormState, formData: FormData): Promise<CodeFormState> {
  const admin = await requireAdmin();
  const studentId = Number(formData.get("studentId"));
  if (!Number.isInteger(studentId) || studentId <= 0) return { error: "Invalid student" };
  const code = String(formData.get("code") ?? "");
  try {
    setManualCode(getDb(), actorOf(admin), studentId, code);
  } catch (error) {
    if (error instanceof DomainError || error instanceof AccessDeniedError) return { error: error.message };
    throw error;
  }
  revalidatePath("/admin/students");
  return { saved: code.trim() };
}
