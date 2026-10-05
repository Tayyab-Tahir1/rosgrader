import { Ban, KeyRound, MailPlus, ShieldCheck, ShieldOff, Trash2, UserRound, UserRoundCheck, UserRoundX, Vote } from "lucide-react";
import type { Metadata } from "next";
import { InviteFlow } from "@/components/admin/InviteFlow";
import { MovePasswordsCard } from "@/components/admin/MovePasswordsCard";
import { ProposalList } from "@/components/governance/ProposalList";
import { InvitesTable, Section, UsersTable, type UserRow } from "@/components/admin/UserTables";
import { PageHeader } from "@/components/shell/AppShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { seniorAdminId } from "@/lib/auth/admin-rules";
import { listProposals } from "@/lib/auth/governance";
import { availablePendingGraders, claimedExcelNames, listInvites, pendingInviteSummary } from "@/lib/auth/invites";
import { signInStatus, usersWithoutPassword } from "@/lib/auth/password/accounts";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { microsoftEnabled } from "@/lib/auth/microsoft/config";
import { taltechSignInEnabled } from "@/lib/auth/taltech";
import { manualLoginEnabled } from "@/lib/auth/uniid/settings";
import { listUsers, type UserView } from "@/lib/auth/users";
import { getDb } from "@/lib/db/db";
import { currentCourse } from "../../_lib/context";
import { formatDateTime } from "@/lib/format";
import {
  cancelProposalAction,
  changeRoleAction,
  clearInvitesAction,
  createInviteAction,
  deleteInviteAction,
  proposeRemovalAction,
  resendInviteAction,
  resendPendingInvitesAction,
  resetTwoStepAction,
  revokeInviteAction,
  sendPasswordLinkAction,
  sendSetupLinksAction,
  setActiveAction,
  setGraderCodeAction,
  setUpnAction,
  setManualLoginAction,
  stepDownAction,
  voteAction,
} from "./actions";

export const metadata: Metadata = { title: "Users & invites" };

interface GovernanceContext {
  selfId: number;
  activeAdmins: number;
  seniorId: number | null;
  openTargets: Set<number>;
  /** Each user's stored username and whether a Microsoft account is linked yet (S14). */
  microsoft: Map<number, { username: string; bound: boolean }>;
  /** Sign in with Microsoft is configured and the TalTech sign-in flag is on; until then there is no UPN to set. */
  microsoftOn: boolean;
}

/**
 * S33: email a set-up/reset link (never shown here), and reset someone else's two-step after a lost phone. Any admin
 * resets a grader's; another admin's only the senior admin (the lib decides and says so).
 */
function SignInActions({ row, g }: { row: UserRow; g: GovernanceContext }) {
  if (!row.active) return null;
  const self = row.key === g.selfId;
  return (
    <>
      {!self && (
        <form action={sendPasswordLinkAction}>
          <input type="hidden" name="userId" value={row.key} />
          <Button size="xs" variant="ghost" title={`Email ${row.email} a link to ${row.signIn?.password ? "choose a new" : "create a"} password`}>
            <KeyRound aria-hidden /> Send password link
          </Button>
        </form>
      )}
      {/* another admin's two-step: only the senior admin may reset it (the lib refuses the rest) */}
      {!self && row.signIn?.twoStep && (row.role !== "admin" || g.seniorId === g.selfId) && (
        <form action={resetTwoStepAction}>
          <input type="hidden" name="userId" value={row.key} />
          <Button size="xs" variant="ghost">
            <ShieldOff aria-hidden /> Reset two-step
          </Button>
        </form>
      )}
    </>
  );
}

/**
 * Until the first Sign in with Microsoft: the TalTech username (UPN) that sign-in will link by. For graders and for
 * yourself only: another admin sets their own (otherwise one admin could sign in as another).
 */
function UpnForm({ row, g }: { row: UserRow; g: GovernanceContext }) {
  if (!g.microsoftOn) return null;
  const ms = g.microsoft.get(Number(row.key));
  if (!ms) return null;
  if (row.role === "admin" && row.key !== g.selfId && !ms.bound) return null;
  if (ms.bound) {
    return (
      <span className="self-center px-1 text-xs text-ink-3" data-testid="ms-linked">
        Microsoft linked
      </span>
    );
  }
  return (
    <form action={setUpnAction} className="inline-flex gap-1" data-testid="upn-form">
      <input type="hidden" name="userId" value={row.key} />
      <Input
        name="upn"
        type="email"
        defaultValue={ms.username.includes("@") ? ms.username : ""}
        placeholder="name@taltech.ee"
        aria-label={`TalTech username (UPN) for ${row.name}`}
        required
        maxLength={254}
        className="h-6 w-44 px-1.5 font-mono text-xs"
      />
      <Input
        name="upnConfirm"
        type="email"
        placeholder="again, to confirm"
        aria-label={`Confirm TalTech username (UPN) for ${row.name}`}
        required
        maxLength={254}
        autoComplete="off"
        className="h-6 w-44 px-1.5 font-mono text-xs"
      />
      <Button size="xs" variant="ghost">
        Set UPN
      </Button>
    </form>
  );
}

