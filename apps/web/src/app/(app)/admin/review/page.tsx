import { ShieldCheck } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { ApproveAllDialog } from "@/components/review/ApproveAllDialog";
import { RemindMeButton } from "@/components/review/RemindMeButton";
import { type ReviewRowView, ReviewTable } from "@/components/review/ReviewTable";
import { PageHeader } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/shell/EmptyState";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { NativeSelect } from "@/components/ui/native-select";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { getDb } from "@/lib/db/db";
import { formatPoints } from "@/lib/grades/score";
import { type CopyBadge, copyBadges } from "@/lib/grades/similarity";
import { meetingMarks } from "@/lib/meetings/marks";
import { listReview, previewApproveAll, type ReviewRow } from "@/lib/review/review";
import { BUCKET_LABEL, type ReviewBucket } from "@/lib/review/state";
import { cn } from "@/lib/utils";
import { currentCourse } from "../../_lib/context";
import { shortDateTime } from "../../_lib/view";
import { approveAllAction, remindMeAction } from "./actions";

export const metadata: Metadata = { title: "Review" };

const TABS: ReviewBucket[] = ["to_review", "returned", "approved", "changed"];

function badgeOf(badge: CopyBadge | undefined): ReviewRowView["copyGroup"] {
  if (!badge) return null;
  return { size: badge.size, strong: badge.strong, members: [...badge.members.map((m) => m.name), ...(badge.hidden > 0 ? [`${badge.hidden} more in the group`] : [])] };
}

function detailOf(r: ReviewRow): string | null {
  if (r.bucket === "returned") return r.note ? `Returned: ${r.note}` : "Returned";
  if (r.bucket === "changed") return "Changed after approval";
  if (r.editedByName) return `Edited by ${r.editedByName}`;
  if (r.bucket === "approved" && r.reviewedAt) return `Approved ${shortDateTime(r.reviewedAt)}`;
  return null;
}

