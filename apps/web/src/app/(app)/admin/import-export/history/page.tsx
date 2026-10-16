import { ArrowRight, History } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { GraderBreakdown, HistorySummary } from "@/components/history/HistorySummary";
import { ImportExportTabs } from "@/components/history/ImportExportTabs";
import { PageHeader } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/shell/EmptyState";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { pastGradingSummary } from "@/lib/history/responses/past-summary";
import { courseLabel, currentCourse } from "../../../_lib/context";
import { shortDateTime } from "../../../_lib/view";

export const metadata: Metadata = { title: "Past grading" };

/** Admins: every grader's past grading in the course (app grades, imported sheets, workbook marks), per task and per grader (S27b, S46). */
export default async function AdminPastGradingPage() {
  const admin = await requireAdmin();
  const course = await currentCourse();
  const header = <PageHeader title="Import/Export" description="The past grading of every grader, per task and per grader: grades saved in the app, imported responses sheets and grading-workbook Done marks." />;
  if (!course) {
    return (
      <>
        {header}
        <ImportExportTabs active="history" />
        <EmptyState icon={History} title="No course added yet">
          Add the course from Moodle first; its gradings are summarised here as they are saved or imported.
        </EmptyState>
      </>
    );
  }
  const s = pastGradingSummary(getDb(), actorOf(admin), { scope: "all", courseId: course.id, pageSize: 1 });
  return (
    <>
      {header}
      <ImportExportTabs active="history" />
      {s.totals.gradings === 0 ? (
        <EmptyState icon={History} title="No past grading yet">
          Gradings appear here once graders save them in the app, or once a responses sheet or the grading workbook is imported under Import &amp; export.
        </EmptyState>
      ) : (
        <section aria-labelledby="past-title" className="bg-surface" data-testid="admin-history">
          <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1 px-5 pt-6 pb-3">
            <div>
              <h2 id="past-title" className="text-[0.9375rem] font-semibold">
                Past grading · {courseLabel(course)}
              </h2>
              <p className="text-xs text-ink-3">All graders: the app, the imported responses sheets and the grading workbook. Numbers use each student&apos;s latest grading per task.</p>
            </div>
            <Link href="/queue/history?scope=all" className="group inline-flex items-center gap-1 text-[0.8125rem] font-medium text-accent hover:underline">
              View all past grading
              <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" aria-hidden />
            </Link>
          </div>
          <div className="grid gap-px border-y border-rule bg-rule">
            <HistorySummary
              totals={s.totals}
              tasks={s.tasks}
              latestText={s.totals.latest ? shortDateTime(s.totals.latest) : "—"}
              taskHref={(id) => `/queue/history?scope=all&task=${id}`}
              taskLinkLabel="See the gradings"
            />
            {s.byGrader && <GraderBreakdown byGrader={s.byGrader} unmatched={s.unmatched} />}
          </div>
        </section>
      )}
    </>
  );
}