/** Can `self` take admin rights away from `row` directly (senior of exactly two), or only by proposal? */
function adminRemovalMode(row: UserRow, g: GovernanceContext): "direct" | "proposal" | "none" {
  if (row.role !== "admin" || !row.active || row.key === g.selfId) return "direct";
  if (g.activeAdmins === 2) return g.seniorId === g.selfId ? "direct" : "none";
  return g.activeAdmins > 2 ? "proposal" : "none";
}

function UserActions({ row, g }: { row: UserRow; g: GovernanceContext }) {
  const lastAdmin = g.activeAdmins <= 1;
  const protectedAdmin = lastAdmin && row.role === "admin" && row.active;
  const nextRole = row.role === "admin" ? "grader" : "admin";
  const mode = adminRemovalMode(row, g);
  const self = row.key === g.selfId;
  const juniorNote = "With two admins, only the senior admin can remove or demote the other";
  return (
    <div className="inline-flex flex-wrap justify-end gap-1">
      <UpnForm row={row} g={g} />
      <SignInActions row={row} g={g} />
      <form action={setGraderCodeAction} className="inline-flex gap-1">
        <input type="hidden" name="userId" value={row.key} />
        <Input name="graderCode" defaultValue={row.code ?? ""} aria-label={`Grader code for ${row.name}`} required maxLength={32} className="h-6 w-16 px-1.5 font-mono text-xs" />
        <Button size="xs" variant="ghost">
          Set code
        </Button>
      </form>
      {self && row.role === "admin" ? (
        <form action={stepDownAction}>
          <input type="hidden" name="mode" value="grader" />
          <Button size="xs" variant="ghost" disabled={protectedAdmin} title={protectedAdmin ? "The last active admin can't step down" : undefined}>
            <UserRound aria-hidden /> Step down
          </Button>
        </form>
      ) : mode === "proposal" ? (
        g.openTargets.has(Number(row.key)) ? (
          <span className="self-center px-2 text-xs text-ink-3">Proposal open</span>
        ) : (
          <form action={proposeRemovalAction} className="inline-flex gap-1">
            <input type="hidden" name="userId" value={row.key} />
            <NativeSelect name="action" aria-label={`Proposal for ${row.name}`} className="h-6 w-auto py-0 text-xs">
              <option value="demote">Demote to grader</option>
              <option value="remove">Remove (deactivate)</option>
            </NativeSelect>
            <Button size="xs" variant="outline">
              <Vote aria-hidden /> Propose
            </Button>
          </form>
        )
      ) : (
        <>
          <form action={changeRoleAction}>
            <input type="hidden" name="userId" value={row.key} />
            <input type="hidden" name="role" value={nextRole} />
            <Button
              size="xs"
              variant="ghost"
              disabled={protectedAdmin || mode === "none"}
              title={protectedAdmin ? "The last active admin can't be demoted" : mode === "none" ? juniorNote : undefined}
            >
              {nextRole === "admin" ? <ShieldCheck aria-hidden /> : <UserRound aria-hidden />}
              Make {nextRole}
            </Button>
          </form>
          <form action={setActiveAction}>
            <input type="hidden" name="userId" value={row.key} />
            <input type="hidden" name="active" value={row.active ? "0" : "1"} />
            <Button
              size="xs"
              variant={row.active ? "destructive" : "outline"}
              disabled={row.active && (protectedAdmin || self || mode === "none")}
              title={protectedAdmin ? "The last active admin can't be deactivated" : mode === "none" ? juniorNote : undefined}
            >
              {row.active ? <UserRoundX aria-hidden /> : <UserRoundCheck aria-hidden />}
              {row.active ? "Deactivate" : "Reactivate"}
            </Button>
          </form>
        </>
      )}
    </div>
  );
}

