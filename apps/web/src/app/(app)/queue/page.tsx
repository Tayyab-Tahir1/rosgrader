import { and, eq, inArray } from "drizzle-orm";
import { ArrowRight, ChevronRight, Inbox } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/shell/AppShell";
import { HistorySummary } from "@/components/history/HistorySummary";
import { EmptyState } from "@/components/shell/EmptyState";
import { actorOf, requireUser } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { allocations, gradeDrafts, grades } from "@/lib/db/schema";
import { importedDoneKeys } from "@/lib/history/responses/imported-done";
import { pastGradingSummary } from "@/lib/history/responses/past-summary";
import { courseLabel, courseTasks, currentCourse } from "../_lib/context";
import { shortDateTime } from "../_lib/view";

export const metadata: Metadata = { title: "My queue" };

/** Landing page: the viewer's work per task of the current course, most urgent first. */
export default async function QueuePage() {
  const user = await requireUser();
  const course = await currentCourse();
  const tasks = course ? courseTasks(course.id) : [];
  const db = getDb();
  const ids = tasks.map((t) => t.id);
  const mine = ids.length
    ? db
        .select({ taskId: allocations.taskId, studentId: allocations.studentId, openedAt: allocations.openedAt })
        .from(allocations)
        .where(and(eq(allocations.graderId, user.id), inArray(allocations.taskId, ids)))
        .all()
    : [];
  // an app grade, or (S27) an imported responses-sheet grading not followed by a resubmission
  const done = new Set([
    ...(ids.length
      ? db
          .select({ taskId: grades.taskId, studentId: grades.studentId })
          .from(grades)
          .where(and(eq(grades.isCurrent, true), inArray(grades.taskId, ids)))
          .all()
          .map((g) => `${g.taskId}:${g.studentId}`)
      : []),
    ...importedDoneKeys(db, ids),
  ]);
  const drafts = new Set(
    ids.length
      ? db
          .select({ taskId: gradeDrafts.taskId, studentId: gradeDrafts.studentId })
          .from(gradeDrafts)
          .where(and(eq(gradeDrafts.graderId, user.id), inArray(gradeDrafts.taskId, ids)))
          .all()
          .map((d) => `${d.taskId}:${d.studentId}`)
      : [],
  );
  const cards = tasks
    .map((t) => {
      const list = mine.filter((a) => a.taskId === t.id);
      const graded = list.filter((a) => done.has(`${t.id}:${a.studentId}`)).length;
      const started = list.filter((a) => !done.has(`${t.id}:${a.studentId}`) && (a.openedAt || drafts.has(`${t.id}:${a.studentId}`))).length;
      return { task: t, total: list.length, graded, started, todo: list.length - graded - started };
    })
    .filter((c) => c.total > 0);
  // my past grading as a summary (S27b; S46: app grades, imported sheets and workbook marks); the full list is /queue/history
  const history = course ? pastGradingSummary(db, actorOf(user), { scope: "mine", courseId: course.id, pageSize: 1 }) : null;

  return (
    <>
      <PageHeader
        title="My queue"
        description={course ? `${user.fullName}'s students in ${courseLabel(course)}, per task.` : `Students assigned to ${user.fullName}.`}
      />
      {cards.length === 0 ? (
        <EmptyState icon={Inbox} title="Nothing to grade yet">
          Students appear here once an admin adds the course from Moodle and distributes a task&apos;s submissions.
        </EmptyState>
      ) : (
        <ul className="grid gap-px border-b border-rule bg-rule sm:grid-cols-2 xl:grid-cols-3" aria-label="Tasks with students assigned to you">
          {cards.map((c) => (
            <li key={c.task.id} className="bg-surface">
              <Link href={`/queue/${c.task.id}`} className="group flex h-full flex-col gap-2 px-5 py-4 transition-colors hover:bg-sunken/60" data-testid="queue-task-card">
                <span className="flex items-baseline justify-between">
                  <span className="text-[0.9375rem] font-semibold">{c.task.title}</span>
                  <span className="text-xs text-ink-3">{c.task.dueAt ? `due ${shortDateTime(c.task.dueAt)}` : ""}</span>
                </span>
                <span className="flex h-1.5 bg-sunken" aria-hidden>
                  <span className="bg-graded" style={{ width: `${(c.graded / c.total) * 100}%` }} />
                  <span className="bg-in-progress/60" style={{ width: `${(c.started / c.total) * 100}%` }} />
                </span>
                <span className="flex items-center justify-between font-mono text-xs text-ink-2 tabular-nums">
                  <span>
                    {c.graded}/{c.total} graded · {c.todo} to do{c.started > 0 && ` · ${c.started} in progress`}
                  </span>
                  <ChevronRight className="size-4 text-ink-3 transition-transform group-hover:translate-x-0.5" aria-hidden />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {history && history.totals.gradings > 0 && (
        <section id="history" aria-labelledby="history-title" className="border-b border-rule bg-surface" data-testid="my-history">
          <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1 px-5 pt-6 pb-3">
            <div>
              <h2 id="history-title" className="text-[0.9375rem] font-semibold">
                History · My past grading
              </h2>
              <p className="text-xs text-ink-3">
                Your grades in the app, imported responses sheets and grading-workbook Done marks, counting the latest grading per student and task. Charts, comments and every grading are
                under View all past grading.
              </p>
            </div>
            <Link href="/queue/history" className="group inline-flex items-center gap-1 text-[0.8125rem] font-medium text-accent hover:underline">
              View all past grading
              <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" aria-hidden />
            </Link>
          </div>
          <div className="border-t border-rule">
            <HistorySummary
              totals={history.totals}
              tasks={history.tasks}
              latestText={history.totals.latest ? shortDateTime(history.totals.latest) : "—"}
              taskHref={(id) => `/queue/history?task=${id}`}
              taskLinkLabel="See the gradings"
            />
          </div>
        </section>
      )}
    </>
  );
}
