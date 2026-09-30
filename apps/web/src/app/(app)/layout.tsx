import { AppShell } from "@/components/shell/AppShell";
import { CourseSwitcher, TaskSwitcher } from "@/components/shell/ContextSwitchers";
import { navFor } from "@/components/shell/nav";
import { SignOutItem } from "@/components/shell/SignOutItem";
import type { ReactNode } from "react";
import { GovernanceBanner } from "@/components/governance/GovernanceBanner";
import { openProposalsForBanner, recentAdminAdditions } from "@/lib/auth/governance";
import { actorOf, homeFor, requireUser } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { COURSE_LABEL } from "@/lib/course";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const user = await requireUser();
  const proposals = openProposalsForBanner(getDb(), actorOf(user));
  const additions = recentAdminAdditions(getDb(), actorOf(user));
  return (
    <AppShell
      user={{ name: user.fullName, email: user.email, role: user.role }}
      nav={navFor(user.role)}
      homeHref={homeFor(user)}
      profileHref="/profile"
      aboutHref="/about"
      signOut={<SignOutItem />}
      context={
        <>
          <CourseSwitcher label={COURSE_LABEL} />
          <TaskSwitcher tasks={[]} />
        </>
      }
    >
      <GovernanceBanner proposals={proposals} additions={additions} />
      {children}
    </AppShell>
  );
}