const ERRORS: Record<string, string> = {
  last_admin: "The last active admin can't be demoted or deactivated. Promote someone else first.",
  invite_used: "That invite was already used, so it can't be revoked or deleted.",
  not_found: "That user or invite no longer exists.",
  code_taken: "That grader code is already used by someone else.",
  invalid_code: "Grader codes use 1–32 letters, digits, - or _.",
  proposal_required: "Removing or demoting another admin needs a proposal and a vote of the other admins.",
  senior_only: "With two admins, only the senior admin (admin the longest) can remove or demote the other.",
  proposal_exists: "There is already an open proposal for that admin.",
  proposal_closed: "That proposal is already closed.",
  already_voted: "You have already voted on that proposal.",
  target_cannot_vote: "You can't vote on a proposal about yourself.",
  not_eligible: "Only admins who were already admins when the proposal opened can vote on it.",
  not_proposer: "Only the admin who made a proposal can cancel it.",
  not_admin: "Only active admins can be proposed for removal.",
  email_required: "Enter the person's email address. They sign in with it.",
  not_allowed: "Only the senior admin (admin the longest) can reset another admin's two-step.",
  self: "Use Profile → Sign-in & security to change your own two-step.",
  invite_active: "That invite is still pending. Revoke it first, then delete it.",
  not_enabled: "Two-step isn't on for that user, so there is nothing to reset.",
  not_active: "That user is deactivated. Reactivate them first.",
  invalid_email: "That doesn't look like an email address.",
  already_a_user: "That person already has an account.",
  invite_revoked: "That invite was revoked. Create a new one instead.",
  use_step_down: "Use “Step down” to give up your own admin role.",
  invalid_upn: "A TalTech username (UPN) looks like name@taltech.ee.",
  upn_taken: "That TalTech username already belongs to another user (as username or email).",
  upn_mismatch: "The two TalTech usernames don't match. Type it twice, the same way.",
  admin_upn_self_only: "An admin sets their own TalTech username.",
  ms_bound: "That user is already linked to a Microsoft account; their UPN can't be changed here.",
};

function CapabilityNotes({ users }: { users: UserView[] }) {
  const lacking = users.filter((u) => u.active && (u.moodleCapabilities?.missing.length ?? 0) > 0);
  // only admins connect Moodle (S33): graders who sign in with a password never have a token to check
  const unknown = users.filter((u) => u.active && u.role === "admin" && !u.moodleCapabilities).length;
  return (
    <div className="px-5 pb-5 text-[0.8125rem]">
      {lacking.length === 0 ? (
        <p className="text-ink-2">Every signed-in user&apos;s Moodle token offers all the web-service functions ROSGrader needs.</p>
      ) : (
        <ul className="grid gap-1.5" aria-label="Missing Moodle functions">
          {lacking.map((u) => (
            <li key={u.id} data-testid={`capabilities-${u.email}`}>
              <strong>{u.fullName}</strong> <span className="text-ink-3">(checked {formatDateTime(new Date(u.moodleCapabilities!.checkedAt))})</span>: missing{" "}
              <span className="font-mono text-xs">{u.moodleCapabilities!.missing.join(", ")}</span>
            </li>
          ))}
        </ul>
      )}
      {unknown > 0 && <p className="mt-1 text-xs text-ink-3">{unknown} active admin(s) haven&apos;t connected Moodle yet, so their access is unknown.</p>}
    </div>
  );
}

