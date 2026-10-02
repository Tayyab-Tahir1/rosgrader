import { eq } from "drizzle-orm";
import { FlaskConical, Link2Off, ShieldCheck } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Table, Td, Th, Tr } from "@/components/data/DataTable";
import { PublishApply, PublishRetry } from "@/components/publish/PublishApply";
import { PageHeader } from "@/components/shell/AppShell";
import { type Status, StatusChip } from "@/components/status/StatusChip";
import { Button } from "@/components/ui/button";
import { actorOf, requireAdmin } from "@/lib/auth/server";
import { DomainError } from "@/lib/auth/types";
import { getDb } from "@/lib/db/db";
import { tasks } from "@/lib/db/schema";
import { ownAccess } from "@/lib/moodle/access/connections";
import { MOODLE_CONNECTION_PATH, serviceAccess } from "@/lib/moodle/access/service";
import { formatDateTime } from "@/lib/format";
import { formatPoints } from "@/lib/grades/score";
import { buildPublishPreview, type PublishRowStatus, SENDABLE, summarize } from "@/lib/publish/preview";
import { moodleErrorMessage } from "../../../../_lib/sync";
import { publishPort } from "../../../../_lib/publish-moodle";
import { notFoundOn, taskIdParam } from "../../../../_lib/context";
import { TaskTabs } from "../TaskTabs";
import { applyPublishAction } from "./actions";
import { taskAssignment } from "./load";

export const metadata: Metadata = { title: "Publish to Moodle" };

const CHIP: Record<PublishRowStatus, { status: Status; label: string }> = {
  ready: { status: "pass", label: "Ready" },
  awaiting_review: { status: "submitted", label: "Awaiting review" },
  returned: { status: "warn", label: "Returned" },
  approval_changed: { status: "warn", label: "Changed after approval" },
  changed: { status: "warn", label: "Changed since published" },
  published: { status: "graded", label: "Published" },
  no_grade: { status: "missing", label: "No grade" },
  needs_rescore: { status: "needs-human", label: "Needs re-score" },
  test_grade: { status: "warn", label: "Test grade — excluded" },
  no_moodle_id: { status: "fail", label: "No Moodle id" },
  out_of_range: { status: "fail", label: "Out of range" },
  not_gradable: { status: "fail", label: "Not gradable" },
};

