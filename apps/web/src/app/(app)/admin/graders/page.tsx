import { UsersRound } from "lucide-react";
import type { Metadata } from "next";
import { Table, Td, Th, Tr } from "@/components/data/DataTable";
import { PageHeader } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/shell/EmptyState";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { graderStats } from "@/lib/grades/overview";
import { courseLabel, currentCourse } from "../../_lib/context";

export const metadata: Metadata = { title: "Graders" };

export default async function GradersPage() {
  const admin = await requireAdmin();
  const course = await currentCourse();
  if (!course) {
    return (
      <>
        <PageHeader title="Graders" description="Workload, progress and average grading time per grader." />
        <EmptyState icon={UsersRound} title="No course added yet">
          Add a course from Moodle on the Tasks page first.
        </EmptyState>
      </>
    );
  }
  const stats = graderStats(getDb(), actorOf(admin), course.id);
  const tasks = stats[0]?.perTask ?? [];
  return (
    <>
      <PageHeader
        title="Graders"
        description={`${courseLabel(course)} · every active user grades (admins too). Average time runs from opening a student to saving the grade.`}
      />
      <div className="bg-surface">
        <Table aria-label="Grader workload">
          <thead>
            <tr>
              <Th>Grader</Th>
              <Th className="text-right">Assigned</Th>
              <Th className="text-right">Graded</Th>
              <Th className="text-right">Remaining</Th>
              <Th className="w-40">Progress</Th>
              <Th className="text-right">Avg time</Th>
              <Th className="text-right">Dropped</Th>
              {tasks.map((t) => (
                <Th key={t.taskId} className="border-l border-rule text-right">
                  {t.title}
                </Th>
              ))}
            </tr>
          </thead>
          <tbody>
            {stats.map((g) => (
              <Tr key={g.id} data-testid="grader-row">
                <Td className="font-medium whitespace-nowrap">
                  {g.name}
                  {g.role === "admin" && <span className="ml-1.5 text-xs font-normal text-ink-3">admin</span>}
                  {!g.active && <span className="ml-1.5 text-xs font-normal text-ink-3">inactive</span>}
                </Td>
                <Td className="text-right font-mono">{g.assigned}</Td>
                <Td className="text-right font-mono">{g.graded}</Td>
                <Td className={g.remaining > 0 ? "text-right font-mono font-medium" : "text-right font-mono text-ink-3"}>{g.remaining}</Td>
                <Td>
                  <div
                    className="h-1.5 w-32 bg-sunken"
                    role="progressbar"
                    aria-label={`${g.name}: ${g.graded} of ${g.assigned} graded`}
                    aria-valuenow={g.graded}
                    aria-valuemin={0}
                    aria-valuemax={g.assigned || 1}
                  >
                    <div className="h-full bg-graded" style={{ width: `${g.assigned ? (g.graded / g.assigned) * 100 : 0}%` }} />
                  </div>
                </Td>
                <Td className="text-right font-mono text-ink-2">{g.avgMinutes === null ? "—" : `${Math.round(g.avgMinutes)} min`}</Td>
                <Td className="text-right font-mono text-ink-2">{g.dropped}</Td>
                {g.perTask.map((t) => (
                  <Td key={t.taskId} className="border-l border-rule text-right font-mono text-xs text-ink-2">
                    {t.assigned ? `${t.graded}/${t.assigned}` : "—"}
                  </Td>
                ))}
              </Tr>
            ))}
          </tbody>
        </Table>
      </div>
    </>
  );
}
