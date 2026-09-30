import { and, eq } from "drizzle-orm";
import { ArrowLeft, History, Lock, UserMinus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/shell/EmptyState";
import { Button } from "@/components/ui/button";
import { assertStudentAccess, loadTask } from "@/lib/allocation/access";
import { priorGradings } from "@/lib/allocation/rotation";
import { actorOf, requireUser } from "@/lib/auth/server";
import { AccessDeniedError } from "@/lib/auth/types";
import { getDb } from "@/lib/db/db";
import { allocations, grades, students } from "@/lib/db/schema";
import { ScoreBreakdown } from "@/components/grades/ScoreBreakdown";
import { loadScores, scoreKey } from "@/lib/grades/repo";
import { formatPoints } from "@/lib/grades/score";
import { notFoundOn, taskIdParam } from "../../../_lib/context";
import { scoreView, shortDate } from "../../../_lib/view";
import { confirmRotationAction } from "../../../queue/[task]/actions";

export const metadata: Metadata = { title: "Review" };

export default async function ReviewPage({ params, searchParams }: PageProps<"/review/[task]/[student]">) {
  const user = await requireUser();
  const p = await params;
  const taskId = taskIdParam(p.task);
  const studentId = taskIdParam(p.student);
  const viewOnly = (await searchParams).view === "1";
  const db = getDb();
  let task;
  try {
    task = loadTask(db, taskId);
  } catch (error) {
    notFoundOn(error);
  }
  let access;
  try {
    access = assertStudentAccess(db, actorOf(user), taskId, studentId);
  } catch (error) {
    if (!(error instanceof AccessDeniedError)) throw error;
    return (
      <EmptyState icon={Lock} title="This student is not allocated to you" level={1} action={<Button asChild variant="outline" size="sm"><Link href={`/queue/${taskId}`}>Back to my queue</Link></Button>}>
        Graders see only the students assigned to them. Ask an admin if you think this is wrong.
      </EmptyState>
    );
  }
  const student = db.select().from(students).where(eq(students.id, studentId)).get();
  if (!student) notFound();
  const alloc = db.select().from(allocations).where(and(eq(allocations.taskId, taskId), eq(allocations.studentId, studentId))).get();
  const graded = db.select({ id: grades.id }).from(grades).where(and(eq(grades.taskId, taskId), eq(grades.studentId, studentId), eq(grades.isCurrent, true))).get();
  const score = loadScores(db, [taskId]).get(scoreKey(taskId, studentId)) ?? null;
  const mine = (priorGradings(db, taskId, [studentId]).get(studentId) ?? []).filter((g) => g.graderId === user.id);

  // Rotation: ask before the workspace loads and before any analysis runs (PLAN §3) — whoever holds the student,
  // admins included. Archived courses are read-only, so there is nothing to confirm.
  const ownAllocation = alloc?.graderId === user.id;
  if (ownAllocation && mine.length > 0 && !alloc?.overrideConfirmed && !graded && !viewOnly && task.courseStatus !== "archived") {
    return (
      <div className="mx-auto max-w-xl px-5 py-10" data-testid="rotation-interstitial">
        <h1 className="flex items-center gap-2 text-xl font-semibold">
          <History className="size-5 text-rotation" aria-hidden /> You graded {student!.fullName} before
        </h1>
        <p className="mt-2 text-[0.8125rem] text-ink-2">
          Nothing has been loaded or analysed yet. Graders rotate so every student gets fresh eyes — you can still grade {student!.fullName}, or go
          back and drop them so an admin reassigns them.
        </p>
        <ul className="mt-4 grid gap-1">
          {mine.map((m) => (
            <li key={m.taskId} className="flex justify-between rounded-[var(--p-radius-1)] border-l-4 border-rotation-bar bg-rotation-row px-3 py-2 text-[0.8125rem]">
              <span className="font-medium">{m.taskTitle}</span>
              <span className="font-mono text-xs text-ink-2">
                {formatPoints(m.points)} pts · {m.gradedAt ? shortDate(m.gradedAt) : "—"}
              </span>
            </li>
          ))}
        </ul>
        <form action={confirmRotationAction} className="mt-5 flex gap-2">
          <input type="hidden" name="taskId" value={taskId} />
          <input type="hidden" name="studentId" value={studentId} />
          <Button type="submit">Open anyway</Button>
          <Button asChild variant="outline">
            <Link href={`/queue/${taskId}`}>
              <UserMinus aria-hidden /> Back to queue
            </Link>
          </Button>
        </form>
      </div>
    );
  }

  return (
    <>
      <PageHeader
        title={`${student!.fullName} · ${task.title}`}
        description={
          <>
            <span className="font-mono">{student!.code ?? "no code"}</span> ·{" "}
            {access.via === "history" ? "your earlier grade (read-only)" : access.via === "admin" && alloc?.graderId !== user.id ? "admin view" : "allocated to you"}
          </>
        }
        actions={
          <Button asChild variant="outline" size="sm">
            <Link href={`/queue/${taskId}`}>
              <ArrowLeft aria-hidden /> Queue
            </Link>
          </Button>
        }
      />
      {score && (score.adjustments.length > 0 || score.override || score.rubricScore !== null) && (
        <section aria-labelledby="points-title" className="mx-5 mt-4 max-w-lg rounded-[var(--panel-radius)] border border-rule bg-surface p-4">
          <h2 id="points-title" className="mb-2 text-sm font-semibold">
            Points
          </h2>
          <ScoreBreakdown score={scoreView(score)} />
        </section>
      )}
      <EmptyState icon={History} title="Review workspace">
        The grading workspace (code viewer, checker report and the shared grading sheet) opens here.
      </EmptyState>
    </>
  );
}
