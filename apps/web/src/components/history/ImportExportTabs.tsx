import Link from "next/link";
import { cn } from "@/lib/utils";

const TABS = [
  { key: "import-export", label: "Import & export", href: "/admin/import-export" },
  { key: "history", label: "Past grading", href: "/admin/import-export/history" },
] as const;

/** Import/Export's two screens: the imports and exports, and the summary of the imported past grading (S27b). */
export function ImportExportTabs({ active }: { active: (typeof TABS)[number]["key"] }) {
  return (
    <nav aria-label="Import/Export sections" className="flex gap-1 overflow-x-auto border-b border-rule px-5">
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
