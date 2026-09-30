import { ArrowDownUp, Download, FileSpreadsheet } from "lucide-react";
import type { Metadata } from "next";
import { WorkbookImport } from "@/components/admin/WorkbookImport";
import { PageHeader } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/shell/EmptyState";
import { Button } from "@/components/ui/button";
import { requireAdmin } from "@/lib/auth/server";
import { courseLabel, currentCourse } from "../../_lib/context";

export const metadata: Metadata = { title: "Import/Export" };

export default async function ImportExportPage() {
  await requireAdmin();
  const course = await currentCourse();
  if (!course) {
    return (
      <>
        <PageHeader title="Import/Export" description="Import the grading workbook once, export it in the same layout." />
        <EmptyState icon={ArrowDownUp} title="No course added yet">
          Add the course from Moodle first; the workbook is matched against its roster and tasks.
        </EmptyState>
      </>
    );
  }
  return (
    <>
      <PageHeader title="Import/Export" description={`${courseLabel(course)} · import the grading workbook once (dry run first), export it in the same layout.`} />
      <section className="grid gap-3 border-b border-rule bg-surface px-5 py-5" aria-labelledby="import-title">
        <h2 id="import-title" className="flex items-center gap-2 text-sm font-semibold">
          <FileSpreadsheet className="size-4 text-ink-3" aria-hidden /> Import workbook (.xlsx)
        </h2>
        <p className="max-w-[72ch] text-[0.8125rem] text-ink-2">
          Reads the Task sheets (grader, done, comments, package numbers) and the Overview. The dry run lists every change; nothing is written until
          you apply. {course.status === "archived" && "This course is archived — import is disabled."}
        </p>
        <WorkbookImport disabled={course.status === "archived"} courseId={course.id} />
      </section>
      <section className="grid gap-3 bg-surface px-5 py-5" aria-labelledby="export-title">
        <h2 id="export-title" className="flex items-center gap-2 text-sm font-semibold">
          <Download className="size-4 text-ink-3" aria-hidden /> Export
        </h2>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline" size="sm">
            <a href="/admin/import-export/export.xlsx" download>
              <FileSpreadsheet aria-hidden /> Grading workbook (.xlsx)
            </a>
          </Button>
          <Button asChild variant="outline" size="sm">
            <a href="/admin/import-export/scores.csv" download>
              <Download aria-hidden /> Scores with adjustments (.csv)
            </a>
          </Button>
        </div>
        <p className="text-xs text-ink-3">The CSV shows each score&apos;s parts: rubric score, adjustments, override, computed and final.</p>
      </section>
    </>
  );
}
