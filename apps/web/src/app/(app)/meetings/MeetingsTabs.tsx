import Link from "next/link";
import { cn } from "@/lib/utils";

const TABS = [
  { key: "mine", label: "My students", href: "/meetings" },
  { key: "all", label: "All meetings", href: "/meetings/all" },
  { key: "groups", label: "Groups", href: "/meetings/groups" },
] as const;

export type MeetingsTab = (typeof TABS)[number]["key"];

/** Admins' Meetings sections; TAs only have their own list, so they get no tabs. */
export function MeetingsTabs({ active }: { active: MeetingsTab }) {
  return (
    <nav aria-label="Meetings sections" className="flex gap-1 overflow-x-auto border-b border-rule px-5">
      {TABS.map((t) => (
        <Link
          key={t.key}
          href={t.href}
          aria-current={t.key === active ? "page" : undefined}
          className={cn(
            "-mb-px border-b-2 px-2.5 py-2 text-[0.8125rem] whitespace-nowrap transition-colors",
            t.key === active ? "border-accent font-medium text-ink" : "border-transparent text-ink-2 hover:text-ink",
          )}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
