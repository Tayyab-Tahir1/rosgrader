import { LogOut } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { AppShell } from "@/components/shell/AppShell";
import { CourseSwitcher, TaskSwitcher } from "@/components/shell/ContextSwitchers";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { COURSE_LABEL, CURRENT_TASK, MOCK_ADMIN, MOCK_GRADER, TASKS } from "@/mock/people";
import { type MockRole, mockNav, withRole } from "./mock-nav";
import { RoleToggle } from "./RoleToggle";

export type SearchParams = Record<string, string | string[] | undefined>;

function flatten(params: SearchParams): Record<string, string> {
  return Object.fromEntries(Object.entries(params).flatMap(([k, v]) => (typeof v === "string" ? [[k, v]] : [])));
}

export function MockShell({ role, activeKey, params = {}, children }: { role: MockRole; activeKey?: string; params?: SearchParams; children: ReactNode }) {
  const user = role === "admin" ? MOCK_ADMIN : MOCK_GRADER;
  return (
    <>
      <AppShell
        user={user}
        nav={mockNav(role)}
        activeKey={activeKey ?? ""}
        homeHref={withRole(role === "admin" ? "/mockup/overview" : "/mockup/queue", role)}
        profileHref={withRole("/mockup/queue", role)}
        aboutHref="/about"
        footerNote="Clickable mockup · synthetic data only"
        signOut={
          <DropdownMenuItem asChild>
            <Link href="/mockup/login">
              <LogOut /> Sign out
            </Link>
          </DropdownMenuItem>
        }
        context={
          <>
            <CourseSwitcher label={COURSE_LABEL} />
            <TaskSwitcher tasks={TASKS.map((t) => ({ id: t.id, title: t.title, hint: `due ${t.due}` }))} currentId={CURRENT_TASK.id} />
          </>
        }
      >
        {children}
      </AppShell>
      <RoleToggle role={role} query={flatten(params)} />
    </>
  );
}
