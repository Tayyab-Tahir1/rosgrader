import { and, eq } from "drizzle-orm";
import { EyeOff, History, Hourglass, Inbox, RefreshCw, Undo2 } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { type QueueRowView, QueueTable } from "@/components/queue/QueueTable";
import { importedView } from "@/components/status/ImportedChip";
import { PageHeader } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/shell/EmptyState";
import { Kbd } from "@/components/ui/kbd";
import { loadTask } from "@/lib/allocation/access";
import { arrangeQueue, loadQueue, type QueueFilter, type QueueRow } from "@/lib/allocation/queue";
import { closestDistance, gradedBy, needsRotationConfirm, onlyAssigned, rotationChip, rotationLevel, rotationPhrase } from "@/lib/allocation/rotation";
import { actorOf, requireUser } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { allocations } from "@/lib/db/schema";
import { formatPoints } from "@/lib/grades/score";
import { type CopyBadge, copyBadges } from "@/lib/grades/similarity";
import { effectiveGradeBy } from "@/lib/notify/grade-by";
import { cn } from "@/lib/utils";
import { notFoundOn, taskIdParam } from "../../_lib/context";
import { syncIfStale } from "../../_lib/sync";
import { duration, rotationEntries, shortDate, shortDateTime } from "../../_lib/view";
import { confirmRotationAction, dropStudentAction } from "./actions";

export const metadata: Metadata = { title: "My queue" };

const FILTERS: { key: QueueFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "to-do", label: "To do" },
  { key: "in-progress", label: "In progress" },
  { key: "graded", label: "Graded" },
];

function toView(row: QueueRow, taskId: number, confirmed: Set<number>, viewerId: number, badge: CopyBadge | undefined): QueueRowView {
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  const closest = closestDistance(row.mine);
  return {
    studentId: row.studentId,
    name: row.name,
    code: row.code,
    submittedAt: shortDateTime(row.submittedAt),
    late: row.lateByMs ? duration(row.lateByMs) : null,
    extension: row.extensionUntil ? `until ${shortDate(row.extensionUntil)}` : null,
    nothingSubmitted: row.nothingSubmitted,
    state: row.state,
    points: formatPoints(row.points),
    testGrade: row.testGrade,
    checks: row.checks,
    similarity: row.similarity
      ? {
          label: `Similar to ${row.similarity.name} · ${pct(row.similarity.score)}`,
          shortLabel: `Similar · ${pct(row.similarity.score)}`,
          strong: row.similarity.level === "strong",
          title: `High similarity — review. ${row.similarity.name}${row.similarity.code ? ` (${row.similarity.code})` : ""} scores ${pct(row.similarity.score)}.`,
        }
      : null,
    copyGroup: badge
      ? { size: badge.size, strong: badge.strong, members: [...badge.members.map((m) => m.name), ...(badge.hidden > 0 ? [`${badge.hidden} more in the group`] : [])] }
      : null,
    rotationLabel: closest !== null ? rotationChip(rotationPhrase(closest), onlyAssigned(row.mine)) : null,
    rotationShort: closest !== null ? `You: ${closest === 1 ? "previous task" : rotationPhrase(closest)}` : null,
    rotationLevel: closest !== null ? rotationLevel(closest) : null,
    rotationAssigned: onlyAssigned(row.mine),
    mine: rotationEntries(row.mine, row.studentId, (p) => gradedBy(p, viewerId)),
    others: rotationEntries(row.others, row.studentId, () => false, { private: true }),
    needsConfirm: needsRotationConfirm(closest) && !confirmed.has(row.studentId) && row.state !== "graded",
    canDrop: row.canDrop,
    review: row.review ? { kind: row.review.kind, note: row.review.note, editedBy: row.review.editedBy, changed: row.review.changedAfterApproval } : null,
    imported: row.imported ? importedView(row.imported, shortDateTime) : null,
    href: `/review/${taskId}/${row.studentId}`,
  };
}

