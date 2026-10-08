import { CalendarClock } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AllocationBoard, GraderLoads } from "@/components/allocation/AllocationBoard";
import { DistributeButton } from "@/components/allocation/DistributeButton";
import { RemindGradersButton } from "@/components/allocation/RemindGradersButton";
import { PageHeader } from "@/components/shell/AppShell";
import { type Board, loadBoard } from "@/lib/allocation/board";
import { BUSY_AFTER, busyGraders, expectedSubmissions, holdsBack } from "@/lib/allocation/auto";
import type { DistributionKind } from "@/lib/db/schema";
import { unjoinedHistory } from "@/lib/allocation/rotation";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { notFoundOn, taskIdParam } from "../../../../_lib/context";
import { relative, shortDate, shortDateTime } from "../../../../_lib/view";
import { graderViews, rotationOf } from "../_lib/board-view";
import { TaskTabs } from "../TaskTabs";
import { applyAction, previewAction, reassignAction, remindGradersAction } from "./actions";

export const metadata: Metadata = { title: "Allocation" };

const RUN_LABEL: Record<DistributionKind, string> = { distribute: "distribute", distribute_new: "distribute new", rebalance: "rebalance", even_out: "evening-out" };

/** S38: what automatic distribution holds back before the deadline, for the banner. */
function holdBackView(board: Board, taskId: number, waiting: number) {
  // the same total the planner caps on: the usual number, or this task's own count once that is higher
  const expected = Math.max(expectedSubmissions(getDb(), taskId), board.counts.allocated + waiting);
  const n = Math.max(1, board.graders.length);
  const low = Math.floor(expected / n);
  const busy = busyGraders(getDb(), taskId, new Date());
  const names = board.graders.filter((g) => busy.has(g.id)).map((g) => g.name);
  if (names.length === 0 && waiting === 0) return null;
  return { expected, share: expected % n === 0 ? `${low} each` : `${low} or ${low + 1} each`, busy: names };
}

