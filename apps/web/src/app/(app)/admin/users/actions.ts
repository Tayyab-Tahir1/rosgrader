"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { InviteFormState } from "@/components/admin/InviteFlow";
import { cancelProposal, proposeAdminRemoval, stepDown, voteOnProposal } from "@/lib/auth/governance";
import { clearFinishedInvites, createEmailedInvite, createInvite, deleteInvite, resendInvite, resendPendingInvites, revokeInvite } from "@/lib/auth/invites";
import { sendPasswordLink, sendSetupLinksToAll } from "@/lib/auth/password/links";
import { adminResetTwoStep } from "@/lib/auth/totp/store";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { DomainError } from "@/lib/auth/types";
import { setManualLogin } from "@/lib/auth/uniid/settings";
import { changeRole, setActive, setUserGraderCode, setUserUpn } from "@/lib/auth/users";
import { getDb } from "@/lib/db/db";
import { ROLES, type Role } from "@/lib/db/schema";
import { notifyGovernance } from "@/lib/mail/notify";
import { kickMailWorker } from "@/lib/mail/worker";
import { courseLabel, currentCourse } from "../../_lib/context";

function parseRole(value: FormDataEntryValue | null): Role | null {
  return ROLES.find((r) => r === value) ?? null;
}

function parseId(value: FormDataEntryValue | null): number {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new DomainError("invalid_id", "Invalid id");
  return id;
}

async function courseNameForMail(): Promise<string | null> {
  const course = await currentCourse();
  return course ? courseLabel(course) : null;
}

export async function createInviteAction(_prev: InviteFormState, formData: FormData): Promise<InviteFormState> {
  const admin = await requireAdmin();
  const role = parseRole(formData.get("role"));
  if (!role) return { error: "Choose a role first." };
  const boundEmail = String(formData.get("boundEmail") ?? "").trim();
  const expiresInDays = Number(formData.get("expiresInDays") || 7);
  const pendingRaw = String(formData.get("pendingGraderId") ?? "");
  try {
    const pendingGraderId = pendingRaw === "" ? null : parseId(pendingRaw);
    if (formData.get("mode") === "link") {
      const { link } = createInvite(getDb(), actorOf(admin), { role, boundEmail, expiresInDays, pendingGraderId });
      revalidatePath("/admin/users");
      return { link, role };
    }
    const { link, invite } = createEmailedInvite(getDb(), actorOf(admin), { role, email: boundEmail, expiresInDays, courseName: await courseNameForMail(), pendingGraderId });
    kickMailWorker();
    revalidatePath("/admin/users");
    return { link, role, emailedTo: invite.boundEmail ?? boundEmail };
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

/** New token, old link revoked, new mail queued. The new link is not shown again (copy-link is for new invites). */
export async function resendInviteAction(formData: FormData): Promise<void> {
  const courseName = await courseNameForMail();
  await adminMutation((actor) => {
    resendInvite(getDb(), actor, parseId(formData.get("inviteId")), courseName);
  });
  kickMailWorker();
  redirect("/admin/users?resent=1");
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

/** The TalTech username (UPN) a not-yet-linked user's next Sign in with Microsoft links by. */
export async function setUpnAction(formData: FormData): Promise<void> {
  await adminMutation((actor) => setUserUpn(getDb(), actor, parseId(formData.get("userId")), String(formData.get("upn") ?? ""), String(formData.get("upnConfirm") ?? "")));
  kickMailWorker();
}

export async function proposeRemovalAction(formData: FormData): Promise<void> {
  const action = formData.get("action") === "demote" ? "demote" : "remove";
  await adminMutation((actor) => {
    proposeAdminRemoval(getDb(), actor, parseId(formData.get("userId")), action);
    notifyGovernance(getDb());
  });
  kickMailWorker();
}

export async function voteAction(formData: FormData): Promise<void> {
  const vote = formData.get("vote") === "yes" ? "yes" : "no";
  await adminMutation((actor) => {
    voteOnProposal(getDb(), actor, parseId(formData.get("proposalId")), vote);
    notifyGovernance(getDb());
  });
  kickMailWorker();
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

// ---- S33: passwords, two-step and invite clean-up ----

/** Email the user a set-up (no password yet) or reset link. The link itself is never shown here. */
export async function sendPasswordLinkAction(formData: FormData): Promise<void> {
  await adminMutation((actor) => sendPasswordLink(getDb(), actor, parseId(formData.get("userId"))));
  kickMailWorker();
  redirect("/admin/users?linked=1");
}

export async function resetTwoStepAction(formData: FormData): Promise<void> {
  await adminMutation((actor) => adminResetTwoStep(getDb(), actor, parseId(formData.get("userId"))));
  kickMailWorker();
  redirect("/admin/users?twostep=reset");
}

/** "Move to passwords": a set-up link to every active user without a password. */
export async function sendSetupLinksAction(): Promise<void> {
  let sent = 0;
  await adminMutation((actor) => {
    sent = sendSetupLinksToAll(getDb(), actor).sent;
  });
  kickMailWorker();
  redirect(`/admin/users?setup=${sent}`);
}

/** "Move to passwords": every pending invite with an email gets a new link and the new instructions. */
export async function resendPendingInvitesAction(): Promise<void> {
  const courseName = await courseNameForMail();
  let sent = 0;
  await adminMutation((actor) => {
    sent = resendPendingInvites(getDb(), actor, courseName).sent;
  });
  kickMailWorker();
  redirect(`/admin/users?resentall=${sent}`);
}

export async function deleteInviteAction(formData: FormData): Promise<void> {
  await adminMutation((actor) => deleteInvite(getDb(), actor, parseId(formData.get("inviteId"))));
}

export async function clearInvitesAction(): Promise<void> {
  await adminMutation((actor) => {
    clearFinishedInvites(getDb(), actor);
  });
}

export async function setManualLoginAction(formData: FormData): Promise<void> {
  await adminMutation((actor) => setManualLogin(getDb(), actor, formData.get("enabled") === "1"));
}
