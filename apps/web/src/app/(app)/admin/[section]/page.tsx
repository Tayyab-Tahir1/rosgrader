import { Construction } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/shell/EmptyState";
import { requireAdmin } from "@/lib/auth/server";

const SECTIONS: Record<string, { title: string; description: string }> = {
  tasks: { title: "Tasks", description: "Link each Moodle assignment to its grading form, responses sheet and check spec." },
  allocation: { title: "Allocation", description: "Split students among active graders, avoiding repeat pairings." },
  graders: { title: "Graders", description: "Workload, progress and average grading time per grader." },
  students: { title: "Students", description: "Roster, student codes and each student's history across tasks." },
  "import-export": { title: "Import/Export", description: "Import the grading workbook once, export it in the same layout." },
};

export const metadata: Metadata = { title: "Admin" };

export default async function AdminSectionPage({ params }: PageProps<"/admin/[section]">) {
  await requireAdmin();
  const { section } = await params;
  const meta = SECTIONS[section];
  if (!meta) notFound();
  return (
    <>
      <PageHeader title={meta.title} description={meta.description} />
      <EmptyState icon={Construction} title={`${meta.title} is not available yet`}>
        This area is part of the next build. The clickable mockup shows how the grading screens will work.
      </EmptyState>
    </>
  );
}
