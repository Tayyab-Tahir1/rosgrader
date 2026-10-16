import { History } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { ScoreStrip } from "@/components/history/charts/ScoreStrip";
import { TaskBars } from "@/components/history/charts/TaskBars";
import { TaskHistograms } from "@/components/history/charts/TaskHistograms";
import { WeeklyActivity } from "@/components/history/charts/WeeklyActivity";
import { HistoryKpis } from "@/components/history/HistorySummary";
import { HistoryTable } from "@/components/history/HistoryTable";
import { historyHref, parseHistoryParams } from "@/components/history/params";
import { PageHeader } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/shell/EmptyState";
import { actorOf, requireUser } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { pastGradingDetails, reviewableKeys } from "@/lib/history/responses/details";
import { pastGradingSummary } from "@/lib/history/responses/past-summary";
import { courseLabel, currentCourse } from "../../_lib/context";
import { shortDateTime } from "../../_lib/view";

export const metadata: Metadata = { title: "Past grading" };

const SOURCES_TEXT = "grades saved in the app, gradings imported from the responses sheets, and students marked Done in the grading workbook";

/**
 * Every past grading the viewer may see (S27b, S46): graders their own; admins their own or, with scope=all, everyone's.
 * The scope is decided here from the role and enforced again by the data helper. KPIs and four charts sit above the
 * table; a row opens in place with what the student was told when the viewer may read it (their own; admins any),
 * and links to the review page only when it would open.
 */
export default async function PastGradingPage({ searchParams }: PageProps<"/queue/history">) {
  const user = await requireUser();
  const course = await currentCourse();
  const isAdmin = user.role === "admin";
  const params = parseHistoryParams(await searchParams, { isAdmin });
  if (!course) {
    return (
      <>
        <PageHeader title="Past grading" description="Your gradings, per task and per student." />
        <EmptyState icon={History} title="No course added yet">
          Past grading appears here once an admin adds the course from Moodle.
        </EmptyState>
      </>
    );
  }
  const db = getDb();
  const actor = actorOf(user);
  const s = pastGradingSummary(db, actor, {
    scope: params.scope,
    courseId: course.id,
    taskId: params.taskId,
    status: params.status,
    source: params.source,
    search: params.search,
    sort: params.sort,
    dir: params.dir,
    page: params.page,
  });
  const whose = params.scope === "all" ? "Every grader's" : "Your";
  // the latest grading per student and task, as on My queue; the table also lists earlier ones, marked
  const latest = s.tasks.reduce((n, t) => n + t.count, 0);
  const rows = s.rows.items;
  // details only for rows the viewer may read; links only where the review page opens
  const details = pastGradingDetails(db, actor, rows.map((r) => r.key));
  const reviewable = reviewableKeys(db, actor, rows);
  const items = rows.map((r) => ({
    ...r,
    whenText: shortDateTime(r.gradedAt),
    href: reviewable.has(`${r.taskId}:${r.studentId}`) ? `/review/${r.taskId}/${r.studentId}?view=1` : null,
    detail: details.get(r.key) ?? null,
  }));
  const header = (
    <PageHeader
      title="Past grading"
      description={`${whose} gradings in ${courseLabel(course)}: ${latest} (the latest per student and task) in ${s.totals.tasks} ${s.totals.tasks === 1 ? "task" : "tasks"}, from ${SOURCES_TEXT}. Open a row for what the student was told.`}
    />
  );
  if (s.totals.gradings === 0) {
    return (
      <>
        {header}
        <EmptyState icon={History} title="No past grading yet">
          Gradings appear here as they are saved in the app, and when an admin imports a responses sheet or the grading workbook.
          {isAdmin && params.scope === "mine" && (
            <>
              {" "}
              <Link href={historyHref(params, { scope: "all" })} className="text-accent hover:underline">
                See every grader&apos;s
              </Link>
            </>
          )}
        </EmptyState>
      </>
    );
  }
  return (
    <>
      {header}
      <div className="grid gap-px border-b border-rule bg-rule" data-testid="history-overview">
        <HistoryKpis totals={s.totals} tasks={s.tasks} latestText={s.totals.latest ? shortDateTime(s.totals.latest) : "n/a"} />
        <section aria-label="Charts" className="grid grid-cols-1 gap-px lg:grid-cols-2">
          <TaskBars tasks={s.tasks} />
          <ScoreStrip tasks={s.tasks} mixedScales={s.totals.mixedScales} />
          <TaskHistograms tasks={s.tasks} />
          <WeeklyActivity weeks={s.weeks.weeks} truncated={s.weeks.truncated} />
        </section>
      </div>
      <HistoryTable
        items={items}
        total={s.rows.total}
        page={s.rows.page}
        pageSize={s.rows.pageSize}
        params={{ ...params, page: s.rows.page }}
        isAdmin={isAdmin}
        tasks={s.tasks.map((t) => ({ taskId: t.taskId, taskTitle: t.taskTitle }))}
      />
    </>
  );
}
