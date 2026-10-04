import { CalendarPlus, CircleCheckBig, Diff, FileUp, Gavel, History, MessageSquareText, ScrollText, UserCheck, UserMinus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/shell/AppShell";
import { StatusChip } from "@/components/status/StatusChip";
import { describeEvent, studentTimeline, type TimelineEvent } from "@/lib/allocation/timeline";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { formatDelta, formatPoints } from "@/lib/grades/score";
import { notFoundOn, taskIdParam } from "../../../_lib/context";
import { relative, shortDate, shortDateTime } from "../../../_lib/view";

export const metadata: Metadata = { title: "Student" };

function EventLine({ e }: { e: TimelineEvent }) {
  switch (e.kind) {
    case "submitted":
      return (
        <>
          <FileUp className="size-4 text-submitted" aria-hidden />
          <span>
            Submitted {e.status === "draft" ? "(draft)" : ""}
            {e.late && <StatusChip status="late" className="ml-1.5" />}
            {e.extensionUntil && <StatusChip status="extension" label={`Ext. until ${shortDate(e.extensionUntil)}`} className="ml-1.5" />}
          </span>
        </>
      );
    case "assigned":
      return (
        <>
          <UserCheck className="size-4 text-ink-3" aria-hidden />
          <span>
            Assigned to <strong className="font-medium">{e.grader}</strong>
            {e.by && <span className="text-ink-3"> by {e.by}</span>}
            {e.rotationConfirmed && <span className="text-rotation"> · graded-before confirmed</span>}
          </span>
        </>
      );
    case "dropped":
      return (
        <>
          <UserMinus className="size-4 text-warn" aria-hidden />
          <span className={e.resolved ? undefined : "text-warn"}>
            Dropped by <strong className="font-medium">{e.grader}</strong>
            {e.reason && ` · ${e.reason}`}
            {e.resolved ? (
              <span className="text-ink-3"> · reassigned to {e.resolved.to ?? "—"} {shortDateTime(e.resolved.at)}</span>
            ) : (
              " — needs reassignment"
            )}
          </span>
        </>
      );
    case "graded":
      return (
        <>
          <CircleCheckBig className="size-4 text-graded" aria-hidden />
          <span>
            Graded by <strong className="font-medium">{e.grader}</strong> · rubric {formatPoints(e.points)} pts
          </span>
        </>
      );
    case "mark":
      return (
        <>
          {e.done ? <CircleCheckBig className="size-4 text-graded" aria-hidden /> : <MessageSquareText className="size-4 text-ink-3" aria-hidden />}
          <span>{describeEvent(e)}</span>
        </>
      );
    case "imported_grade":
      return (
        <>
          <History className="size-4 text-ink-3" aria-hidden />
          <span>{describeEvent(e)}</span>
        </>
      );
    case "sheet_grading":
      return (
        <>
          <History className="size-4 text-ink-3" aria-hidden />
          <span data-testid="sheet-grading-event">
            {describeEvent(e)}
            {e.commentStudent && <span className="block text-xs text-ink-2">To the student: “{e.commentStudent}”</span>}
            {e.commentTeachers && <span className="block text-xs text-ink-3">To the teachers: “{e.commentTeachers}”</span>}
          </span>
        </>
      );
    case "adjustment":
      return (
        <>
          <Diff className="size-4 text-accent" aria-hidden />
          <span>
            {e.system ? "Automatic late penalty" : "Adjustment"} <span className="font-mono">{formatDelta(e.points)}</span> · {e.reason}
          </span>
        </>
      );
    case "override":
      return (
        <>
          <Gavel className="size-4 text-accent" aria-hidden />
          <span>
            Final score override <span className="font-mono">{formatPoints(e.value)}</span> · {e.reason}
          </span>
        </>
      );
  }
}

export default async function StudentPage({ params }: PageProps<"/admin/students/[id]">) {
  const admin = await requireAdmin();
  const id = taskIdParam((await params).id);
  let tl;
  try {
    tl = studentTimeline(getDb(), actorOf(admin), id);
  } catch (error) {
    notFoundOn(error);
  }
  return (
    <>
      <PageHeader
        title={tl.student.name}
        description={
          <>
            <span className="font-mono">{tl.student.code ?? "no code"}</span>
            {tl.student.email && ` · ${tl.student.email}`}
            {tl.student.codeConflict && <span className="text-warn"> · {tl.student.codeConflict}</span>}
          </>
        }
      />
      <ol className="grid gap-px bg-rule" aria-label="Timeline per task">
        {tl.tasks.map((t) => (
          <li key={t.taskId} className="bg-surface px-5 py-4" data-testid="timeline-task">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-[0.9375rem] font-semibold">
                {t.title} <span className="text-xs font-normal text-ink-3">{t.courseName}</span>
              </h2>
              <span className="flex items-center gap-3 text-xs text-ink-2">
                {t.dueAt && <span>due {shortDateTime(t.dueAt)}</span>}
                {t.currentGrader && <span>grader {t.currentGrader}</span>}
                {t.score && (
                  <span className="font-mono">
                    final {formatPoints(t.score.final)}
                    {t.score.overridden && <span className="text-ink-3"> (computed {formatPoints(t.score.computed)})</span>}
                  </span>
                )}
                <Link href={`/review/${t.taskId}/${tl.student.id}?view=1`} className="text-accent hover:underline">
                  Open
                </Link>
              </span>
            </div>
            {t.openDrop && (
              <p className="mt-2 inline-flex items-center gap-1.5 rounded-[var(--p-radius-1)] bg-warn-bg px-2 py-1 text-xs text-warn" data-testid="timeline-drop">
                <UserMinus className="size-3.5" aria-hidden /> Dropped by {t.openDrop.grader} · {relative(t.openDrop.at)}
                {t.openDrop.reason && ` · ${t.openDrop.reason}`} — needs reassignment ·{" "}
                <Link href={`/admin/tasks/${t.taskId}/allocation`} className="font-medium underline">
                  reassign
                </Link>
              </p>
            )}
            {t.events.length === 0 ? (
              <p className="mt-2 flex items-center gap-1.5 text-[0.8125rem] text-ink-3">
                <CalendarPlus className="size-4" aria-hidden /> Nothing submitted yet
              </p>
            ) : (
              <ul className="mt-2 grid gap-1.5 border-l border-rule pl-4">
                {t.events.map((e, i) => (
                  <li key={i} className="flex items-center gap-2 text-[0.8125rem]">
                    <span className="w-24 shrink-0 font-mono text-xs text-ink-3">{shortDateTime(e.at)}</span>
                    <EventLine e={e} />
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ol>
      {tl.audit.length > 0 && (
        <section className="px-5 py-4" aria-labelledby="audit-title">
          <h2 id="audit-title" className="flex items-center gap-1.5 text-sm font-semibold">
            <ScrollText className="size-4 text-ink-3" aria-hidden /> Audit entries
          </h2>
          <ul className="mt-2 grid gap-1 text-xs">
            {tl.audit.map((a, i) => (
              <li key={i} className="flex gap-3">
                <span className="w-24 font-mono text-ink-3">{shortDateTime(a.at)}</span>
                <span className="font-mono">{a.action}</span>
                <span className="text-ink-2">{a.actor ?? "system"}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
