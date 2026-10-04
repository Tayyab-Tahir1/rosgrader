import { ArrowDownUp, ClipboardList, Download, FileSpreadsheet, History } from "lucide-react";
import { and, asc, eq, isNull } from "drizzle-orm";
import Link from "next/link";
import type { Metadata } from "next";
import { GraderLinks } from "@/components/admin/GraderLinks";
import { ImportExportTabs } from "@/components/history/ImportExportTabs";
import { ResponsesImport } from "@/components/admin/ResponsesImport";
import { WorkbookImport } from "@/components/admin/WorkbookImport";
import { PageHeader } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/shell/EmptyState";
import { Button } from "@/components/ui/button";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { tasks } from "@/lib/db/schema";
import { linkTargets, listGraderLinks } from "@/lib/history/responses/links";
import { listLinkSuggestions } from "@/lib/history/responses/suggestions";
import { syncAttention } from "@/lib/history/responses/status";
import { serviceAccess } from "@/lib/moodle/access/service";
import { courseLabel, currentCourse } from "../../_lib/context";
import { importMoodleHistoryAction, linkGraderEmailAction, removeGraderLinkAction, resolveLinkSuggestionAction } from "./actions";
import { MoodleHistoryButton } from "./MoodleHistoryButton";

export const metadata: Metadata = { title: "Import/Export" };

export default async function ImportExportPage() {
  const admin = await requireAdmin();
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
  const db = getDb();
  const hasMoodleAccess = serviceAccess(db, course.id) !== null;
  const courseTasks = db
    .select({ id: tasks.id, title: tasks.title })
    .from(tasks)
    .where(and(eq(tasks.courseId, course.id), isNull(tasks.removedAt)))
    .orderBy(asc(tasks.sortOrder), asc(tasks.id))
    .all();
  const attention = syncAttention(db, course.id);
  const unmatchedTotal = attention.reduce((n, t) => n + t.unmatched, 0);
  return (
    <>
      <PageHeader title="Import/Export" description={`${courseLabel(course)} · import the grading workbook once (dry run first), export it in the same layout.`} />
      <ImportExportTabs active="import-export" />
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
      <section className="grid gap-3 border-b border-rule bg-surface px-5 py-5" aria-labelledby="responses-title">
        <h2 id="responses-title" className="flex items-center gap-2 text-sm font-semibold">
          <ClipboardList className="size-4 text-ink-3" aria-hidden /> Import a responses sheet (.xlsx)
          {unmatchedTotal > 0 && (
            <span className="rounded-full bg-warn-bg px-2 py-0.5 font-mono text-xs text-warn" data-testid="responses-unmatched-badge" title="Rows the linked sheets could not match">
              {unmatchedTotal} unmatched
            </span>
          )}
        </h2>
        <p className="max-w-[72ch] text-[0.8125rem] text-ink-2">
          Past grading from a Google Forms responses sheet (the “Form responses 1” and “Numeric” tabs), kept as history labelled “Imported (responses
          sheet)”. Tasks with a linked sheet sync on their own every night; use this when the sheet cannot be linked. Students are matched by their
          code only; unmatched rows are listed, never guessed. {course.status === "archived" && "This course is archived — import is disabled."}
        </p>
        {attention.length > 0 && (
          <ul className="grid gap-1 text-[0.8125rem]" aria-label="Linked sheets that need attention">
            {attention.map((t) => (
              <li key={t.taskId}>
                <Link href={`/admin/tasks/${t.taskId}/settings#past-grading`} className="underline underline-offset-2">
                  {t.taskTitle}
                </Link>
                <span className="text-ink-3"> · {t.ok ? `${t.unmatched} unmatched rows` : "last sync failed"}</span>
              </li>
            ))}
          </ul>
        )}
        <ResponsesImport
          disabled={course.status === "archived" || courseTasks.length === 0}
          tasks={courseTasks}
          targets={linkTargets(db, course.id)}
          link={linkGraderEmailAction}
        />
        <h3 className="mt-2 text-[0.8125rem] font-semibold">Grader email links</h3>
        <p className="max-w-[72ch] text-xs text-ink-2">
          A sheet email linked to a person counts as theirs in every upload and sync. A link to a name that has not joined moves to them when they
          accept the invite.
        </p>
        <GraderLinks
          links={listGraderLinks(db, actorOf(admin))}
          suggestions={listLinkSuggestions(db, actorOf(admin))}
          remove={removeGraderLinkAction}
          resolve={resolveLinkSuggestionAction}
          disabled={false}
        />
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
