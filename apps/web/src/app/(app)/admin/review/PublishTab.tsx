import { and, eq, inArray } from "drizzle-orm";
import { FlaskConical, Link2Off, ShieldCheck, UserRoundCog } from "lucide-react";
import Link from "next/link";
import { MeetingSwitch } from "@/components/publish/MeetingSwitch";
import { type PublishRowView, PublishTable } from "@/components/publish/PublishTable";
import { PUBLISH_CHIP } from "@/components/publish/status-chips";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import type { Actor } from "@/lib/auth/types";
import { DomainError } from "@/lib/auth/types";
import type { Db } from "@/lib/db/db";
import { type Course, grades, tasks, users } from "@/lib/db/schema";
import { compareTasks } from "@/lib/allocation/rotation";
import { formatDateTime } from "@/lib/format";
import { formatPoints } from "@/lib/grades/score";
import { MOODLE_CONNECTION_PATH, publishAccessCandidates, serviceAccess } from "@/lib/moodle/access/service";
import { publishPending } from "@/lib/publish/pending";
import { belowMinimum, buildPublishPreview, type PublishPreview, SENDABLE, summarize } from "@/lib/publish/preview";
import { publishPort, taskAssignment } from "../../_lib/publish-moodle";
import { moodleErrorMessage } from "../../_lib/sync";
import { publishAction, setMeetingRequirementAction, setMinMeetingScoreAction } from "./publish-actions";

const NOTE = "flex items-center gap-2 border-b px-5 py-2 text-[0.8125rem]";

/**
 * S46: Review → Publish. One task at a time: its preview (every student, why each can or can't go), checkboxes to pick
 * who is sent, each student's TA meeting with non-attendees flagged red, and the course's "only attended" switch.
 */