export default async function TaskQueuePage({ params, searchParams }: PageProps<"/queue/[task]">) {
  const user = await requireUser();
  const taskId = taskIdParam((await params).task);
  const sp = await searchParams;
  const db = getDb();
  let task;
  let rows: QueueRow[];
  try {
    task = loadTask(db, taskId);
    const notice = task.courseStatus === "active" && task.courseId ? await syncIfStale(user, task.courseId) : null;
    rows = loadQueue(db, actorOf(user), taskId);
    task = { ...task, notice };
  } catch (error) {
    notFoundOn(error);
  }
  const gradeBy = effectiveGradeBy({ dueAt: task.dueAt, gradeByAt: task.gradeByAt });
  const filter = FILTERS.find((f) => f.key === sp.show)?.key ?? "all";
  const hideBefore = sp.before === "hide";
  const shown = arrangeQueue(rows, { filter, hideGradedBefore: hideBefore });
  const confirmed = new Set(
    db
      .select({ studentId: allocations.studentId })
      .from(allocations)
      .where(and(eq(allocations.taskId, taskId), eq(allocations.graderId, user.id), eq(allocations.overrideConfirmed, true)))
      .all()
      .map((a) => a.studentId),
  );
  const badges = copyBadges(db, actorOf(user), taskId);
  const graded = rows.filter((r) => r.state === "graded").length;
  const before = rows.filter((r) => r.mine.length > 0).length;
  // S46: some of them were only assigned to the viewer on an earlier task (not graded there yet)
  const someAssigned = rows.some((r) => r.mine.some((p) => p.assigned));
  const qs = (next: Record<string, string | undefined>) => {
    const merged = { show: filter === "all" ? undefined : filter, before: hideBefore ? "hide" : undefined, ...next };
    const s = new URLSearchParams(Object.entries(merged).filter((e): e is [string, string] => !!e[1])).toString();
    return `/queue/${taskId}${s ? `?${s}` : ""}`;
  };

  return (
    <>
      <PageHeader
        title={`My queue · ${task.title}`}
        description={
          <>
            {user.fullName}&apos;s students for {task.title}
            {task.dueAt ? `, due ${shortDateTime(task.dueAt)}` : ""}
            {gradeBy && <span data-testid="grade-by">; grade by {shortDate(gradeBy)}</span>}. Checks run when you open a student.
            {task.courseStatus === "archived" && " This course is archived (read-only)."}
          </>
        }
        actions={
          rows.length > 0 && (
            <div className="w-40">
              <div className="flex justify-between text-xs text-ink-2">
                <span>Graded</span>
                <span className="font-mono tabular-nums">
                  {graded}/{rows.length}
                </span>
              </div>
              <div className="mt-1 h-1.5 bg-sunken" role="progressbar" aria-valuenow={graded} aria-valuemin={0} aria-valuemax={rows.length} aria-label="Graded">
                <div className="h-full bg-graded transition-[width]" style={{ width: `${(graded / rows.length) * 100}%` }} />
              </div>
            </div>
          )
        }
      />
      {task.notice?.kind === "waiting" ? (
        <p role="status" data-testid="moodle-waiting" className="mx-5 mt-3 flex items-center gap-2 rounded-[var(--panel-radius)] border border-rule bg-sunken px-3 py-2 text-[0.8125rem] text-ink-2">
          <Hourglass className="size-4 shrink-0 text-ink-3" aria-hidden />
          Moodle sync is paused until an admin reconnects. You can keep grading students whose files are already here.
        </p>
      ) : task.notice ? (
        <p role="status" data-testid="moodle-notice" className="mx-5 mt-3 flex items-center gap-2 rounded-[var(--panel-radius)] border border-warn/40 bg-warn-bg px-3 py-2 text-[0.8125rem] text-warn">
          <RefreshCw className="size-4 shrink-0" aria-hidden />
          {task.notice.kind === "error" ? (
            <>Could not refresh from Moodle ({task.notice.message}). Showing the last synced data.</>
          ) : (
            <>
              {task.notice.kind === "expired" ? "Your Moodle access expired, so the list may be out of date." : "Nobody has connected Moodle access yet, so the list may be out of date."}{" "}
              <Link href="/admin/moodle" className="font-medium underline">
                Connect Moodle access
              </Link>
            </>
          )}
        </p>
      ) : null}
      {rows.length === 0 ? (
        <EmptyState icon={Inbox} title="No students assigned to you for this task">
          An admin distributes submitted work with “Distribute”. Students appear here as soon as they are assigned to you.
        </EmptyState>
      ) : (
        <>
          {before > 0 && (
            <div
              data-testid="rotation-summary"
              className="mx-5 mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[var(--panel-radius)] border border-rotation-bar/50 bg-rotation-row px-3 py-2 text-[0.8125rem] shadow-[inset_4px_0_0_var(--status-rotation-bar)]"
            >
              <History className="size-4 text-rotation" aria-hidden />
              <span>
                <strong className="font-semibold">
                  {before} of your {rows.length} students
                </strong>{" "}
                {someAssigned ? "were graded by you or assigned to you on an earlier task" : "were graded by you before"}. They are listed last; you can still grade them or
                drop them.
              </span>
              <Link href={qs({ before: hideBefore ? undefined : "hide" })} className="ml-auto inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline">
                <EyeOff className="size-3.5" aria-hidden />
                {hideBefore ? "Show students I graded before" : "Hide students I graded before"}
              </Link>
            </div>
          )}
          {rows.some((r) => r.review?.kind === "returned") && (
            <section aria-label="Returned for changes" data-testid="returned-notes" className="mx-5 mt-3 grid gap-1 rounded-[var(--panel-radius)] border border-warn/40 bg-warn-bg px-3 py-2 text-[0.8125rem]">
              {rows
                .filter((r) => r.review?.kind === "returned")
                .map((r) => (
                  <p key={r.studentId} className="flex flex-wrap items-baseline gap-x-2">
                    <Undo2 className="size-4 shrink-0 self-center text-warn" aria-hidden />
                    <strong className="font-medium">Returned: {r.review?.note}</strong>
                    <Link href={`/review/${taskId}/${r.studentId}`} className="text-xs font-medium text-accent hover:underline">
                      {r.name}
                    </Link>
                  </p>
                ))}
            </section>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
            <nav aria-label="Filter queue" className="flex gap-1">
              {FILTERS.map((f) => {
                const count = f.key === "all" ? rows.length : rows.filter((r) => r.state === f.key).length;
                const active = f.key === filter;
                return (
                  <Link
                    key={f.key}
                    href={qs({ show: f.key === "all" ? undefined : f.key })}
                    aria-current={active ? "true" : undefined}
                    className={cn(
                      "inline-flex h-7 items-center gap-1.5 rounded-[var(--p-radius-1)] border px-2.5 text-xs font-medium transition-colors",
                      active ? "border-ink bg-ink text-bg" : "border-rule-strong text-ink-2 hover:bg-sunken",
                    )}
                  >
                    {f.label}
                    <span className="font-mono tabular-nums opacity-70">{count}</span>
                  </Link>
                );
              })}
            </nav>
            <p className="flex items-center gap-1.5 text-xs text-ink-3">
              <Kbd>j</Kbd>
              <Kbd>k</Kbd> move <Kbd>↵</Kbd> open
            </p>
          </div>
          <div className="border-t border-rule bg-surface">
            {shown.length === 0 ? (
              <p className="px-5 py-6 text-[0.8125rem] text-ink-2">No students match this filter.</p>
            ) : (
              <QueueTable
                taskId={taskId}
                rows={shown.map((r) => toView(r, taskId, confirmed, user.id, badges.get(r.studentId)))}
                confirmAction={confirmRotationAction}
                dropAction={dropStudentAction}
              />
            )}
          </div>
        </>
      )}
    </>
  );
}
