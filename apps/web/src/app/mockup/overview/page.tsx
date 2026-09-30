import { Clock, Search } from "lucide-react";
import type { Metadata } from "next";
import { Table, Th } from "@/components/data/DataTable";
import { AdminOnly } from "@/components/mockup/AdminOnly";
import { MockShell } from "@/components/mockup/MockShell";
import { mockRole } from "@/components/mockup/mock-nav";
import { PageHeader } from "@/components/shell/AppShell";
import { STATUSES, StatusChip, statusLabel } from "@/components/status/StatusChip";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { cn } from "@/lib/utils";
import { MATRIX, MATRIX_TASKS, type MatrixCell, taskProgress, WORKLOAD } from "@/mock/overview";

export const metadata: Metadata = { title: "Mockup · Overview" };

function Cell({ cell }: { cell: MatrixCell }) {
  return (
    <td className={cn("h-[var(--row-h-dense)] border-b border-l border-rule px-2", cell.status === "missing" && "bg-sunken/50")}>
      <span className="flex items-center gap-1.5">
        <StatusChip status={cell.status} iconOnly />
        {cell.points !== undefined && <span className="font-mono text-xs tabular-nums">{cell.points.toFixed(1)}</span>}
        {cell.grader && <span className="font-mono text-[0.6875rem] text-ink-3">{cell.grader}</span>}
        {cell.late && (
          <span className="ml-auto text-late" title="Submitted late">
            <Clock className="size-3" aria-hidden />
            <span className="sr-only">late</span>
          </span>
        )}
      </span>
    </td>
  );
}

function TaskProgressStrip() {
  return (
    <div className="grid grid-cols-2 gap-px border-b border-rule bg-rule sm:grid-cols-3 xl:grid-cols-6">
      {MATRIX_TASKS.map((t, i) => {
        const p = taskProgress(i);
        return (
          <div key={t.id} className="bg-surface px-4 py-3">
            <div className="flex items-baseline justify-between">
              <span className="text-[0.8125rem] font-semibold">{t.title}</span>
              <span className="text-xs text-ink-3">due {t.due}</span>
            </div>
            <div className="mt-2 flex h-1.5 bg-sunken" aria-hidden>
              <span className="bg-graded" style={{ width: `${(p.graded / p.total) * 100}%` }} />
              <span className="bg-submitted/50" style={{ width: `${((p.submitted - p.graded) / p.total) * 100}%` }} />
            </div>
            <p className="mt-1.5 font-mono text-xs text-ink-2 tabular-nums">
              {p.graded}/{p.submitted} graded · {p.submitted}/{p.total} in{p.late > 0 && <span className="text-late"> · {p.late} late</span>}
            </p>
          </div>
        );
      })}
    </div>
  );
}

function WorkloadStrip() {
  return (
    <section aria-label="Grader workload, Task 3.1" className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-rule px-5 py-3">
      <h2 className="text-xs font-medium text-ink-2">Workload · Task 3.1</h2>
      {WORKLOAD.map((g) => (
        <div key={g.id} className="flex items-center gap-2" title={`${g.name}: ${g.done} of ${g.assigned} graded, ~${g.avgMinutes} min each`}>
          <span className="flex size-6 items-center justify-center rounded-full bg-sunken font-mono text-[0.6875rem] font-medium">{g.initials}</span>
          <span className="flex h-1.5 w-20 bg-sunken" aria-hidden>
            <span className="bg-ink-2" style={{ width: `${(g.done / g.assigned) * 100}%` }} />
          </span>
          <span className="font-mono text-xs text-ink-2 tabular-nums">
            {g.done}/{g.assigned}
          </span>
        </div>
      ))}
    </section>
  );
}

export default async function MockOverviewPage({ searchParams }: PageProps<"/mockup/overview">) {
  const params = await searchParams;
  const role = mockRole(params.as, "admin");
  return (
    <MockShell role={role} activeKey="overview" params={params}>
      {role === "grader" ? (
        <AdminOnly />
      ) : (
        <>
          <PageHeader title="Course overview" description="24 students × 6 tasks. Cells show status, points and grader; the clock marks late work." />
          <TaskProgressStrip />
          <WorkloadStrip />
          <div className="flex flex-wrap items-center gap-2 px-5 py-3">
            <div className="relative w-64">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
              <Input aria-label="Find a student" placeholder="Find student or code" className="h-8 pl-8" />
            </div>
            <NativeSelect aria-label="Grader" className="w-40" defaultValue="all">
              <option value="all">All graders</option>
              {WORKLOAD.map((g) => (
                <option key={g.id}>{g.name}</option>
              ))}
            </NativeSelect>
            <NativeSelect aria-label="Status" className="w-40" defaultValue="any">
              <option value="any">Any status</option>
              {STATUSES.filter((s) => !["pass", "fail", "warn"].includes(s)).map((s) => (
                <option key={s}>{statusLabel(s)}</option>
              ))}
            </NativeSelect>
            <label className="ml-1 flex items-center gap-1.5 text-[0.8125rem] text-ink-2">
              <input type="checkbox" className="accent-[var(--accent)]" /> Late only
            </label>
            <div className="ml-auto flex flex-wrap items-center gap-1.5" aria-label="Legend">
              {(["graded", "in-progress", "submitted", "missing"] as const).map((s) => (
                <StatusChip key={s} status={s} />
              ))}
            </div>
          </div>
          <div className="border-t border-rule bg-surface">
            <Table aria-label="Students by task" className="text-xs">
              <thead>
                <tr>
                  <Th className="sticky left-0 z-10 min-w-44">Student</Th>
                  <Th>Code</Th>
                  {MATRIX_TASKS.map((t) => (
                    <Th key={t.id} className="min-w-28 border-l border-rule">
                      {t.title}
                    </Th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {MATRIX.map((row) => (
                  <tr key={row.student.id} className="hover:bg-sunken/60">
                    <td className="sticky left-0 z-10 h-[var(--row-h-dense)] border-b border-rule bg-surface pr-3 pl-5 text-[0.8125rem] font-medium">{row.student.name}</td>
                    <td className="border-b border-rule px-3 font-mono text-ink-2">{row.student.code}</td>
                    {row.cells.map((cell, i) => (
                      <Cell key={MATRIX_TASKS[i].id} cell={cell} />
                    ))}
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        </>
      )}
    </MockShell>
  );
}
