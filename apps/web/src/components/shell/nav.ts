import {
  ArrowDownUp,
  CalendarCheck,
  ClipboardCheck,
  ClipboardList,
  GraduationCap,
  HardDrive,
  KeyRound,
  Link2,
  Mail,
  LayoutGrid,
  ListChecks,
  type LucideIcon,
  ScanSearch,
  ScrollText,
  ShieldCheck,
  Settings,
  Shuffle,
  UserRound,
  UsersRound,
} from "lucide-react";
import type { Role } from "@/lib/db/schema";

export interface NavItem {
  key: string;
  label: string;
  href: string | null;
  /** A count shown next to the label (the reviewer's grades waiting for review; courses to review on Storage). */
  badge?: number;
}

/** Icons are resolved by key on the client: components can't cross the server/client boundary. */
export const NAV_ICONS: Record<string, LucideIcon> = {
  queue: ListChecks,
  meetings: CalendarCheck,
  profile: UserRound,
  overview: LayoutGrid,
  tasks: ClipboardList,
  rubrics: ClipboardCheck,
  allocation: Shuffle,
  graders: UsersRound,
  students: GraduationCap,
  users: KeyRound,
  "import-export": ArrowDownUp,
  audit: ScrollText,
  outbox: Mail,
  moodle: Link2,
  settings: Settings,
  similarity: ScanSearch,
  review: ShieldCheck,
  storage: HardDrive,
};

export const GRADER_NAV: NavItem[] = [
  { key: "queue", label: "My queue", href: "/queue" },
  { key: "meetings", label: "Meetings", href: "/meetings" },
  { key: "profile", label: "Profile", href: "/profile" },
];

export const ADMIN_NAV: NavItem[] = [
  { key: "overview", label: "Overview", href: "/admin/overview" },
  // Every admin is always a grader too (PLAN §3 "Allocation").
  { key: "queue", label: "My queue", href: "/queue" },
  { key: "meetings", label: "Meetings", href: "/meetings" },
  { key: "review", label: "Review", href: "/admin/review" },
  { key: "tasks", label: "Tasks", href: "/admin/tasks" },
  { key: "rubrics", label: "Grading sheets", href: "/admin/rubrics" },
  { key: "allocation", label: "Allocation", href: "/admin/allocation" },
  { key: "graders", label: "Graders", href: "/admin/graders" },
  { key: "students", label: "Students", href: "/admin/students" },
  { key: "similarity", label: "Similarity", href: "/admin/similarity" },
  { key: "users", label: "Users & invites", href: "/admin/users" },
  { key: "import-export", label: "Import/Export", href: "/admin/import-export" },
  { key: "outbox", label: "Outbox", href: "/admin/outbox" },
  { key: "audit", label: "Audit log", href: "/admin/audit" },
  { key: "moodle", label: "Moodle connection", href: "/admin/moodle" },
  { key: "settings", label: "Settings", href: "/admin/settings" },
  { key: "storage", label: "Storage", href: "/admin/storage" },
];

export function navFor(role: Role): NavItem[] {
  return role === "admin" ? ADMIN_NAV : GRADER_NAV;
}
