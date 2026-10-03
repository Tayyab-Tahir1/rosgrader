import type { Metadata } from "next";
import { PageHeader } from "@/components/shell/AppShell";
import { InstallHint } from "@/components/pwa/InstallHint";
import { RoleBadge } from "@/components/shell/RoleBadge";
import { requireUser } from "@/lib/auth/server";
import { PRESETS } from "@/lib/ai/providers";
import { getAiDefaults, listAiKeys, usageSummary } from "@/lib/ai/vault";
import { getDb } from "@/lib/db/db";
import { AppearanceSettings } from "@/components/theme/AppearanceSettings";
import { emailPrefsOf } from "@/lib/notify/prefs";
import { AiAssistant, type PresetView } from "./AiAssistant";
import { GraderCodeForm } from "./GraderCodeForm";
import { NotificationsForm } from "./NotificationsForm";

export const metadata: Metadata = { title: "Profile" };

export default async function ProfilePage() {
  const user = await requireUser();
  const db = getDb();
  const presets: PresetView[] = PRESETS.map((p) => ({ id: p.id, label: p.label, keyUrl: p.keyUrl, keyHint: p.keyHint, defaultModel: p.defaultModel, needsBaseUrl: p.id === "custom", disabled: Boolean(p.disabled), note: p.note }));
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
            <div key={term} className="grid grid-cols-[minmax(0,11rem)_minmax(0,1fr)] items-center gap-4 py-2 text-[0.8125rem]">
              <dt className="text-ink-2">{term}</dt>
              <dd className="min-w-0 [overflow-wrap:anywhere]">{value}</dd>
            </div>
          ))}
        </dl>
        <InstallHint />
        <GraderCodeForm current={user.graderCode} locked={user.role !== "admin" && !!user.graderCode} />
        <NotificationsForm prefs={emailPrefsOf(db, user.id)} isAdmin={user.role === "admin"} />
        <AppearanceSettings />
        <AiAssistant presets={presets} saved={listAiKeys(db, user.id)} usage={usageSummary(db, user.id)} courseDefault={getAiDefaults(db)} />
      </div>
    </>
  );
}
