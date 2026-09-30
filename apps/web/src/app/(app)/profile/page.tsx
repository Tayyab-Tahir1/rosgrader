import type { Metadata } from "next";
import { PageHeader } from "@/components/shell/AppShell";
import { RoleBadge } from "@/components/shell/RoleBadge";
import { requireUser } from "@/lib/auth/server";
import { GraderCodeForm } from "./GraderCodeForm";

export const metadata: Metadata = { title: "Profile" };

export default async function ProfilePage() {
  const user = await requireUser();
  const rows: [string, React.ReactNode][] = [
    ["Name", user.fullName],
    ["Uni-ID username", <span key="u" className="font-mono text-xs">{user.username}</span>],
    ["Email", <span key="e" className="font-mono text-xs">{user.email}</span>],
    ["Role", <RoleBadge key="r" role={user.role} />],
    ["Moodle user id", <span key="m" className="font-mono text-xs tabular-nums">{user.moodleUserId ?? "—"}</span>],
  ];
  return (
    <>
      <PageHeader title="Profile" description="Captured from your Uni-ID sign-in. Graders set their grader code once; an admin can change it later." />
      <div className="grid gap-8 px-5 py-6">
        <dl className="grid max-w-xl divide-y divide-rule border-y border-rule">
          {rows.map(([term, value]) => (
            <div key={term} className="grid grid-cols-[11rem_1fr] items-center gap-4 py-2 text-[0.8125rem]">
              <dt className="text-ink-2">{term}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <GraderCodeForm current={user.graderCode} locked={user.role !== "admin" && !!user.graderCode} />
      </div>
    </>
  );
}
