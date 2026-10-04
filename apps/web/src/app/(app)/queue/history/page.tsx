import { History } from "lucide-react";
import type { Metadata } from "next";
import { HistoryTable } from "@/components/history/HistoryTable";
import { parseHistoryParams } from "@/components/history/params";
import { PageHeader } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/shell/EmptyState";
import { actorOf, requireUser } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { pastGradingDetails, reviewableKeys } from "@/lib/history/responses/details";
import { pastGradingSummary } from "@/lib/history/responses/past-summary";
import { courseLabel, currentCourse } from "../../_lib/context";
import { shortDateTime } from "../../_lib/view";

export const metadata: Metadata = { title: "Past grading" };

/**
 * Every past grading the viewer may see (S27b): graders their own; admins their own or, with scope=all, everyone's.
 * The scope is decided here from the role and enforced again by the data helper; a row opens in place with its answers
 * and comment when the viewer may read them (their own; admins any), and links to the review page only when it would open.
 */
export default async function PastGradingPage({ searchParams }: PageProps<"/queue/history">) {
  const user = await requireUser();
  const course = await currentCourse();
  const isAdmin = user.role === "admin";
  const params = parseHistoryParams(await searchParams, { isAdmin });
  if (!course) {
    return (
      <>
        <PageHeader title="Past grading" description="Your imported gradings, per student." />
        <EmptyState icon={History} title="No course added yet">
          Past grading appears here once an admin adds the course and imports its responses sheets.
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
    search: params.search,
    sort: params.sort,
    dir: params.dir,
    page: params.page,
  });
  const whose = params.scope === "all" ? "Every grader's" : "Your";
  // the latest grading per student and task, as on My queue; the table also lists earlier ones, marked
  const latest = s.tasks.reduce((n, t) => n + t.count, 0);
  const rows = s.rows.items;
  // details (answers, comment to the student) only for rows the viewer may read; links only where the review page opens
  const details = pastGradingDetails(db, actor, rows.map((r) => r.id));
  const reviewable = reviewableKeys(db, actor, rows);
  const items = rows.map((r) => ({
    ...r,
    whenText: shortDateTime(r.gradedAt),
    href: reviewable.has(`${r.taskId}:${r.studentId}`) ? `/review/${r.taskId}/${r.studentId}?view=1` : null,
    detail: details.get(r.id) ?? null,
  }));
  return (
    <>
      <PageHeader
        title="Past grading"
        description={`${whose} imported gradings in ${courseLabel(course)}: ${latest} (the latest per student and task) in ${s.totals.tasks} ${s.totals.tasks === 1 ? "task" : "tasks"}; earlier ones are marked. Open a row for its answers and comment.`}
      />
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
