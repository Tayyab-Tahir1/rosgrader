import { History } from "lucide-react";
import type { Metadata } from "next";
import { HistoryTable } from "@/components/history/HistoryTable";
import { parseHistoryParams } from "@/components/history/params";
import { PageHeader } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/shell/EmptyState";
import { actorOf, requireUser } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { pastGradingSummary } from "@/lib/history/responses/past-summary";
import { courseLabel, currentCourse } from "../../_lib/context";
import { shortDateTime } from "../../_lib/view";

export const metadata: Metadata = { title: "Past grading" };

/**
 * Every past grading the viewer may see (S27b): graders their own; admins their own or, with scope=all, everyone's.
 * The scope is decided here from the role and enforced again by the data helper.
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
  const s = pastGradingSummary(getDb(), actorOf(user), {
    scope: params.scope,
    courseId: course.id,
    taskId: params.taskId,
    search: params.search,
    sort: params.sort,
    dir: params.dir,
    page: params.page,
  });
  const whose = params.scope === "all" ? "Every grader's" : "Your";
  return (
    <>
      <PageHeader
        title="Past grading"
        description={`${whose} imported gradings in ${courseLabel(course)}: ${s.totals.gradings} in ${s.totals.tasks} ${s.totals.tasks === 1 ? "task" : "tasks"}. Open a student for the answers and comments.`}
      />
      <HistoryTable
        items={s.rows.items}
        total={s.rows.total}
        page={s.rows.page}
        pageSize={s.rows.pageSize}
        params={{ ...params, page: s.rows.page }}
        isAdmin={isAdmin}
        tasks={s.tasks.map((t) => ({ taskId: t.taskId, taskTitle: t.taskTitle }))}
        when={shortDateTime}
      />
    </>
  );
}
