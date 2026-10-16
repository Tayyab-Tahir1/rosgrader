import Link from "next/link";
import { cn } from "@/lib/utils";
import { publishHref } from "../../review/publish-href";

const TABS = [
  { key: "submissions", label: "Submissions", href: (id: number) => `/admin/tasks/${id}/submissions` },
  { key: "allocation", label: "Allocation", href: (id: number) => `/admin/tasks/${id}/allocation` },
  { key: "grades", label: "Grades & points", href: (id: number) => `/admin/tasks/${id}/grades` },
  { key: "publish", label: "Publish", href: (id: number) => publishHref(id) },
  { key: "settings", label: "Settings", href: (id: number) => `/admin/tasks/${id}/settings` },
  { key: "similarity", label: "Similarity", href: (id: number) => `/admin/similarity/${id}` },
] as const;

export type TaskTab = (typeof TABS)[number]["key"];

/** Per-task admin screens. */
export function TaskTabs({ taskId, active }: { taskId: number; active: TaskTab }) {
  return (
    <nav aria-label="Task sections" className="flex gap-1 overflow-x-auto border-b border-rule px-5">
      {TABS.map((t) => (
        <Link
          key={t.key}
          href={t.href(taskId)}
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
