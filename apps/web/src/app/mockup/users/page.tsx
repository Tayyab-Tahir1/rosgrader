import { Ban, ShieldCheck, UserRound, UserRoundCheck, UserRoundX } from "lucide-react";
import type { Metadata } from "next";
import { InviteFlow } from "@/components/admin/InviteFlow";
import { InvitesTable, Section, UsersTable } from "@/components/admin/UserTables";
import { AdminOnly } from "@/components/mockup/AdminOnly";
import { MockShell } from "@/components/mockup/MockShell";
import { mockRole } from "@/components/mockup/mock-nav";
import { PageHeader } from "@/components/shell/AppShell";
import { Button } from "@/components/ui/button";
import { MOCK_INVITES, MOCK_USERS, SAMPLE_INVITE_LINK } from "@/mock/users";
import { demoCreateInvite } from "./actions";

export const metadata: Metadata = { title: "Mockup · Users & invites" };

export default async function MockUsersPage({ searchParams }: PageProps<"/mockup/users">) {
  const params = await searchParams;
  const role = mockRole(params.as, "admin");
  const inviteStep = params.invite;
  return (
    <MockShell role={role} activeKey="users" params={params}>
      {role === "grader" ? (
        <AdminOnly />
      ) : (
        <>
          <PageHeader
            title="Users & invites"
            description="Only invited people can use ROSGrader. Pick the role first, then send the one-time link."
            actions={
              <InviteFlow
                action={demoCreateInvite}
                defaultOpen={inviteStep === "open" || inviteStep === "link"}
                initialState={inviteStep === "link" ? { link: SAMPLE_INVITE_LINK, role: "grader" } : {}}
              />
            }
          />
          <Section title="Users" description="5 active · 2 admins">
            <UsersTable
              rows={MOCK_USERS.map((u) => ({ ...u, key: u.email }))}
              actions={(u) => (
                <span className="inline-flex gap-1">
                  <Button size="xs" variant="ghost">
                    {u.role === "admin" ? <UserRound aria-hidden /> : <ShieldCheck aria-hidden />}
                    Make {u.role === "admin" ? "grader" : "admin"}
                  </Button>
                  <Button size="xs" variant={u.active ? "destructive" : "outline"}>
                    {u.active ? <UserRoundX aria-hidden /> : <UserRoundCheck aria-hidden />}
                    {u.active ? "Deactivate" : "Reactivate"}
                  </Button>
                </span>
              )}
            />
          </Section>
          <Section title="Invites" description="Links are single-use; only a hash is stored, so a lost link can't be shown again.">
            <InvitesTable
              rows={MOCK_INVITES.map((i) => ({ ...i, key: i.id }))}
              actions={(i) =>
                i.status === "pending" ? (
                  <Button size="xs" variant="destructive">
                    <Ban aria-hidden /> Revoke
                  </Button>
                ) : null
              }
            />
          </Section>
        </>
      )}
    </MockShell>
  );
}
