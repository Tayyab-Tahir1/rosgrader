import { AppShell } from "@/components/shell/AppShell";
import { CourseSwitcher, TaskSwitcher } from "@/components/shell/ContextSwitchers";
import { navFor } from "@/components/shell/nav";
import { SignOutItem } from "@/components/shell/SignOutItem";
import type { ReactNode } from "react";
import { homeFor, requireUser } from "@/lib/auth/server";
import { COURSE_LABEL } from "@/lib/course";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const user = await requireUser();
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
      {children}
    </AppShell>
  );
}
