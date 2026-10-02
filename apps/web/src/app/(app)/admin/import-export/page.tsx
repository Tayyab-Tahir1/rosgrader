import { ArrowDownUp, Download, FileSpreadsheet, History } from "lucide-react";
import type { Metadata } from "next";
import { WorkbookImport } from "@/components/admin/WorkbookImport";
import { PageHeader } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/shell/EmptyState";
import { Button } from "@/components/ui/button";
import { requireAdmin } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { serviceAccess } from "@/lib/moodle/access/service";
import { courseLabel, currentCourse } from "../../_lib/context";
import { importMoodleHistoryAction } from "./actions";
import { MoodleHistoryButton } from "./MoodleHistoryButton";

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
  const hasMoodleAccess = serviceAccess(getDb(), course.id) !== null;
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
      <section className="grid gap-3 border-b border-rule bg-surface px-5 py-5" aria-labelledby="moodle-history-title">
        <h2 id="moodle-history-title" className="flex items-center gap-2 text-sm font-semibold">
          <History className="size-4 text-ink-3" aria-hidden /> Moodle grades given so far
        </h2>
        <p className="max-w-[72ch] text-[0.8125rem] text-ink-2">
          Reads the grades already in Moodle (read-only) and keeps them as history: the timeline and overview show them as “Imported (Moodle)”. They are
          never published or sent back. Safe to run again.
          {!hasMoodleAccess && " No admin has connected Moodle access yet — connect yours in Admin → Moodle connection."}
        </p>
        <MoodleHistoryButton courseId={course.id} disabled={course.status === "archived" || !hasMoodleAccess} action={importMoodleHistoryAction} />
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