export async function PublishTab({ db, actor, course, taskId, adjust }: { db: Db; actor: Actor; course: Course; taskId?: number; adjust: boolean }) {
  const pending = publishPending(db, course.id);
  const linked = db
    .select()
    .from(tasks)
    .where(eq(tasks.courseId, course.id))
    .all()
    .filter((t) => !t.removedAt && t.assignId !== null)
    .sort(compareTasks);
  if (linked.length === 0) {
    return <p className="px-5 py-6 text-[0.8125rem] text-ink-2">No task is linked to a Moodle assignment yet.</p>;
  }
  const chosen = linked.find((t) => t.id === taskId) ?? linked.find((t) => (pending.get(t.id) ?? 0) > 0) ?? linked[0];

  // reading the assignment: the first connection a publish would use, else the course's service access (read-only)
  const candidates = publishAccessCandidates(db, actor);
  const account = candidates[0] ?? null;
  const reader = account ?? serviceAccess(db, course.id);
  let preview: PublishPreview | null = null;
  let problem: string | null = null;
  if (!reader) {
    problem = "No admin has connected Moodle yet, so the assignment can't be read or published. Connect it in Admin → Moodle connection.";
  } else {
    try {
      preview = buildPublishPreview(db, actor, chosen.id, await taskAssignment(db, chosen.id, publishPort(reader.token)), { includeAdjustments: adjust });
    } catch (error) {
      problem = error instanceof DomainError ? error.message : moodleErrorMessage(error);
    }
  }

  const picker = (
    <form method="get" className="flex flex-wrap items-end gap-3 text-xs" data-testid="publish-filters">
      <input type="hidden" name="tab" value="publish" />
      <label className="grid gap-0.5 text-ink-2">
        Task
        <NativeSelect name="task" defaultValue={String(chosen.id)} className="w-56" aria-label="Task to publish">
          {linked.map((t) => (
            <option key={t.id} value={t.id}>
              {t.title}
              {(pending.get(t.id) ?? 0) > 0 ? ` (${pending.get(t.id)} approved, not in Moodle)` : ""}
            </option>
          ))}
        </NativeSelect>
      </label>
      <label className="flex h-8 items-center gap-2 text-[0.8125rem] text-ink-2">
        <input type="checkbox" name="adjust" value="1" defaultChecked={adjust} className="accent-[var(--accent)]" /> Include adjustments (with reasons) in the comment
      </label>
      <Button type="submit" size="sm" variant="outline">
        Show
      </Button>
    </form>
  );

  if (!preview) {
    return (
      <div className="grid gap-3 border-t border-rule px-5 py-3">
        {picker}
        <p role="alert" className="rounded-[var(--panel-radius)] border border-fail/40 bg-fail-bg px-3 py-2 text-[0.8125rem] text-fail">
          {problem}{" "}
          <Link href={MOODLE_CONNECTION_PATH} className="font-medium underline">
            Moodle connection
          </Link>
        </p>
      </div>
    );
  }

  const counts = summarize(preview.rows);
  const dry = preview.mode === "dry_run";
  const a = preview.assignment;
  const graders = new Map(
    db
      .select({ gradeId: grades.id, name: users.fullName })
      .from(grades)
      .innerJoin(users, eq(users.id, grades.graderId))
      .where(and(eq(grades.taskId, chosen.id), inArray(grades.id, preview.rows.flatMap((r) => (r.gradeId ? [r.gradeId] : [])))))
      .all()
      .map((g) => [g.gradeId, g.name]),
  );
  const rows: PublishRowView[] = preview.rows.map((r) => {
    const sendable = SENDABLE.includes(r.status);
    return {
      studentId: r.studentId,
      name: r.name,
      code: r.code,
      score: formatPoints(r.score),
      rawScore: r.score,
      maxGrade: a.maxGrade,
      feedback: r.feedback,
      chip: PUBLISH_CHIP[r.status],
      detail: r.detail,
      lastError: r.lastError,
      lastPublished: r.lastPublished ? `${formatPoints(r.lastPublished.score)} · ${formatDateTime(r.lastPublished.at)}` : null,
      graderName: r.gradeId ? (graders.get(r.gradeId) ?? null) : null,
      meeting: r.meeting,
      sendable,
      // red: would go out (or is held) without an attended meeting, or rated below the minimum
      flagged: (sendable || r.status === "no_meeting" || r.status === "low_meeting_score") && (!r.meeting?.attended || belowMinimum(r.meeting, preview.minMeetingScore)),
    };
  });

  return (
    <div className="border-t border-rule" data-testid="publish-tab">
      {dry && (
        <p role="note" data-testid="publish-dry-run-note" className={`${NOTE} border-warn/40 bg-warn-bg text-warn`}>
          <FlaskConical className="size-4 shrink-0" aria-hidden />
          Safe mode: this is a <strong>Dry run</strong>. It records what would be sent, and nothing reaches Moodle.
        </p>
      )}
      {a.markingWorkflow && (
        <p role="note" data-testid="workflow-note" className={`${NOTE} border-rule bg-sunken text-xs text-ink-2`}>
          This assignment uses <strong>marking workflow</strong>: grades are saved but students only see them once the state is &ldquo;Released&rdquo;. The state is left unchanged unless
          you choose one next to the Publish button.
        </p>
      )}
      {preview.readOnly && (
        <p role="note" className={`${NOTE} border-rule bg-sunken text-xs text-ink-2`}>
          Read-only: the course is archived or the assignment was removed from Moodle.
        </p>
      )}
      <div className="grid gap-3 px-5 py-3">
        {picker}
        <MeetingSwitch courseId={course.id} on={preview.requireMeeting} min={preview.minMeetingScore} disabled={!preview.canApply} action={setMeetingRequirementAction} minAction={setMinMeetingScoreAction} />
        <p className="text-xs text-ink-2" data-testid="publish-summary">
          {counts.ready} ready · {counts.awaiting_review} awaiting review · {counts.returned} returned · {counts.approval_changed} changed after approval · {counts.changed} changed since published · {counts.published} published · {counts.needs_rescore} need a re-score · {counts.no_grade} without a grade
          {counts.no_meeting > 0 && <span className="text-fail"> · {counts.no_meeting} held: no TA meeting</span>}
          {counts.low_meeting_score > 0 && <span className="text-fail"> · {counts.low_meeting_score} held: TA rating below {preview.minMeetingScore}/10</span>}
          {counts.test_grade > 0 && ` · ${counts.test_grade} test grades excluded`}
          {counts.no_moodle_id + counts.out_of_range + counts.not_gradable > 0 && ` · ${counts.no_moodle_id + counts.out_of_range + counts.not_gradable} blocked`}
        </p>
        <p className="flex flex-wrap items-center gap-x-2 text-xs text-ink-2" data-testid="publish-account">
          {account ? (
            <>
              <UserRoundCog className="size-4 shrink-0 text-ink-3" aria-hidden />
              {account.via === "own" ? (
                <>Grades go to Moodle with your Moodle account.</>
              ) : (
                <>
                  Grades go to Moodle with <strong className="font-medium text-ink">{account.name}</strong>&apos;s Moodle account (yours isn&apos;t connected); Moodle records them under it.
                </>
              )}
            </>
          ) : (
            <span className="flex items-center gap-2 text-warn" data-testid="publish-needs-connection">
              <Link2Off className="size-4 shrink-0" aria-hidden />
              No admin&apos;s Moodle connection works, so nothing can be published.
              <Link href={MOODLE_CONNECTION_PATH} className="font-medium underline">
                Connect Moodle access
              </Link>
            </span>
          )}
        </p>
        {!preview.canApply && !preview.readOnly && (
          <p role="note" data-testid="publish-reviewer-only" className="flex items-center gap-2 text-[0.8125rem] text-ink-2">
            <ShieldCheck className="size-4 shrink-0 text-ink-3" aria-hidden />
            Only <strong className="font-medium text-ink">{preview.reviewer?.name ?? "the reviewing admin"}</strong> can publish. You see the preview read-only.
          </p>
        )}
        <PublishTable
          key={`${chosen.id}:${preview.requireMeeting}:${preview.minMeetingScore}:${adjust}`}
          taskId={chosen.id}
          rows={rows}
          mode={preview.mode}
          adjust={adjust}
          workflow={a.markingWorkflow}
          canApply={preview.canApply && !preview.readOnly && account !== null}
          account={account?.via === "fallback" ? account.name : undefined}
          action={publishAction}
        />
      </div>
    </div>
  );
}
