import { CalendarClock } from "lucide-react";
import type { Metadata } from "next";
import { AllocationBoard, GraderLoads } from "@/components/allocation/AllocationBoard";
import { DistributeButton } from "@/components/allocation/DistributeButton";
import { RemindGradersButton } from "@/components/allocation/RemindGradersButton";
import type { BoardGraderView, StudentRotation } from "@/components/allocation/types";
import { PageHeader } from "@/components/shell/AppShell";
import { loadBoard } from "@/lib/allocation/board";
import { gradedBy, type PriorGrading, unjoinedHistory } from "@/lib/allocation/rotation";
import { taskListLabel } from "@/lib/allocation/rotation";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { notFoundOn, taskIdParam } from "../../../../_lib/context";
import { relative, rotationEntries, shortDate, shortDateTime } from "../../../../_lib/view";
import { TaskTabs } from "../TaskTabs";
import { applyAction, previewAction, reassignAction, remindGradersAction } from "./actions";

export const metadata: Metadata = { title: "Allocation" };

function initials(name: string): string {
  const parts = name.split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : (parts[0]?.[1] ?? ""))).toUpperCase();
}

function rotationOf(prior: PriorGrading[], studentId: number): StudentRotation {
  const pairs: Record<number, number> = {};
  const byGrader: StudentRotation["byGrader"] = {};
  const labels: Record<number, string> = {};
  for (const p of prior) if (p.by === "user") pairs[p.graderId] = Math.min(pairs[p.graderId] ?? Infinity, p.distance);
  for (const graderId of Object.keys(pairs).map(Number)) {
    const mine = prior.filter((p) => gradedBy(p, graderId));
    byGrader[graderId] = rotationEntries(mine, studentId, () => true);
    labels[graderId] = taskListLabel(mine.map((m) => m.taskTitle));
  }
  return { pairs, byGrader, labels };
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
  const graders: BoardGraderView[] = board.graders.map((g) => ({
    id: g.id,
    name: g.name,
    initials: initials(g.name),
    isAdmin: g.role === "admin",
    isMe: g.id === admin.id,
    load: g.load,
    graded: g.graded,
    target: g.target,
  }));
  const dropped = board.pool.filter((p) => p.kind !== "new").length;
  const fresh = board.pool.length - dropped;
  const unjoined = unjoinedHistory(getDb(), board.task.courseId, board.pool.map((p) => p.studentId));

  return (
    <>
      <PageHeader
        title={`Allocation · ${board.task.title}`}
        description={
          <>
            {board.counts.allocated} assigned · {board.graders.reduce((n, g) => n + g.graded, 0)} graded · {board.pool.length} in the pool ·{" "}
            {board.counts.waiting_extension} on extension · {board.counts.draft} drafts · {board.counts.not_submitted} not submitted.
            {board.lastRun && ` Last ${board.lastRun.kind.replace("_", " ")} by ${board.lastRun.by}, ${shortDateTime(board.lastRun.at)}.`}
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
