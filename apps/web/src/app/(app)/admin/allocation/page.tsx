import { and, inArray, isNull } from "drizzle-orm";
import { ChevronRight, Shuffle } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Table, Td, Th, Tr } from "@/components/data/DataTable";
import { PageHeader } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/shell/EmptyState";
import { requireAdmin } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { allocationDrops, allocations } from "@/lib/db/schema";
import { loadEligibility } from "@/lib/moodle/eligibility";
import { courseLabel, courseTasks, currentCourse } from "../../_lib/context";
import { shortDateTime } from "../../_lib/view";

export const metadata: Metadata = { title: "Allocation" };

/** Per task of the current course: who still needs a grader, and a link to its allocation board. */
export default async function AllocationIndexPage() {
  await requireAdmin();
  const course = await currentCourse();
  const tasks = course ? courseTasks(course.id) : [];
  const db = getDb();
  const ids = tasks.map((t) => t.id);
  const allocs = ids.length ? db.select({ taskId: allocations.taskId, studentId: allocations.studentId }).from(allocations).where(inArray(allocations.taskId, ids)).all() : [];
  const drops = ids.length
    ? db.select({ taskId: allocationDrops.taskId, studentId: allocationDrops.studentId }).from(allocationDrops).where(and(inArray(allocationDrops.taskId, ids), isNull(allocationDrops.resolvedAt))).all()
    : [];
  const now = new Date();
  const rows = tasks.map((t) => {
    const mine = new Set(allocs.filter((a) => a.taskId === t.id).map((a) => a.studentId));
    const dropped = new Set(drops.filter((d) => d.taskId === t.id).map((d) => d.studentId));
    const elig = loadEligibility(db, t.id, now);
    return {
      task: t,
      assigned: mine.size,
      waiting: elig.filter((e) => e.result.state === "eligible" && !mine.has(e.studentId) && !dropped.has(e.studentId)).length,
      extension: elig.filter((e) => e.result.state === "waiting_extension").length,
      dropped: [...dropped].filter((s) => !mine.has(s)).length,
    };
  });
  return (
    <>
      <PageHeader title="Allocation" description={course ? `Who grades whom, per task of ${courseLabel(course)}.` : "Add a course first."} />
      {rows.length === 0 ? (
        <EmptyState icon={Shuffle} title="No tasks yet">
          Tasks appear once a course is added from Moodle (Tasks page).
        </EmptyState>
      ) : (
        <div className="bg-surface">
          <Table aria-label="Tasks">
            <thead>
              <tr>
                <Th>Task</Th>
                <Th>Due</Th>
                <Th className="text-right">Assigned</Th>
                <Th className="text-right">Need a grader</Th>
                <Th className="text-right">Dropped</Th>
                <Th className="text-right">On extension</Th>
                <Th className="w-8">
                  <span className="sr-only">Open</span>
                </Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <Tr key={r.task.id}>
                  <Td className="font-medium">
                    <Link href={`/admin/tasks/${r.task.id}/allocation`} className="hover:underline">
                      {r.task.title}
                    </Link>
                  </Td>
                  <Td className="text-ink-2">{shortDateTime(r.task.dueAt)}</Td>
                  <Td className="text-right font-mono">{r.assigned}</Td>
                  <Td className={r.waiting > 0 ? "text-right font-mono font-medium text-accent" : "text-right font-mono text-ink-3"}>{r.waiting}</Td>
                  <Td className={r.dropped > 0 ? "text-right font-mono font-medium text-warn" : "text-right font-mono text-ink-3"}>{r.dropped}</Td>
                  <Td className="text-right font-mono text-ink-2">{r.extension}</Td>
                  <Td>
                    <ChevronRight className="size-4 text-ink-3" aria-hidden />
                  </Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}
    </>
  );
}
