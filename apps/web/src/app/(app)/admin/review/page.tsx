import { eq } from "drizzle-orm";
import { Send, ShieldCheck } from "lucide-react";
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
import { courses, tasks } from "@/lib/db/schema";
import { formatPoints } from "@/lib/grades/score";
import { type CopyBadge, copyBadges } from "@/lib/grades/similarity";
import { meetingMarks } from "@/lib/meetings/marks";
import { listReview, previewApproveAll, type ReviewRow } from "@/lib/review/review";
import { BUCKET_LABEL, type ReviewBucket } from "@/lib/review/state";
import { cn } from "@/lib/utils";
import { currentCourse } from "../../_lib/context";
import { shortDateTime } from "../../_lib/view";
import { publishPending } from "@/lib/publish/pending";
import { belowMinimum } from "@/lib/publish/preview";
import type { MeetingMark } from "@/lib/meetings/mark-view";
import { approveAllAction, remindMeAction } from "./actions";
import { publishHref } from "./publish-href";
import { PublishTab } from "./PublishTab";

export const metadata: Metadata = { title: "Review" };

const TABS: ReviewBucket[] = ["to_review", "returned", "approved", "changed"];
/** S46: the review states plus Publish, where approved grades are sent to Moodle. */
type ReviewTab = ReviewBucket | "publish";

function badgeOf(badge: CopyBadge | undefined): ReviewRowView["copyGroup"] {
  if (!badge) return null;
  return { size: badge.size, strong: badge.strong, members: [...badge.members.map((m) => m.name), ...(badge.hidden > 0 ? [`${badge.hidden} more in the group`] : [])] };
}

/** Publish would hold the student under the course's TA-meeting rule (S46): no attended meeting, or rated below the minimum. */
function heldForMeeting(m: MeetingMark | null, min: number | null): boolean {
  return !m?.attended || belowMinimum(m, min);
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
  const publishing = sp.tab === "publish";
  const tab: ReviewBucket = TABS.find((t) => t === sp.tab) ?? "to_review";
  const activeTab: ReviewTab = publishing ? "publish" : tab;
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
    meetingFlagged: course.publishRequiresMeeting && heldForMeeting(meetings.get(`${r.taskId}:${r.studentId}`) ?? null, course.publishMinMeetingScore),
  }));
  const approveAll = iAmReviewer && taskId && tab === "to_review" && !publishing ? previewApproveAll(db, actor, taskId) : null;
  // a task link (Tasks → Publish, the old URL) opens that task's course even when the switcher shows another one
  const taskCourseId = publishing && taskId ? (db.select({ courseId: tasks.courseId }).from(tasks).where(eq(tasks.id, taskId)).get()?.courseId ?? null) : null;
  const publishCourse = (taskCourseId !== null && taskCourseId !== course.id ? db.select().from(courses).where(eq(courses.id, taskCourseId)).get() : null) ?? course;
  const waiting = [...publishPending(db, course.id).values()].reduce((n, c) => n + c, 0);
  const task = list.tasks.find((t) => t.id === taskId);

  return (
    <>
      <PageHeader
        title="Review"
        description={
          <>
            Grades the graders submitted wait here. Approving doesn&apos;t send anything to Moodle: approved grades go out from the <strong className="font-medium text-ink">Publish</strong> tab,
            and only the reviewing admin can publish.{" "}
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
                    held: approveAll.held.map((h) => ({ name: h.row.studentName, code: h.row.studentCode, reasons: h.reasons, olderSheetOnly: h.olderSheetOnly })),
                    olderSheet: approveAll.held.filter((h) => h.olderSheetOnly && h.row.final !== null).map((h) => ({ gradeId: h.row.gradeId, final: h.row.final!, feedbackHash: h.row.feedbackHash })),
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
              aria-current={t === activeTab ? "true" : undefined}
              data-testid={`tab-${t}`}
              className={cn(
                "inline-flex h-7 items-center gap-1.5 rounded-[var(--p-radius-1)] border px-2.5 text-xs font-medium transition-colors",
                t === activeTab ? "border-ink bg-ink text-bg" : "border-rule-strong text-ink-2 hover:bg-sunken",
              )}
            >
              {BUCKET_LABEL[t]}
              <span className="font-mono tabular-nums opacity-70">{list.counts[t]}</span>
            </Link>
          ))}
          <Link
            href={publishHref(taskId)}
            aria-current={publishing ? "true" : undefined}
            data-testid="tab-publish"
            title="Approved grades not yet in Moodle"
            className={cn(
              "ml-2 inline-flex h-7 items-center gap-1.5 rounded-[var(--p-radius-1)] border px-2.5 text-xs font-medium transition-colors",
              publishing ? "border-accent bg-accent text-on-accent" : "border-accent/60 text-accent hover:bg-accent-soft",
            )}
          >
            <Send className="size-3" aria-hidden /> Publish
            <span className="font-mono tabular-nums opacity-80" data-testid="publish-waiting">
              {waiting}
            </span>
          </Link>
        </nav>
        {!publishing && (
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
        )}
      </div>
      {publishing ? (
        <PublishTab db={db} actor={actor} course={publishCourse} taskId={taskId} adjust={sp.adjust === "1"} />
      ) : (
        <>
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
      )}
    </>
  );
}
