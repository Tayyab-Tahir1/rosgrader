"use server";

import { revalidatePath } from "next/cache";
import type { InviteFormState } from "@/components/admin/InviteFlow";
import { createInvite, revokeInvite } from "@/lib/auth/invites";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { DomainError } from "@/lib/auth/types";
import { changeRole, setActive } from "@/lib/auth/users";
import { getDb } from "@/lib/db/db";
import { ROLES, type Role } from "@/lib/db/schema";

function parseRole(value: FormDataEntryValue | null): Role | null {
  return ROLES.find((r) => r === value) ?? null;
}

function parseId(value: FormDataEntryValue | null): number {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new DomainError("invalid_id", "Invalid id");
  return id;
}

export async function createInviteAction(_prev: InviteFormState, formData: FormData): Promise<InviteFormState> {
  const admin = await requireAdmin();
  const role = parseRole(formData.get("role"));
  if (!role) return { error: "Choose a role first." };
  try {
    const { link } = createInvite(getDb(), actorOf(admin), {
      role,
      boundEmail: String(formData.get("boundEmail") ?? "") || null,
      expiresInDays: Number(formData.get("expiresInDays") ?? 7),
    });
    revalidatePath("/admin/users");
    return { link, role };
  } catch (error) {
    if (error instanceof DomainError) return { error: error.message };
    throw error;
  }
}

export async function revokeInviteAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  revokeInvite(getDb(), actorOf(admin), parseId(formData.get("inviteId")));
  revalidatePath("/admin/users");
}

export async function changeRoleAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  const role = parseRole(formData.get("role"));
  if (!role) throw new DomainError("invalid_role", "Unknown role");
  changeRole(getDb(), actorOf(admin), parseId(formData.get("userId")), role);
  revalidatePath("/admin/users");
}

export async function setActiveAction(formData: FormData): Promise<void> {
  const admin = await requireAdmin();
  setActive(getDb(), actorOf(admin), parseId(formData.get("userId")), formData.get("active") === "1");
  revalidatePath("/admin/users");
}
