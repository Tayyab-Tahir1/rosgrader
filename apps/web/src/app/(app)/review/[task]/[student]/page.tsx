import { and, eq } from "drizzle-orm";
import { ClipboardX, History, Lock, UserMinus } from "lucide-react";
import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { RotationCard } from "@/components/allocation/RotationCard";
import { ScoreBreakdown } from "@/components/grades/ScoreBreakdown";
import { SheetSyncState } from "@/components/grades/SheetSyncState";
import { PastGradings } from "@/components/history/PastGradings";
import { EmptyState } from "@/components/shell/EmptyState";
import { StatusChip } from "@/components/status/StatusChip";
import { MeetingChip } from "@/components/status/MeetingChip";
import { meetingMarks } from "@/lib/meetings/marks";
import { Button } from "@/components/ui/button";
import { AnalysisRunner } from "@/components/workspace/AnalysisRunner";
import { FilesFetcher } from "@/components/workspace/FilesFetcher";
import { ReviewClient, type ReviewSheet } from "@/components/workspace/ReviewClient";
import { PANES_COOKIE, parsePanes } from "@/components/workspace/panes";
import { LAYOUT_COOKIE } from "@/components/workspace/SheetHost";
import type { WsEntry, WsEvidence } from "@/components/workspace/types";
import { assertStudentAccess, loadTask } from "@/lib/allocation/access";
import { markOpened, rotationUnconfirmed } from "@/lib/allocation/drops";
import { arrangeQueue, loadQueue } from "@/lib/allocation/queue";
import { closestDistance, gradedBy, onlyAssigned, priorGradings, rotationChip, rotationLevel, rotationPhrase, rotationSentence } from "@/lib/allocation/rotation";
import { actorOf, requireUser } from "@/lib/auth/server";
import { AccessDeniedError } from "@/lib/auth/types";
import { autoAnswersFor } from "@/lib/checker-client/auto-answers";
import { checkerClientFromEnv } from "@/lib/checker-client/client";
import { similarityHits } from "@/lib/checker-client/report";
import { dataDir, getDb } from "@/lib/db/db";
import { allocations, analysisRuns, grades, rubricVersions, students, submissions, users } from "@/lib/db/schema";
import { getSafetyMode } from "@/lib/safety/mode";
import { ReviewActions } from "@/components/review/ReviewActions";
import { ReviewStatusChip } from "@/components/review/ReviewStatusChip";
import { effectiveReviewer } from "@/lib/review/reviewer";
import { feedbackHashOf, reviewBucket, type ReviewBucket } from "@/lib/review/state";
import { approveAction, editApproveAction, returnAction } from "../../../admin/review/actions";
import { codeLabel, nextReviewHref } from "../../../_lib/review-view";
import { aiRunVersion } from "@/lib/ai/gather";
import { modelSupportsVision } from "@/lib/ai/providers";
import { currentAiRun, keptView } from "@/lib/ai/runs";
import { activeKeyInfo } from "@/lib/ai/vault";
import { currentAnalysis, NO_SPEC_MESSAGE, viewableSubmission } from "@/lib/grades/analysis";
import { linkSpecsBySlug } from "@/lib/grades/spec-link";
import { BSDTAR_MISSING_NOTE } from "@/lib/files/archive-extract";
import { stalePeerIds } from "@/lib/grades/similarity";
import { loadScoreParts, loadScores, scoreKey } from "@/lib/grades/repo";
import { formatPoints, taskCap } from "@/lib/grades/score";
import { currentGrade, identityAnswers, loadGradeDraft, type OlderSheetNotice, olderSheetNotice, sheetUnits } from "@/lib/grades/save";
import { taskSettingsOf } from "@/lib/grades/settings";
import { pastGradingsOfStudent } from "@/lib/history/responses/visible";
import { listSubmission } from "@/lib/grades/submission-view";
import { isEffectivelyLate } from "@/lib/moodle/sync";
import { type Answers, rubricSchema, unitsOf } from "@/lib/rubrics/model";
import { getTaskRubricVersionId, getVersionForGrading } from "@/lib/rubrics/repo";
import { regradeAnswers } from "@/lib/rubrics/rescore";
import { seedAnswers } from "@/lib/rubrics/sheet";
import { notFoundOn, taskIdParam } from "../../../_lib/context";
import { flaggedEntries, workspaceAnalysis } from "../../../_lib/review-view";
import { duration, rotationEntries, scoreView, shortDate, shortDateTime } from "../../../_lib/view";
import { confirmRotationAction } from "../../../queue/[task]/actions";
import { aiSuggestAction, analyseAction, fetchFilesAction, fetchStudentCodeAction, retrySheetAction, saveDraftAction, submitGradeAction } from "./actions";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Review" };

