import { ScanSearch } from "lucide-react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/shell/EmptyState";
import { requireAdmin } from "@/lib/auth/server";
import { courseTasks, currentCourse } from "../../_lib/context";

export const metadata: Metadata = { title: "Similarity" };

/** /admin/similarity → the latest task of the current course. */
export default async function SimilarityIndex() {
  await requireAdmin();
  const course = await currentCourse();
  const tasks = course ? courseTasks(course.id) : [];
  const now = new Date();
  const due = tasks.filter((t) => !t.dueAt || t.dueAt <= now);
  const pick = due.at(-1) ?? tasks[0];
  if (pick) redirect(`/admin/similarity/${pick.id}`);
  return (
    <>
      <PageHeader title="Similarity" description="High-similarity pairs between students' submissions, per task." />
      <EmptyState icon={ScanSearch} title="No tasks yet">
        Similarity is computed when graders open students (the checker compares each submission with the task&apos;s other submissions).
      </EmptyState>
    </>
  );
}
