import type { Metadata } from "next";
import Link from "next/link";
import { MockShell } from "@/components/mockup/MockShell";
import { mockRole } from "@/components/mockup/mock-nav";
import { cn } from "@/lib/utils";
import { GradingSheetDemo } from "./GradingSheetDemo";

export const metadata: Metadata = { title: "Mockup · Grading sheet" };

const VARIANTS = [
  { href: "/mockup/grading-sheet?as=grader", label: "Complete · side panel", mode: "complete", layout: "panel" },
  { href: "/mockup/grading-sheet?as=grader&layout=full", label: "Complete · full sheet", mode: "complete", layout: "full" },
  { href: "/mockup/grading-sheet?as=grader&mode=view", label: "View (submitted)", mode: "view", layout: "full" },
] as const;

export default async function MockGradingSheetPage({ searchParams }: PageProps<"/mockup/grading-sheet">) {
  const params = await searchParams;
  const role = mockRole(params.as, "grader");
  const mode = params.mode === "view" ? "view" : "complete";
  const layout = params.layout === "full" || mode === "view" ? "full" : "panel";
  return (
    <MockShell role={role} activeKey="queue" params={params}>
      <nav aria-label="Demo variants" className="flex flex-wrap items-center gap-1 border-b border-rule bg-surface px-5 py-2 text-xs">
        <span className="mr-2 text-ink-3">Grading sheet demo · synthetic data</span>
        {VARIANTS.map((v) => (
          <Link
            key={v.href}
            href={v.href}
            aria-current={v.mode === mode && v.layout === layout ? "page" : undefined}
            className={cn("rounded-[var(--p-radius-1)] px-2 py-1", v.mode === mode && v.layout === layout ? "bg-ink text-bg" : "text-ink-2 hover:bg-sunken hover:text-ink")}
          >
            {v.label}
          </Link>
        ))}
      </nav>
      <GradingSheetDemo key={`${mode}-${layout}`} mode={mode} initialLayout={layout} />
    </MockShell>
  );
}
