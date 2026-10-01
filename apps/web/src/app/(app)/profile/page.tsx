import { Sparkles } from "lucide-react";
import type { Metadata } from "next";
import { PageHeader } from "@/components/shell/AppShell";
import { RoleBadge } from "@/components/shell/RoleBadge";
import { requireUser } from "@/lib/auth/server";
import { GraderCodeForm } from "./GraderCodeForm";
import { NotificationsForm } from "./NotificationsForm";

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
        <NotificationsForm remindersOn={!user.remindersOptOut} isAdmin={user.role === "admin"} />
        {/* Slot for S5: bring-your-own AI key (Groq / Gemini / OpenRouter) with guided "get key → paste → test". */}
        <section aria-labelledby="ai-key-title" className="max-w-xl rounded-[var(--panel-radius)] border border-dashed border-rule-strong p-4" data-testid="ai-key-slot">
          <h2 id="ai-key-title" className="flex items-center gap-2 text-sm font-semibold">
            <Sparkles className="size-4 text-ink-3" aria-hidden /> AI suggestions key
          </h2>
          <p className="mt-1 text-[0.8125rem] text-ink-2">
            Optional and not available yet: you will be able to add your own free AI key here to get suggestions for rows that need you. Only code and
            screenshots are ever sent — never names or emails.
          </p>
        </section>
      </div>
    </>
  );
}
