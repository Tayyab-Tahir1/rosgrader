"use server";

import type { InviteFormState } from "@/components/admin/InviteFlow";
import { SAMPLE_INVITE_LINK } from "@/mock/users";

/** Mockup only: pretends to create an invite; touches no database. */
export async function demoCreateInvite(_prev: InviteFormState, formData: FormData): Promise<InviteFormState> {
  const role = formData.get("role") === "admin" ? "admin" : "grader";
  return { link: SAMPLE_INVITE_LINK, role };
}
