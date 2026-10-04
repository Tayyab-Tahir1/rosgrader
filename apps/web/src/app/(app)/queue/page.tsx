import { and, eq, inArray } from "drizzle-orm";
import { ChevronRight, Inbox } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/shell/AppShell";
import { PastGradings } from "@/components/history/PastGradings";
import { EmptyState } from "@/components/shell/EmptyState";
import { actorOf, requireUser } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { allocations, gradeDrafts, grades } from "@/lib/db/schema";
import { importedDoneKeys } from "@/lib/history/responses/imported-done";
import { myPastGradings } from "@/lib/history/responses/visible";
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
  const past = myPastGradings(db, actorOf(user)).map((g) => ({ ...g, when: shortDateTime(g.gradedAt) }));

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
      <div id="history" className="bg-surface">
        <PastGradings items={past} showStudent heading="History · My past grading" />
      </div>
    </>
  );
}