/** The reviewer's version of the older-sheet notice: what each of their buttons does with it (S51). */
function reviewerOlderSheetText(o: OlderSheetNotice): string {
  return `Graded with sheet v${o.graded}; the task now uses v${o.current}. “Approve on v${o.graded}” keeps it on v${o.graded} (Edit corrects it there and approves); “Return…” can ask for a regrade with v${o.current}.`;
}

export default async function ReviewPage({ params, searchParams }: PageProps<"/review/[task]/[student]">) {
  const user = await requireUser();
  const p = await params;
  const taskId = taskIdParam(p.task);
  const studentId = taskIdParam(p.student);
  const sp = await searchParams;
  // `?review=1`: an admin opened the grade from the review list — read-only, whoever they are; the reviewer also gets the actions
  const reviewMode = sp.review === "1" && user.role === "admin";
  const viewOnly = sp.view === "1" || reviewMode;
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
      <EmptyState
        icon={Lock}
        title="This student is not allocated to you"
        level={1}
        action={
          <Button asChild variant="outline" size="sm">
            <Link href={`/queue/${taskId}`}>Back to my queue</Link>
          </Button>
        }
      >
        Graders see only the students assigned to them. Ask an admin if you think this is wrong.
      </EmptyState>
    );
  }
  // S18: a spec named like the task's slug is linked on open — after the access check (cheap no-op once linked; quiet
  // when the checker is down)
  if (!task.specId && (await linkSpecsBySlug(db, checkerClientFromEnv(), { taskIds: [taskId], cacheMs: 60_000 })).length) task = loadTask(db, taskId);
  const student = db.select().from(students).where(eq(students.id, studentId)).get();
  if (!student) notFound();
  const alloc = db.select().from(allocations).where(and(eq(allocations.taskId, taskId), eq(allocations.studentId, studentId))).get();
  const current = db
    .select()
    .from(grades)
    .where(and(eq(grades.taskId, taskId), eq(grades.studentId, studentId), eq(grades.isCurrent, true)))
    .get();
  const prior = priorGradings(db, taskId, [studentId]).get(studentId) ?? [];
  // imported responses-sheet gradings: admins all, a grader only for a student allocated to them now (lib decides)
  const past = pastGradingsOfStudent(db, actorOf(user), studentId).map((g) => ({ ...g, when: shortDateTime(g.gradedAt) }));
  const mine = prior.filter((g) => gradedBy(g, user.id));
  const closest = closestDistance(mine);
  const closestLevel = closest !== null ? rotationLevel(closest) : null;
  // S46: held on an earlier task but not graded there yet — "assigned", not "graded"
  const assignedOnly = onlyAssigned(mine);
  const archived = task.courseStatus === "archived";
  const ownAllocation = alloc?.graderId === user.id;

  // Rotation: ask before the workspace loads and before any analysis runs (PLAN §3) — whoever holds the student,
  // admins included. Archived courses are read-only, so there is nothing to confirm.
  // `?view=1` does not skip it for the holder: viewing the work waits for the confirmation too (admins browse freely).
  if (!archived && rotationUnconfirmed(db, user.id, taskId, studentId) && !(viewOnly && access.via === "admin")) {
    return (
      <div className="mx-auto max-w-xl px-5 py-10" data-testid="rotation-interstitial" data-level={closestLevel ?? undefined}>
        <h1 className="flex items-center gap-2 text-xl font-semibold">
          <History className={cn("size-5", closestLevel === "strong" ? "text-fail" : "text-rotation")} aria-hidden />{" "}
          {rotationSentence(student.fullName, null, closest !== null ? rotationPhrase(closest) : "before", assignedOnly)}
        </h1>
        <p className="mt-2 text-[0.8125rem] text-ink-2">
          Nothing has been loaded or analysed yet. Graders rotate so every student gets fresh eyes — you can still grade {student.fullName}, or go
          back and drop them so an admin reassigns them.
        </p>
        <ul className="mt-4 grid gap-1">
          {mine.map((m) => (
            <li
              key={m.taskId}
              className={cn(
                "flex justify-between rounded-[var(--p-radius-1)] border-l-4 px-3 py-2 text-[0.8125rem]",
                m.distance === 1 ? "border-fail bg-fail-bg/60" : "border-rotation-bar bg-rotation-row",
              )}
            >
              <span className="font-medium">
                {m.taskTitle} <span className="text-xs font-normal text-ink-3">· {rotationPhrase(m.distance)}</span>
              </span>
              <span className="font-mono text-xs text-ink-2">
                {m.assigned ? "assigned · not graded yet" : `${formatPoints(m.points)} pts · ${m.gradedAt ? shortDate(m.gradedAt) : "—"}`}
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

  // Who may complete the sheet: the holder or an admin, on a writable course, unless browsing (?view=1).
  const canGrade = !viewOnly && !archived && access.via !== "history" && (ownAllocation || user.role === "admin");
  if (canGrade && ownAllocation) markOpened(db, actorOf(user), taskId, studentId);

  const settings = taskSettingsOf(db, taskId);
  const score = loadScores(db, [taskId]).get(scoreKey(taskId, studentId)) ?? null;
  // Admin review (S9): where this grade stands, who reviews, and what the viewer may do about it
  const bucket: ReviewBucket | null = current ? reviewBucket(current, score) : null;
  const reviewer = task.courseId ? effectiveReviewer(db, task.courseId) : null;
  const iAmReviewer = reviewMode && !archived && reviewer?.id === user.id;
  // safe mode never changes real data: only test grades are reviewed there
  const reviewBlocked = iAmReviewer && current && !current.isTest && getSafetyMode(db).mode === "safe" ? "Real grades are reviewed in live mode." : null;
  const expected = score && score.final !== null && current ? { final: score.final, feedbackHash: feedbackHashOf(current.commentStudent, score) } : null;
  const editor = current?.editedBy ? db.select({ name: users.fullName }).from(users).where(eq(users.id, current.editedBy)).get()?.name ?? null : null;
  // S51: made with an older sheet version than the task's assigned one — the reviewer keeps it on that version or asks for a regrade
  const older = current ? olderSheetNotice(db, current) : null;
  const olderUnaccepted = older && !older.accepted && !older.regrade ? { graded: older.graded, current: older.current } : null;
  const reviewHref = (b: string | undefined) => `/admin/review?tab=${b ?? "to_review"}&task=${taskId}`;
  const reviewNext = iAmReviewer && current && task.courseId ? nextReviewHref(db, actorOf(user), task.courseId, current.id, { tab: String(sp.tab ?? ""), taskId: sp.task ? Number(sp.task) : undefined, graderId: sp.grader ? Number(sp.grader) : undefined }) : null;
  const state = currentAnalysis(db, taskId, studentId);
  const run = state.state === "done" ? db.select().from(analysisRuns).where(eq(analysisRuns.id, state.runId)).get() : undefined;
  const stale = state.state === "done" ? stalePeerIds(db, taskId, similarityHits(state.report)) : undefined;
  // no spec (and nothing analysed before): there is nothing to run — the files are still shown (S18)
  const noSpec = !task.specId && state.state !== "done" && state.state !== "no_submission";
  const analysis = workspaceAnalysis(db, noSpec ? { state: "no_spec" } : state, studentId, settings.similarity, run?.finishedAt ?? null, stale);
  const view = await viewableSubmission(db, dataDir(), taskId, studentId);
  const hasFiles = state.state !== "no_submission";
  // the open-time download: whoever may see the work (view / review links too), never read-only history
  const fetchFiles = hasFiles && access.via !== "history" && (!view || view.pending.length > 0);
  let entries: WsEntry[] = [];
  let filesNote: string | null = !hasFiles
    ? "No submission files."
    : fetchFiles
      ? "Downloading the submission files…"
      : view
        ? null
        : "The files were not downloaded before — only an admin or the grader can open them.";
  const filesNotices = [...(view?.notes ?? []), ...(view?.unavailable && user.role === "admin" ? [BSDTAR_MISSING_NOTE] : [])];
  if (view) {
    try {
      entries = flaggedEntries(await listSubmission(view.source), analysis);
      filesNote = `${view.source.files.map((f) => f.name).join(", ")} · ${entries.length} files`;
    } catch (error) {
      filesNote = error instanceof Error ? error.message : "The archive could not be read";
    }
  }

  // Grading sheet: the grade's own version in view mode, else the task's assigned version — also for a grade the
  // reviewer returned to be regraded with the current sheet (S51), whose answers carry over to it
  let sheet: ReviewSheet | null = null;
  let sheetMissing = false;
  // only a sheet with a student-code field needs one (on record, or typed in that field: saveGrade's no_student_code)
  let needsStudentCode = false;
  const assignedVersionId = getTaskRubricVersionId(db, taskId);
  const regrade = Boolean(current && current.olderSheet === "regrade" && current.reviewStatus === "returned" && assignedVersionId && current.rubricVersionId !== assignedVersionId);
  const versionId = regrade ? assignedVersionId : (current?.rubricVersionId ?? assignedVersionId);
  const notGradedYet = !current && !canGrade;
  const parseVersion = (id: number) => rubricSchema.parse(db.select().from(rubricVersions).where(eq(rubricVersions.id, id)).get()?.content);
  if (versionId && !notGradedYet) {
    const rubric = current?.rubricVersionId && !regrade ? parseVersion(versionId) : getVersionForGrading(db, actorOf(user), versionId);
    const units = unitsOf(rubric);
    needsStudentCode = units.some((u) => u.role === "student_code");
    const auto = state.state === "done" ? autoAnswersFor(state.report, sheetUnits(units)).byKey : {};
    const evidenceByKey: Record<string, WsEvidence> = {};
    if (state.state === "done") {
      const checks = new Map(state.report.checks.map((c) => [c.id, c]));
      const byNorm = new Map(units.map((u) => [u.keyNorm, u.key]));
      for (const row of state.report.rubric) {
        const key = byNorm.get(row.row_key_norm.replace(/\s+/g, " ").trim());
        const ev = row.check_ids.flatMap((id) => checks.get(id)?.evidence ?? [])[0];
        if (key && ev) evidenceByKey[key] = { path: ev.path, line: ev.line ?? null, excerpt: ev.excerpt ?? null };
      }
    }
    const identity = identityAnswers(rubric, user, student.code);
    const draft = canGrade && !current ? loadGradeDraft(db, user.id, taskId, studentId) : undefined;
    // the app's grader code always wins; the Student item is the grader's to correct (S44), so a saved draft's value stays
    const studentKeys = new Set(units.filter((u) => u.role === "student_code").map((u) => u.key));
    const draftAnswers = (draft?.answers as Answers) ?? {};
    const keptStudent = Object.fromEntries(Object.entries(draftAnswers).filter(([key, v]) => studentKeys.has(key) && typeof v === "string" && v.trim() !== ""));
    const carried = regrade && current?.rubricVersionId ? regradeAnswers(parseVersion(current.rubricVersionId), rubric, current.answers) : null;
    const initial: Answers = carried ? { ...identity, ...carried } : current ? (current.answers as Answers) : seedAnswers(rubric, auto, { ...draftAnswers, ...identity, ...keptStudent });
    const graderName = current ? currentGrade(db, taskId, studentId)?.graderName : null;
    const canActOnSheet = Boolean(current) && !archived && (user.role === "admin" || current?.graderId === user.id);
    const canResubmit = iAmReviewer ? Boolean(current) && !reviewBlocked : Boolean(current) && !archived && !viewOnly && (user.role === "admin" || current?.graderId === user.id);
    sheet = {
      rubric,
      versionId,
      scoreCap: taskCap(task.maxGrade),
      initialAnswers: initial,
      initialLayout: (await cookies()).get(LAYOUT_COOKIE)?.value === "full" ? "full" : "panel",
      autoAnswers: auto,
      evidenceByKey,
      lockedKeys: units.filter((u) => u.role === "grader_code").map((u) => u.key),
      // S44: wherever the sheet can be filed (a first grade, a resubmit, a reviewer's edit) the Student item is editable
      studentCode: (canGrade && !current) || canResubmit ? { recorded: student.code, lookup: canGrade ? fetchStudentCodeAction.bind(null, taskId, studentId) : undefined } : undefined,
      mode: current || !canGrade ? "view" : "complete",
      submittedInfo: current ? (
        <span key="submitted">
          Submitted by <strong className="font-medium">{graderName}</strong> · {shortDateTime(current.createdAt)}
          {current.isTest && (
            <span data-testid="test-grade-chip" title="Saved in safe mode — never published to Moodle or a real sheet" className="ml-1.5 inline-flex h-[var(--chip-h)] items-center rounded-[var(--chip-radius)] border border-warn/40 bg-warn-bg px-1.5 text-xs text-warn">
              Test grade
            </span>
          )}
          {current.sheetStatus !== "none" && (
            <span key="sheet">
              {" · "}
              <SheetSyncState live={getSafetyMode(db).mode === "live"} approved={bucket === "approved"} grade={current} action={canActOnSheet ? retrySheetAction.bind(null, taskId, studentId, current.id) : undefined} />
            </span>
          )}
        </span>
      ) : undefined,
      banner:
        current && bucket === "returned" ? (
          <p key="returned" role="note" data-testid="returned-banner" className="mx-4 mt-3 rounded-[var(--p-radius-2)] border border-warn/40 bg-warn-bg px-3 py-2 text-[0.8125rem] text-warn">
            <strong className="font-semibold">Returned: {current.reviewNote}</strong>
            <span className="ml-1.5 text-xs">edit the sheet and resubmit it</span>
          </p>
        ) : current && editor && current.reviewNote && current.graderId === user.id ? (
          <p key="edited" role="note" data-testid="edited-banner" className="mx-4 mt-3 rounded-[var(--p-radius-2)] border border-rule-strong bg-sunken px-3 py-2 text-[0.8125rem] text-ink-2">
            <strong className="font-medium text-ink">Edited by {editor}</strong>
            <span className="mt-0.5 block whitespace-pre-line text-xs">{current.reviewNote}</span>
          </p>
        ) : null,
      reviewerEdit: iAmReviewer && Boolean(current) && !reviewBlocked,
      notice: older ? (iAmReviewer && !older.accepted && !older.regrade ? reviewerOlderSheetText(older) : older.text) : null,
      canResubmit,
      toSheet: settings.appendToSheet && Boolean(task.responsesSheetId),
      nextHref: null,
      commentSnippets:
        state.state === "done"
          ? state.report.checks
              .filter((c) => c.status === "fail" && c.details?.optional !== true)
              .map((c) => `${c.title || c.id}${c.summary ? `: ${c.summary}` : ""}`)
              .slice(0, 20)
          : [],
      ai: canGrade
        ? (() => {
            const active = activeKeyInfo(db, user.id);
            // what a run is made from: the analysis, or — on a task without checks — the downloaded files (S41)
            const aiSource = state.state === "done" ? `analysis:${state.runId}` : noSpec && view && view.pending.length === 0 ? `files:${view.version}` : null;
            const aiVersion = aiSource ? aiRunVersion(db, taskId, aiSource) : null;
            const kept = aiVersion ? currentAiRun(db, { taskId, studentId, userId: user.id }, aiVersion) : null;
            return {
              hasKey: active !== null,
              vision: active ? modelSupportsVision(active.provider, active.model) : false,
              ready: aiVersion !== null,
              waitingFor: noSpec ? ("files" as const) : ("analysis" as const),
              hadDraft: Boolean(draft),
              kept: kept ? keptView(kept) : null,
              request: aiSuggestAction.bind(null, taskId, studentId),
            };
          })()
        : undefined,
      saveDraft: saveDraftAction.bind(null, taskId, studentId),
      submit: iAmReviewer && current && expected ? editApproveAction.bind(null, taskId, studentId, current.id, expected.final, expected.feedbackHash) : submitGradeAction.bind(null, taskId, studentId),
    };
  } else if (!versionId) {
    sheetMissing = true;
  }

  // Prev / next in the viewer's own queue order.
  let nav = { prev: null as string | null, next: null as string | null, position: "" };
  if (ownAllocation) {
    const order = arrangeQueue(loadQueue(db, actorOf(user), taskId));
    const i = order.findIndex((r) => r.studentId === studentId);
    const href = (k: number) => (order[k] ? `/review/${taskId}/${order[k].studentId}` : null);
    nav = { prev: href(i - 1), next: href(i + 1), position: `${i + 1} / ${order.length}` };
    if (sheet) sheet.nextHref = nav.next;
  }

  const sub = db.select().from(submissions).where(and(eq(submissions.taskId, taskId), eq(submissions.studentId, studentId))).get();
  const deadline = task.dueAt ? Math.max(task.dueAt.getTime(), sub?.extensionUntil?.getTime() ?? 0) : null;
  const lateBy = sub && deadline !== null && sub.timemodified && isEffectivelyLate(sub) ? sub.timemodified.getTime() - deadline : null;
  const autoStart = canGrade && !noSpec && (state.state === "failed" ? state.runId === null : false);

  return (
    <ReviewClient
      shell={{
        base: `/review/${taskId}/${studentId}`,
        fileVersion: view?.version ?? null,
        initialPanes: parsePanes((await cookies()).get(PANES_COOKIE)?.value),
        queueHref: `/queue/${taskId}`,
        title: (
          <span key="title" className="contents">
            <h1 key="n" className="text-base font-semibold">{student.fullName}</h1>
            <span key="c" className="font-mono text-xs text-ink-2" data-testid="student-code">
              {codeLabel(student, analysis.detectedCode)}
            </span>
            <span key="t" className="text-xs text-ink-3">{task.title}</span>
          </span>
        ),
        chips: (
          <span key="chips" className="contents">
            {sub?.timemodified && <StatusChip key="s" status="submitted" label={`Submitted ${shortDateTime(sub.timemodified)}`} />}
            {lateBy && lateBy > 0 && <StatusChip key="l" status="late" label={`Late ${duration(lateBy)}`} />}
            {sub?.extensionUntil && <StatusChip key="e" status="extension" label={`Ext. until ${shortDate(sub.extensionUntil)}`} />}
            {user.role === "admin" && task.courseId !== null && <MeetingChip key="m" mark={meetingMarks(db, task.courseId, [taskId]).get(`${taskId}:${studentId}`) ?? null} />}
            {current && bucket ? <ReviewStatusChip key="g" bucket={bucket} published={Boolean(current.publishedAt)} /> : <StatusChip key="g" status="in-progress" />}
            {canGrade && needsStudentCode && !student.code && (
              <span key="no-code" role="status" data-testid="no-code-notice" className="inline-flex items-center gap-1.5 text-xs text-warn">
                No student code on record — type it in the sheet&apos;s Student field, or use Get from Moodle there
                {user.role === "admin" && (
                  <Link href={`/admin/students?${new URLSearchParams({ filter: "missing", q: student.fullName })}`} className="font-medium underline">
                    Fill it in
                  </Link>
                )}
              </span>
            )}
            {editor && (
              <span key="edited" data-testid="edited-by" className="text-xs text-ink-2">
                edited by {editor}
              </span>
            )}
            {reviewMode && reviewer && !iAmReviewer && (
              <span key="reviewer" data-testid="reviewer-readonly" className="text-xs text-ink-2">
                Reviewer: <strong className="font-medium">{reviewer.fullName}</strong> · read-only
              </span>
            )}
            {iAmReviewer && current && bucket && expected && (
              <ReviewActions
                key="actions"
                gradeId={current.id}
                blocked={reviewBlocked}
                expected={expected}
                studentName={student.fullName}
                approvable={bucket === "to_review" || bucket === "changed" || (bucket === "approved" && olderUnaccepted !== null)}
                olderSheet={olderUnaccepted}
                returnable
                nextHref={reviewNext}
                listHref={reviewHref(sp.tab as string | undefined)}
                approve={approveAction}
                returnToGrader={returnAction}
              />
            )}
            {access.via === "history" && <span key="h" className="text-xs text-ink-3">your earlier grade · read-only</span>}
            {viewOnly && access.via !== "history" && <span key="v" className="text-xs text-ink-3">view only</span>}
            {mine.length > 0 && (
              <RotationCard
                key="r"
                label={rotationChip(rotationPhrase(closest!), assignedOnly)}
                level={closestLevel ?? "medium"}
                heading={rotationSentence(student.fullName, null, "before", assignedOnly)}
                mine={rotationEntries(mine, studentId, () => true)}
                others={rotationEntries(prior.filter((g) => !gradedBy(g, user.id)), studentId, () => false, { private: user.role !== "admin" })}
              />
            )}
          </span>
        ),
        nav,
        entries,
        filesNote,
        filesNotices,
        filesStatus: fetchFiles ? <FilesFetcher key="files" action={fetchFilesAction.bind(null, taskId, studentId)} /> : null,
        analysis,
        runner: noSpec ? (
          <p key="runner" role="note" data-testid="no-spec-note" className="px-4 py-3 text-[0.8125rem] text-ink-2">
            {NO_SPEC_MESSAGE}
          </p>
        ) : canGrade ? (
          <AnalysisRunner
            key="runner"
            autoStart={autoStart}
            running={state.state === "running"}
            failed={state.state === "failed" && state.runId !== null ? state.message : analysis.state === "failed" ? analysis.message : undefined}
            action={analyseAction.bind(null, taskId, studentId)}
          />
        ) : analysis.state !== "done" ? (
          <p key="runner" className="px-4 py-3 text-[0.8125rem] text-ink-3">{state.state === "no_submission" ? "No submission." : "Not analysed (analysis runs when the grader opens the student)."}</p>
        ) : null,
      }}
      sheet={sheet}
      panelExtra={
        <div key="panel-extra">
          {score && (score.rubricScore !== null || score.adjustments.length > 0 || score.override) && (
            <section key="points" aria-labelledby="points-title" className="border-t border-rule px-4 py-3">
              <h2 id="points-title" className="mb-2 text-[0.8125rem] font-semibold">
                Points
              </h2>
              <ScoreBreakdown score={scoreView(score, loadScoreParts(db, [taskId]).get(scoreKey(taskId, studentId)) ?? null)} />
            </section>
          )}
          {notGradedYet && (
            <p key="ng" className="border-t border-rule px-4 py-3 text-[0.8125rem] text-ink-2" data-testid="not-graded-yet">
              Not graded yet.
            </p>
          )}
          <PastGradings key="past" items={past} />
          {sheetMissing && (
            <EmptyState key="nosheet" icon={ClipboardX} title="No grading sheet assigned">
              An admin assigns the task&apos;s sheet under Grading sheets (import the Google Form or build one).
            </EmptyState>
          )}
        </div>
      }
    />
  );
}