export default async function PublishPage({ params, searchParams }: PageProps<"/admin/tasks/[task]/publish">) {
  const admin = await requireAdmin();
  const taskId = taskIdParam((await params).task);
  const adjust = (await searchParams).adjust === "1";
  const db = getDb();
  // Reading the assignment: the admin's own access, else the course's service access (the preview is read-only).
  const own = ownAccess(db, admin.id);
  const courseId = db.select({ courseId: tasks.courseId }).from(tasks).where(eq(tasks.id, taskId)).get()?.courseId ?? null;
  const access = own ?? (courseId !== null ? serviceAccess(db, courseId) : null);
  let preview;
  let problem: string | null = null;
  if (!access) {
    problem = "Nobody has connected Moodle access yet, so the assignment can't be read. Connect yours in Admin → Moodle connection.";
  } else {
    try {
      const assignment = await taskAssignment(db, taskId, publishPort(access.token));
      preview = buildPublishPreview(db, actorOf(admin), taskId, assignment, { includeAdjustments: adjust });
    } catch (error) {
      if (error instanceof DomainError && /not_found$/.test(error.code)) notFoundOn(error);
      problem = error instanceof DomainError ? error.message : moodleErrorMessage(error);
    }
  }
  if (!preview) {
    return (
      <>
        <PageHeader title="Publish to Moodle" />
        <TaskTabs taskId={taskId} active="publish" />
        <p role="alert" className="m-5 rounded-[var(--panel-radius)] border border-fail/40 bg-fail-bg px-3 py-2 text-[0.8125rem] text-fail">
          {problem}{" "}
          {!own && (
            <Link href={MOODLE_CONNECTION_PATH} className="font-medium underline">
              Connect Moodle access
            </Link>
          )}
        </p>
      </>
    );
  }
  const counts = summarize(preview.rows);
  const sendable = preview.rows.filter((r) => SENDABLE.includes(r.status)).length;
  const dry = preview.mode === "dry_run";
  const a = preview.assignment;
  return (
    <>
      <PageHeader
        title={`Publish · ${preview.taskTitle}`}
        description={
          <>
            Final score (override ?? rubric + adjustments) and the comment to the student go to Moodle with <strong>your</strong> Moodle account. Moodle grade:{" "}
            {a.kind === "points" ? `points, maximum ${a.maxGrade}` : a.kind === "scale" ? "a scale (can't take points)" : "none"}.
          </>
        }
      />
      <TaskTabs taskId={taskId} active="publish" />
      {dry && (
        <p role="note" data-testid="publish-dry-run-note" className="flex items-center gap-2 border-b border-warn/40 bg-warn-bg px-5 py-2 text-[0.8125rem] text-warn">
          <FlaskConical className="size-4 shrink-0" aria-hidden />
          Safe mode: this is a <strong>Dry run</strong> — it records what would be sent, and nothing reaches Moodle.
        </p>
      )}
      {a.markingWorkflow && (
        <p role="note" data-testid="workflow-note" className="border-b border-rule bg-sunken px-5 py-2 text-xs text-ink-2">
          This assignment uses <strong>marking workflow</strong>: grades are saved but students only see them once the state is &ldquo;Released&rdquo;. The state is left
          unchanged unless you choose one below.
        </p>
      )}
      {preview.readOnly && (
        <p role="note" className="border-b border-rule bg-sunken px-5 py-2 text-xs text-ink-2">
          Read-only: the course is archived or the assignment was removed from Moodle.
        </p>
      )}
      <div className="grid gap-3 border-b border-rule px-5 py-3">
        <form method="get" className="flex flex-wrap items-center gap-3 text-[0.8125rem]">
          <label className="flex items-center gap-2">
            <input type="checkbox" name="adjust" value="1" defaultChecked={adjust} className="accent-[var(--accent)]" /> Include adjustments (with reasons) in the comment
          </label>
          <Button type="submit" size="xs" variant="outline">
            Update preview
          </Button>
        </form>
        <p className="text-xs text-ink-2" data-testid="publish-summary">
          {counts.ready} ready · {counts.awaiting_review} awaiting review · {counts.returned} returned · {counts.approval_changed} changed after approval · {counts.changed} changed since published · {counts.published} published · {counts.needs_rescore} need a re-score · {counts.no_grade} without a grade
          {counts.test_grade > 0 && ` · ${counts.test_grade} test grades excluded`}
          {counts.no_moodle_id + counts.out_of_range + counts.not_gradable > 0 && ` · ${counts.no_moodle_id + counts.out_of_range + counts.not_gradable} blocked`}
        </p>
        {preview.canApply && !own && (
          <p role="note" data-testid="publish-needs-connection" className="flex flex-wrap items-center gap-x-2 text-[0.8125rem] text-warn">
            <Link2Off className="size-4 shrink-0" aria-hidden />
            Publishing uses your own Moodle access, and you haven&apos;t connected it.
            <Link href={MOODLE_CONNECTION_PATH} className="font-medium underline">
              Connect Moodle access
            </Link>
          </p>
        )}
        {!preview.canApply && !preview.readOnly && (
          <p role="note" data-testid="publish-reviewer-only" className="flex items-center gap-2 text-[0.8125rem] text-ink-2">
            <ShieldCheck className="size-4 shrink-0 text-ink-3" aria-hidden />
            Only <strong className="font-medium text-ink">{preview.reviewer?.name ?? "the reviewing admin"}</strong> can publish — you see the preview read-only.
          </p>
        )}
        <PublishApply taskId={taskId} mode={preview.mode} sendable={sendable} adjust={adjust} workflow={a.markingWorkflow} disabled={preview.readOnly || !preview.canApply} action={applyPublishAction} />
      </div>
      <div className="bg-surface">
        <Table aria-label="Publish preview">
          <thead>
            <tr>
              <Th>Student</Th>
              <Th className="text-right">Final score</Th>
              <Th>Comment to student</Th>
              <Th>Status</Th>
              <Th>Last published</Th>
              <Th className="text-right">
                <span className="sr-only">Actions</span>
              </Th>
            </tr>
          </thead>
          <tbody>
            {preview.rows.length === 0 && (
              <tr>
                <Td colSpan={6} className="h-16 text-ink-3">
                  No submissions or grades yet.
                </Td>
              </tr>
            )}
            {preview.rows.map((r) => (
              <Tr key={r.studentId} data-testid="publish-row" data-student={r.name}>
                <Td className="font-medium whitespace-nowrap">
                  {r.name} <span className="font-mono text-xs font-normal text-ink-3">{r.code}</span>
                </Td>
                <Td className="text-right font-mono" data-testid="publish-score">
                  {formatPoints(r.score)}
                  {a.maxGrade !== null && r.score !== null && <span className="text-ink-3"> / {a.maxGrade}</span>}
                </Td>
                <Td className="max-w-xs truncate text-xs text-ink-2" title={r.feedback}>
                  {r.feedback ? r.feedback.replace(/\s*\n\s*/g, " ⏎ ") : "—"}
                </Td>
                <Td>
                  <span className="inline-flex flex-wrap items-center gap-1.5">
                    <span data-testid="publish-status">
                      <StatusChip status={CHIP[r.status].status} label={CHIP[r.status].label} />
                    </span>
                    {r.detail && <span className="max-w-56 truncate text-xs text-ink-3" title={r.detail}>{r.detail}</span>}
                    {r.lastError && (
                      <span data-testid="publish-error" className="max-w-64 truncate text-xs text-danger" title={r.lastError}>
                        Last attempt failed: {r.lastError}
                      </span>
                    )}
                  </span>
                </Td>
                <Td className="text-xs whitespace-nowrap text-ink-2">{r.lastPublished ? `${formatPoints(r.lastPublished.score)} · ${formatDateTime(r.lastPublished.at)}` : "—"}</Td>
                <Td className="text-right">
                  {r.lastError && preview.canApply && SENDABLE.includes(r.status) && !dry && (
                    <PublishRetry taskId={taskId} studentId={r.studentId} adjust={adjust} action={applyPublishAction} />
                  )}
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      </div>
    </>
  );
}
