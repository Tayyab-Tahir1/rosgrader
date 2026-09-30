import { Ban, ShieldCheck, UserRound, UserRoundCheck, UserRoundX } from "lucide-react";
import type { Metadata } from "next";
import { InviteFlow } from "@/components/admin/InviteFlow";
import { InvitesTable, Section, UsersTable, type UserRow } from "@/components/admin/UserTables";
import { PageHeader } from "@/components/shell/AppShell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { listInvites } from "@/lib/auth/invites";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { listUsers } from "@/lib/auth/users";
import { getDb } from "@/lib/db/db";
import { formatDateTime } from "@/lib/format";
import { changeRoleAction, createInviteAction, revokeInviteAction, setActiveAction, setGraderCodeAction } from "./actions";

export const metadata: Metadata = { title: "Users & invites" };

function UserActions({ row, selfId, lastAdmin }: { row: UserRow; selfId: number; lastAdmin: boolean }) {
  const protectedAdmin = lastAdmin && row.role === "admin" && row.active;
  const nextRole = row.role === "admin" ? "grader" : "admin";
  return (
    <div className="inline-flex gap-1">
      <form action={setGraderCodeAction} className="inline-flex gap-1">
        <input type="hidden" name="userId" value={row.key} />
        <Input name="graderCode" defaultValue={row.code ?? ""} aria-label={`Grader code for ${row.name}`} required maxLength={32} className="h-6 w-16 px-1.5 font-mono text-xs" />
        <Button size="xs" variant="ghost">
          Set code
        </Button>
      </form>
      <form action={changeRoleAction}>
        <input type="hidden" name="userId" value={row.key} />
        <input type="hidden" name="role" value={nextRole} />
        <Button size="xs" variant="ghost" disabled={protectedAdmin} title={protectedAdmin ? "The last active admin can't be demoted" : undefined}>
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
          disabled={row.active && (protectedAdmin || row.key === selfId)}
          title={protectedAdmin ? "The last active admin can't be deactivated" : undefined}
        >
          {row.active ? <UserRoundX aria-hidden /> : <UserRoundCheck aria-hidden />}
          {row.active ? "Deactivate" : "Reactivate"}
        </Button>
      </form>
    </div>
  );
}

const ERRORS: Record<string, string> = {
  last_admin: "The last active admin can't be demoted or deactivated. Promote someone else first.",
  invite_used: "That invite was already used, so it can't be revoked.",
  not_found: "That user or invite no longer exists.",
  code_taken: "That grader code is already used by someone else.",
  invalid_code: "Grader codes use 1–32 letters, digits, - or _.",
};

export default async function UsersPage({ searchParams }: PageProps<"/admin/users">) {
  const admin = await requireAdmin();
  const { error } = await searchParams;
  const errorText = typeof error === "string" ? (ERRORS[error] ?? "That change couldn't be made.") : null;
  const db = getDb();
  const users = listUsers(db, actorOf(admin));
  const invites = listInvites(db, actorOf(admin));
  const activeAdmins = users.filter((u) => u.role === "admin" && u.active).length;
  const rows: UserRow[] = users.map((u) => ({
    key: u.id,
    name: u.fullName,
    email: u.email,
    role: u.role,
    active: u.active,
    lastLogin: formatDateTime(u.lastLoginAt),
    code: u.graderCode,
  }));
  return (
    <>
      <PageHeader
        title="Users & invites"
        description="Only invited people can use ROSGrader. Pick the role first, then send the one-time link."
        actions={<InviteFlow action={createInviteAction} />}
      />
      {errorText && (
        <p role="alert" className="mx-5 mt-4 rounded-[var(--panel-radius)] border border-fail/40 bg-fail-bg px-3 py-2 text-[0.8125rem] text-fail">
          {errorText}
        </p>
      )}
      <Section title="Users" description={`${rows.filter((r) => r.active).length} active · ${activeAdmins} admin${activeAdmins === 1 ? "" : "s"}`}>
        <UsersTable rows={rows} actions={(row) => <UserActions row={row} selfId={admin.id} lastAdmin={activeAdmins <= 1} />} />
      </Section>
      <Section title="Invites" description="Links are single-use; only a hash is stored, so a lost link can't be shown again.">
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
            row.status === "pending" ? (
              <form action={revokeInviteAction}>
                <input type="hidden" name="inviteId" value={row.key} />
                <Button size="xs" variant="destructive">
                  <Ban aria-hidden /> Revoke
                </Button>
              </form>
            ) : null
          }
        />
      </Section>
    </>
  );
}
