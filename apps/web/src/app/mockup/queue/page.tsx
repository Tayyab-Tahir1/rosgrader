import type { Metadata } from "next";
import { QueueTable } from "@/components/mockup/QueueTable";
import { MockShell } from "@/components/mockup/MockShell";
import { mockRole, withRole } from "@/components/mockup/mock-nav";
import { PageHeader } from "@/components/shell/AppShell";
import { Kbd } from "@/components/ui/kbd";
import { cn } from "@/lib/utils";
import { CURRENT_TASK, MOCK_GRADER } from "@/mock/people";
import { QUEUE, type QueueRow } from "@/mock/queue";

export const metadata: Metadata = { title: "Mockup · My queue" };

const FILTERS = [
  { key: "all", label: "All", test: () => true },
  { key: "to-do", label: "To do", test: (r: QueueRow) => r.state === "to-do" },
  { key: "in-progress", label: "In progress", test: (r: QueueRow) => r.state === "in-progress" },
  { key: "graded", label: "Graded", test: (r: QueueRow) => r.state === "graded" },
] as const;

export default async function MockQueuePage({ searchParams }: PageProps<"/mockup/queue">) {
  const params = await searchParams;
  const role = mockRole(params.as, "grader");
  const filter = FILTERS.find((f) => f.key === params.show) ?? FILTERS[0];
  const rows = QUEUE.filter(filter.test);
  const graded = QUEUE.filter((r) => r.state === "graded").length;
  return (
    <MockShell role={role} activeKey="queue" params={params}>
      <PageHeader
        title={`My queue · ${CURRENT_TASK.title}`}
        description={`${MOCK_GRADER.name}'s students for ${CURRENT_TASK.title}, due ${CURRENT_TASK.due} 13:00. Checks run when you open a student.`}
        actions={
          <div className="flex items-center gap-3">
            <div className="w-40">
              <div className="flex justify-between text-xs text-ink-2">
                <span>Graded</span>
                <span className="font-mono tabular-nums">
                  {graded}/{QUEUE.length}
                </span>
              </div>
              <div className="mt-1 h-1.5 bg-sunken" role="progressbar" aria-valuenow={graded} aria-valuemax={QUEUE.length} aria-label="Graded">
                <div className="h-full bg-graded" style={{ width: `${(graded / QUEUE.length) * 100}%` }} />
              </div>
            </div>
          </div>
        }
      />
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
        <nav aria-label="Filter queue" className="flex gap-1">
          {FILTERS.map((f) => {
            const count = QUEUE.filter(f.test).length;
            const active = f.key === filter.key;
            return (
              <a
                key={f.key}
                href={withRole(`/mockup/queue?show=${f.key}`, role)}
                aria-current={active ? "true" : undefined}
                className={cn(
                  "inline-flex h-7 items-center gap-1.5 rounded-[var(--p-radius-1)] border px-2.5 text-xs font-medium",
                  active ? "border-ink bg-ink text-bg" : "border-rule-strong text-ink-2 hover:bg-sunken",
                )}
              >
                {f.label}
                <span className="font-mono tabular-nums opacity-70">{count}</span>
              </a>
            );
          })}
        </nav>
        <p className="flex items-center gap-1.5 text-xs text-ink-3">
          <Kbd>j</Kbd>
          <Kbd>k</Kbd> move <Kbd>↵</Kbd> open
        </p>
      </div>
      <div className="border-t border-rule bg-surface">
        <QueueTable rows={rows.map((r) => ({ ...r, href: withRole(`/mockup/review?student=${r.studentId}${r.gradedBefore ? "&confirm=1" : ""}`, role) }))} />
      </div>
    </MockShell>
  );
}
