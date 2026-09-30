"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { InviteFormState } from "@/components/admin/InviteFlow";
import { cancelProposal, proposeAdminRemoval, stepDown, voteOnProposal } from "@/lib/auth/governance";
import { createInvite, revokeInvite } from "@/lib/auth/invites";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { DomainError } from "@/lib/auth/types";
import { setManualLogin } from "@/lib/auth/uniid/settings";
import { changeRole, setActive, setUserGraderCode } from "@/lib/auth/users";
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
      expiresInDays: Number(formData.get("expiresInDays") || 7),
    });
    revalidatePath("/admin/users");
    return { link, role };
  } catch (error) {
    if (error instanceof DomainError) return { error: error.message };
    throw error;
  }
}

/** Run an admin mutation; business-rule refusals come back to the page as ?error=<code>. */
async function adminMutation(run: (actor: ReturnType<typeof actorOf>) => void): Promise<void> {
  const admin = await requireAdmin();
  try {
    run(actorOf(admin));
  } catch (error) {
    if (error instanceof DomainError) redirect(`/admin/users?error=${encodeURIComponent(error.code)}`);
    throw error;
  }
  revalidatePath("/admin/users");
}

export async function revokeInviteAction(formData: FormData): Promise<void> {
  await adminMutation((actor) => revokeInvite(getDb(), actor, parseId(formData.get("inviteId"))));
}

export async function changeRoleAction(formData: FormData): Promise<void> {
  const role = parseRole(formData.get("role"));
  await adminMutation((actor) => {
    if (!role) throw new DomainError("invalid_role", "Unknown role");
    changeRole(getDb(), actor, parseId(formData.get("userId")), role);
  });
}

export async function setActiveAction(formData: FormData): Promise<void> {
  await adminMutation((actor) => setActive(getDb(), actor, parseId(formData.get("userId")), formData.get("active") === "1"));
}

export async function setGraderCodeAction(formData: FormData): Promise<void> {
  await adminMutation((actor) => setUserGraderCode(getDb(), actor, parseId(formData.get("userId")), String(formData.get("graderCode") ?? "")));
}

export async function proposeRemovalAction(formData: FormData): Promise<void> {
  const action = formData.get("action") === "demote" ? "demote" : "remove";
  await adminMutation((actor) => {
    proposeAdminRemoval(getDb(), actor, parseId(formData.get("userId")), action);
  });
}

export async function voteAction(formData: FormData): Promise<void> {
  const vote = formData.get("vote") === "yes" ? "yes" : "no";
  await adminMutation((actor) => {
    voteOnProposal(getDb(), actor, parseId(formData.get("proposalId")), vote);
  });
}

export async function cancelProposalAction(formData: FormData): Promise<void> {
  await adminMutation((actor) => cancelProposal(getDb(), actor, parseId(formData.get("proposalId"))));
}

/** Step down: the admin keeps a grader account, or deactivates it. Afterwards they are no longer an admin. */
export async function stepDownAction(formData: FormData): Promise<void> {
  const mode = formData.get("mode") === "deactivate" ? "deactivate" : "grader";
  await adminMutation((actor) => stepDown(getDb(), actor, mode));
  redirect(mode === "grader" ? "/queue" : "/login");
}

export async function setManualLoginAction(formData: FormData): Promise<void> {
  await adminMutation((actor) => setManualLogin(getDb(), actor, formData.get("enabled") === "1"));
}