export default async function AllocationPage({ params }: PageProps<"/admin/tasks/[task]/allocation">) {
  const admin = await requireAdmin();
  const taskId = taskIdParam((await params).task);
  let board;
  try {
    board = loadBoard(getDb(), actorOf(admin), taskId);
  } catch (error) {
    notFoundOn(error);
  }
  const readOnly = board.task.archived || board.task.removed;
  const graders = graderViews(board, admin.id);
  const dropped = board.pool.filter((p) => p.kind !== "new").length;
  const fresh = board.pool.length - dropped;
  const unjoined = unjoinedHistory(getDb(), board.task.courseId, board.pool.map((p) => p.studentId));
  const hold = board.autoDistribute && !readOnly && holdsBack(board.task, new Date()) ? holdBackView(board, taskId, fresh) : null;

  return (
    <>
      <PageHeader
        title={`Allocation · ${board.task.title}`}
        description={
          <>
            {board.counts.allocated} assigned · {board.graders.reduce((n, g) => n + g.graded, 0)} graded · {board.pool.length} in the pool ·{" "}
            {board.counts.waiting_extension} on extension · {board.counts.draft} drafts · {board.counts.not_submitted} not submitted.
            {board.lastRun &&
              ` Last ${RUN_LABEL[board.lastRun.kind]} ${board.lastRun.automatic ? "made automatically" : `by ${board.lastRun.by}`}, ${shortDateTime(board.lastRun.at)}.`}
            {readOnly && " Read-only: the course is archived or the assignment was removed from Moodle."}
          </>
        }
        actions={
          !readOnly && (
            <>
              {!board.distributed ? (
                <DistributeButton taskId={taskId} kind="distribute" count={fresh} previewAction={previewAction} applyAction={applyAction} />
              ) : (
                <DistributeButton taskId={taskId} kind="distribute_new" count={fresh} previewAction={previewAction} applyAction={applyAction} />
              )}
              <DistributeButton taskId={taskId} kind="rebalance" count={dropped} previewAction={previewAction} applyAction={applyAction} variant="outline" />
              {board.distributed && <RemindGradersButton taskId={taskId} action={remindGradersAction} />}
            </>
          )
        }
      />
      <TaskTabs taskId={taskId} active="allocation" />
      {!readOnly && board.autoDistribute && (
        <p role="status" data-testid="auto-on" className="mx-5 mt-3 rounded-[var(--panel-radius)] border border-accent/30 bg-accent-soft px-3 py-2 text-[0.8125rem] text-ink-2">
          <strong className="font-medium text-ink">Automatic distribution is on</strong> for this course: new submissions are handed out within 15
          minutes of arriving, until the grade-by date. Dropped students still wait here for you. Switch it in{" "}
          <Link href="/admin/settings#distribution" className="font-medium text-accent hover:underline">
            Admin → Settings
          </Link>
          .
          {hold && (
            <span className="mt-1 block" data-testid="auto-hold">
              {board.task.dueAt ? `Until the deadline (${shortDateTime(board.task.dueAt)})` : "This task has no deadline, so"} each grader takes at
              most their share of {hold.expected} submissions ({hold.share}).
              {hold.busy.length > 0 && ` More than ${BUSY_AFTER} students left on an earlier task, so nothing new yet: ${hold.busy.join(", ")}.`}
              {fresh > 0 &&
                ` ${fresh} waiting here go out when someone has room${board.task.dueAt ? ", or to everyone at the deadline" : " (a busy grader is free once their earlier queue is down to " + BUSY_AFTER + " or its grade-by date passes)"}.`}
              {board.task.dueAt && " After the deadline the split is evened out once: students a grader has not opened may move to someone below their fair share."}
            </span>
          )}
        </p>
      )}
      {!readOnly && unjoined.students > 0 && (
        <p role="status" data-testid="unjoined-history" className="mx-5 mt-3 rounded-[var(--panel-radius)] border border-warn/40 bg-warn-bg px-3 py-2 text-[0.8125rem] text-warn">
          {unjoined.students} {unjoined.students === 1 ? "student has" : "students have"} imported history with {unjoined.names.join(", ")}, not yet joined —
          invite them first (Admin → Users &amp; invites) to keep rotation history.
        </p>
      )}
      <GraderLoads graders={graders} />
      <AllocationBoard
        taskId={taskId}
        graders={graders}
        readOnly={readOnly}
        distributed={board.distributed}
        reassignAction={reassignAction}
        rows={board.rows.map((r) => ({ ...r, rotation: rotationOf(r.prior, r.studentId) }))}
        pool={board.pool.map((p) => ({
          studentId: p.studentId,
          name: p.name,
          code: p.code,
          kind: p.kind,
          late: p.late,
          droppedBy: p.drop?.graderId ?? null,
          badge: p.drop
            ? `Dropped by ${p.drop.graderName} · ${relative(p.drop.at)}${p.drop.reason ? ` · ${p.drop.reason}` : ""} — needs reassignment`
            : p.heldBy
              ? `Held by ${p.heldBy.graderName} (deactivated) — needs reassignment`
              : null,
          rotation: rotationOf(p.prior, p.studentId),
        }))}
      />
      {board.waiting.length > 0 && (
        <section aria-labelledby="waiting-title" className="border-t border-rule px-5 py-4">
          <h2 id="waiting-title" className="flex items-center gap-2 text-sm font-semibold">
            <CalendarClock className="size-4 text-extension" aria-hidden /> Waiting — extension
          </h2>
          <ul className="mt-2 flex flex-wrap gap-1.5">
            {board.waiting.map((w) => (
              <li key={w.studentId} className="rounded-[var(--p-radius-1)] border border-extension/30 bg-extension-bg px-2 py-1 text-xs text-extension">
                {w.name} · extension until {shortDate(w.until)}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