export default async function ReviewListPage({ searchParams }: PageProps<"/admin/review">) {
  const admin = await requireAdmin();
  const sp = await searchParams;
  const course = await currentCourse();
  if (!course) {
    return (
      <>
        <PageHeader title="Review" />
        <EmptyState icon={ShieldCheck} title="No course yet">
          Sync a course first; grades appear here once graders submit them.
        </EmptyState>
      </>
    );
  }
  const db = getDb();
  const actor = actorOf(admin);
  const tab = TABS.find((t) => t === sp.tab) ?? "to_review";
  const taskId = Number(sp.task) > 0 ? Number(sp.task) : undefined;
  const graderId = Number(sp.grader) > 0 ? Number(sp.grader) : undefined;
  const list = listReview(db, actor, course.id, { taskId, graderId });
  const iAmReviewer = list.reviewer?.id === admin.id && course.status === "active";
  const rows = list.rows.filter((r) => r.bucket === tab);
  const qs = (next: Record<string, string | undefined>) => {
    const merged = { tab, task: taskId ? String(taskId) : undefined, grader: graderId ? String(graderId) : undefined, ...next };
    const s = new URLSearchParams(Object.entries(merged).filter((e): e is [string, string] => !!e[1])).toString();
    return `/admin/review${s ? `?${s}` : ""}`;
  };
  const open = new URLSearchParams({ review: "1", tab, ...(taskId ? { task: String(taskId) } : {}), ...(graderId ? { grader: String(graderId) } : {}) }).toString();
  const meetings = meetingMarks(db, course.id, [...new Set(rows.map((r) => r.taskId))]);
  const badges = new Map([...new Set(rows.map((r) => r.taskId))].map((id) => [id, copyBadges(db, actor, id)] as const));
  const views: ReviewRowView[] = rows.map((r) => ({
    gradeId: r.gradeId,
    href: `/review/${r.taskId}/${r.studentId}?${open}`,
    studentName: r.studentName,
    studentCode: r.studentCode,
    graderName: r.graderName,
    ownGrade: r.ownGrade,
    score: formatPoints(r.final),
    counts: r.counts,
    similarity: r.similarity ? { label: `Similar · ${Math.round(r.similarity.score * 100)}%`, strong: r.similarity.level === "strong" } : null,
    copyGroup: badgeOf(badges.get(r.taskId)?.get(r.studentId)),
    rotation: r.rotationOverride,
    testGrade: r.isTest,
    submittedAt: shortDateTime(r.submittedAt),
    taskTitle: r.taskTitle,
    detail: detailOf(r),
    meeting: meetings.get(`${r.taskId}:${r.studentId}`) ?? null,
  }));
  const approveAll = iAmReviewer && taskId && tab === "to_review" ? previewApproveAll(db, actor, taskId) : null;
  const task = list.tasks.find((t) => t.id === taskId);

  return (
    <>
      <PageHeader
        title="Review"
        description={
          <>
            Grades the graders submitted wait here. Only approved grades can be published to Moodle, and only the reviewing admin can publish.{" "}
            <span data-testid="reviewer-line">
              {iAmReviewer ? (
                <strong className="font-medium text-ink">You are the reviewing admin of this course.</strong>
              ) : (
                <>
                  Reviewer: <strong className="font-medium text-ink">{list.reviewer?.fullName ?? "none"}</strong> — read-only for you.
                </>
              )}
              {list.reviewer?.fallback && " (the chosen reviewer stopped being an admin after they were chosen)"}
            </span>
          </>
        }
        actions={
          iAmReviewer && (
            <>
              <RemindMeButton courseId={course.id} action={remindMeAction} />
              {approveAll && task && (
                <ApproveAllDialog
                  action={approveAllAction}
                  view={{
                    taskId: task.id,
                    taskTitle: task.title,
                    shown: approveAll.approvable.map((r) => ({ gradeId: r.gradeId, final: r.final!, feedbackHash: r.feedbackHash })),
                    held: approveAll.held.map((h) => ({ name: h.row.studentName, code: h.row.studentCode, reasons: h.reasons })),
                  }}
                />
              )}
            </>
          )
        }
      />
      <div className="flex flex-wrap items-end justify-between gap-3 px-5 py-3">
        <nav aria-label="Review state" className="flex gap-1">
          {TABS.map((t) => (
            <Link
              key={t}
              href={qs({ tab: t })}
              aria-current={t === tab ? "true" : undefined}
              data-testid={`tab-${t}`}
              className={cn(
                "inline-flex h-7 items-center gap-1.5 rounded-[var(--p-radius-1)] border px-2.5 text-xs font-medium transition-colors",
                t === tab ? "border-ink bg-ink text-bg" : "border-rule-strong text-ink-2 hover:bg-sunken",
              )}
            >
              {BUCKET_LABEL[t]}
              <span className="font-mono tabular-nums opacity-70">{list.counts[t]}</span>
            </Link>
          ))}
        </nav>
        <form className="flex flex-wrap items-end gap-2 text-xs" data-testid="review-filters">
          <input type="hidden" name="tab" value={tab} />
          <label className="grid gap-0.5 text-ink-2">
            Task
            <NativeSelect name="task" defaultValue={taskId ? String(taskId) : ""} className="w-44">
              <option value="">All tasks</option>
              {list.tasks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </NativeSelect>
          </label>
          <label className="grid gap-0.5 text-ink-2">
            Grader
            <NativeSelect name="grader" defaultValue={graderId ? String(graderId) : ""} className="w-44">
              <option value="">All graders</option>
              {list.graders.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </NativeSelect>
          </label>
          <Button variant="outline" size="sm">
            Filter
          </Button>
        </form>
      </div>
      <p className="flex items-center gap-1.5 px-5 pb-2 text-xs text-ink-3">
        <Kbd>j</Kbd>
        <Kbd>k</Kbd> move <Kbd>↵</Kbd> open{iAmReviewer && <> · in an opened grade: <Kbd>a</Kbd> approve <Kbd>r</Kbd> return <Kbd>n</Kbd> next</>}
      </p>
      <div className="border-t border-rule bg-surface">
        {views.length === 0 ? (
          <p className="px-5 py-6 text-[0.8125rem] text-ink-2" data-testid="review-empty">
            {tab === "to_review" ? "Nothing is waiting for review." : `No grades in “${BUCKET_LABEL[tab]}”.`}
          </p>
        ) : (
          <ReviewTable rows={views} showTask={!taskId} />
        )}
      </div>
    </>
  );
}
