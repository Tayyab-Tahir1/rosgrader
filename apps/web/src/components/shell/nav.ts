import {
  ArrowDownUp,
  ClipboardList,
  GraduationCap,
  KeyRound,
  LayoutGrid,
  ListChecks,
  type LucideIcon,
  ScrollText,
  Shuffle,
  UserRound,
  UsersRound,
} from "lucide-react";
import type { Role } from "@/lib/db/schema";

export interface NavItem {
  key: string;
  label: string;
  href: string | null;
  icon: LucideIcon;
}

export const GRADER_NAV: NavItem[] = [
  { key: "queue", label: "My queue", href: "/queue", icon: ListChecks },
  { key: "profile", label: "Profile", href: "/profile", icon: UserRound },
];

export const ADMIN_NAV: NavItem[] = [
  { key: "overview", label: "Overview", href: "/admin/overview", icon: LayoutGrid },
  { key: "tasks", label: "Tasks", href: "/admin/tasks", icon: ClipboardList },
  { key: "allocation", label: "Allocation", href: "/admin/allocation", icon: Shuffle },
  { key: "graders", label: "Graders", href: "/admin/graders", icon: UsersRound },
  { key: "students", label: "Students", href: "/admin/students", icon: GraduationCap },
  { key: "users", label: "Users & invites", href: "/admin/users", icon: KeyRound },
  { key: "import-export", label: "Import/Export", href: "/admin/import-export", icon: ArrowDownUp },
  { key: "audit", label: "Audit log", href: "/admin/audit", icon: ScrollText },
];

export function navFor(role: Role): NavItem[] {
  return role === "admin" ? ADMIN_NAV : GRADER_NAV;
}