export default async function UsersPage({ searchParams }: PageProps<"/admin/users">) {
  const admin = await requireAdmin();
  const { error, resent, resentall, linked, twostep, setup } = await searchParams;
  const errorText = typeof error === "string" ? (ERRORS[error] ?? "That change couldn't be made.") : null;
  const db = getDb();
  const users = listUsers(db, actorOf(admin));
  const invites = listInvites(db, actorOf(admin));
  const proposals = listProposals(db, actorOf(admin));
  const activeAdmins = users.filter((u) => u.role === "admin" && u.active).length;
  const taltech = taltechSignInEnabled();
  const governance: GovernanceContext = {
    selfId: admin.id,
    activeAdmins,
    seniorId: seniorAdminId(db),
    openTargets: new Set(proposals.filter((p) => p.status === "open").map((p) => p.targetId)),
    microsoft: new Map(users.map((u) => [u.id, { username: u.username, bound: u.msBound }])),
    microsoftOn: microsoftEnabled() && taltech,
  };
  const manualLogin = manualLoginEnabled(db);
  const signIn = signInStatus(db, users.map((u) => u.id));
  const course = await currentCourse();
  const pendingGraders = course ? availablePendingGraders(db, actorOf(admin), course.id).map((p) => ({ id: p.id, excelName: p.excelName })) : [];
  const excelNames = claimedExcelNames(db);
  const rows: UserRow[] = users.map((u) => ({
    key: u.id,
    name: u.fullName,
    email: u.email,
    role: u.role,
    active: u.active,
    lastLogin: formatDateTime(u.lastLoginAt),
    code: u.graderCode,
    excelNames: excelNames.get(u.id),
    signIn: signIn.get(u.id) ?? { password: false, twoStep: false },
  }));
  const finishedInvites = invites.filter((i) => i.status === "revoked" || i.status === "expired").length;
  const notices = [
    resent === "1" && "Invitation sent again with a new link; the previous link no longer works.",
    typeof resentall === "string" && /^\d{1,5}$/.test(resentall) && `${resentall} pending invitation(s) sent again with the new instructions; their previous links no longer work.`,
    linked === "1" && "Password link emailed. It goes to the account's own email address.",
    twostep === "reset" && "Two-step reset. They sign in with their password and can set it up again in Profile.",
    typeof setup === "string" && /^\d{1,5}$/.test(setup) && `Set-up links emailed to ${setup} ${setup === "1" ? "person" : "people"}.`,
  ].filter((n): n is string => typeof n === "string");
  return (
    <>
      <PageHeader
        title="Users & invites"
        description="Only invited people can use ROSGrader. Pick the role first, then send the one-time link."
        actions={<InviteFlow action={createInviteAction} pendingGraders={pendingGraders} />}
      />
      {notices.map((text) => (
        <p key={text} role="status" data-testid="invite-resent" className="mx-5 mt-4 rounded-[var(--panel-radius)] border border-pass/40 bg-pass-bg px-3 py-2 text-[0.8125rem] text-pass">
          {text}
        </p>
      ))}
      {errorText && (
        <p role="alert" className="mx-5 mt-4 rounded-[var(--panel-radius)] border border-fail/40 bg-fail-bg px-3 py-2 text-[0.8125rem] text-fail">
          {errorText}
        </p>
      )}
      <MovePasswordsCard
        withoutPassword={usersWithoutPassword(db, admin.id)}
        pending={pendingInviteSummary(db)}
        sendSetupLinks={sendSetupLinksAction}
        resendInvites={resendPendingInvitesAction}
      />
      <Section title="Users" description={`${rows.filter((r) => r.active).length} active · ${activeAdmins} admin${activeAdmins === 1 ? "" : "s"}`}>
        <UsersTable rows={rows} actions={(row) => <UserActions row={row} g={governance} />} />
      </Section>
      <div id="governance">
        <Section
          title="Admin proposals"
          description="No admin removes another alone: a proposal needs yes votes from a majority of the other admins who were admins when it opened (at least two) within 7 days."
        >
          <ProposalList proposals={proposals} vote={voteAction} cancel={cancelProposalAction} />
        </Section>
      </div>
      <Section title="Moodle access" description="Web-service functions each user's Moodle token offers, from the last check of their Moodle access.">
        <CapabilityNotes users={users} />
      </Section>
      {taltech && (
        <Section title="Sign-in options" description="Fallback for when the Uni-ID relay can't get through Microsoft's sign-in pages.">
          <form action={setManualLoginAction} className="flex flex-wrap items-center gap-3 px-5 pb-5 text-[0.8125rem]">
            <input type="hidden" name="enabled" value={manualLogin ? "0" : "1"} />
            <span data-testid="manual-login-status">
              Manual sign-in with a Moodle token link is <strong>{manualLogin ? "on" : "off"}</strong>.
            </span>
            <Button size="xs" variant="outline">
              {manualLogin ? "Turn off" : "Turn on"}
            </Button>
          </form>
        </Section>
      )}
      <Section
        title="Invites"
        description="Links are single-use; only a hash is stored, so a lost link can't be shown again."
        actions={
          finishedInvites > 0 ? (
            <form action={clearInvitesAction}>
              <Button size="xs" variant="outline">
                <Trash2 aria-hidden /> Clear revoked &amp; expired ({finishedInvites})
              </Button>
            </form>
          ) : undefined
        }
      >
        <InvitesTable
          rows={invites.map((i) => ({
            key: i.id,
            role: i.role,
            boundEmail: i.boundEmail,
            createdBy: i.createdByName,
            created: formatDateTime(i.createdAt),
            expires: formatDateTime(i.expiresAt),
            status: i.status,
            usedBy: i.usedByName,
          }))}
          actions={(row) =>
            row.status === "pending" || row.status === "expired" || row.status === "revoked" ? (
              <div className="inline-flex gap-1">
                {row.boundEmail && row.status !== "revoked" && (
                  <form action={resendInviteAction}>
                    <input type="hidden" name="inviteId" value={row.key} />
                    <Button size="xs" variant="outline">
                      <MailPlus aria-hidden /> Resend
                    </Button>
                  </form>
                )}
                {row.status === "pending" && (
                  <form action={revokeInviteAction}>
                    <input type="hidden" name="inviteId" value={row.key} />
                    <Button size="xs" variant="destructive">
                      <Ban aria-hidden /> Revoke
                    </Button>
                  </form>
                )}
                {row.status !== "pending" && (
                  <form action={deleteInviteAction}>
                    <input type="hidden" name="inviteId" value={row.key} />
                    <Button size="xs" variant="ghost">
                      <Trash2 aria-hidden /> Delete
                    </Button>
                  </form>
                )}
              </div>
            ) : null
          }
        />
      </Section>
    </>
  );
}
