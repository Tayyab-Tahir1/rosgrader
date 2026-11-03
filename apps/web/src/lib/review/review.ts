import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { audit } from "@/lib/audit";
import { assertAdmin } from "@/lib/auth/authorize";
import { baseUrl } from "@/lib/auth/invites";
import { type Actor, DomainError } from "@/lib/auth/types";
import { parseReport, similarityHits, similarityLevel } from "@/lib/checker-client/report";
import type { Db } from "@/lib/db/db";
import { allocations, analysisRuns, type Grade, grades, students, submissions, tasks, users } from "@/lib/db/schema";
import { loadScores, type ScoreRecord, scoreKey } from "@/lib/grades/repo";
import { appendGradeToSheet } from "@/lib/grades/sheet-append";
import { olderSheetNotice, type OlderSheetNotice, saveCounts, type SaveCounts, type SaveGradeInput, type SaveGradeResult, saveGradeIn } from "@/lib/grades/save";
import { taskSettingsOf } from "@/lib/grades/settings";
import { enqueueMail } from "@/lib/mail/outbox";
import { assertCourseWritable, assertTaskWritable } from "@/lib/moodle/course-guard";
import { notify } from "@/lib/notify/notify";
import { type Answers, own, type Rubric, unitsOf } from "@/lib/rubrics/model";
import { getVersionForGrading } from "@/lib/rubrics/repo";
import { getSafetyMode } from "@/lib/safety/mode";
import { type EffectiveReviewer, assertReviewer, effectiveReviewer } from "./reviewer";
import { commentHash, feedbackHashOf, reviewBucket, type ReviewBucket } from "./state";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Reader = Pick<Db, "select">;

export const NOTE_MAX = 1000;

export interface ReviewRow {
  gradeId: number;
  taskId: number;
  taskTitle: string;
  studentId: number;
  studentName: string;
  studentCode: string | null;
  graderId: number;
  graderName: string;
  /** The reviewer graded this one themselves. */
  ownGrade: boolean;
  /** Final score (override ?? rubric + adjustments). */
  final: number | null;
  /** Hash of the full student-visible text now (what an approval would cover); "" without a score. */
  feedbackHash: string;
  /**
   * The grade was made with an older sheet version than the task's assigned one and the reviewer has not accepted it
   * on that version (Publish says "needs re-score").
   */
  needsRescore: boolean;
  /** S51: the older sheet version it was graded with, and the reviewer's call on it; null on the current sheet. */
  olderSheet: { graded: number; current: number; accepted: boolean; regrade: boolean } | null;
  bucket: ReviewBucket;
  note: string | null;
  /** When the reviewer last acted on it / who edited it. */
  reviewedAt: Date | null;
  editedByName: string | null;
  isTest: boolean;
  /** Strongest similarity at or above the task's flag threshold. */
  similarity: { score: number; level: "flag" | "strong" } | null;
  /** The grader confirmed opening a student they graded before (rotation override). */
  rotationOverride: boolean;
  submittedAt: Date;
  /** autoKept / edited / manual against what the checker pre-selected; null in the cheap listings. */
  counts: SaveCounts | null;
}

export interface ReviewFilter {
  taskId?: number;
  graderId?: number;
}

export interface ReviewList {
  reviewer: EffectiveReviewer | null;
  rows: ReviewRow[];
  counts: Record<ReviewBucket, number>;
  tasks: { id: number; title: string }[];
  graders: { id: number; name: string }[];
}

const editor = alias(users, "editor");

/** Current grades of a course with everything the list shows. `withCounts` parses each grade's sheet (slower). */
function collect(db: Reader & Pick<Db, "transaction">, actor: Actor, courseId: number, filter: ReviewFilter, withCounts: boolean): ReviewRow[] {
  const rows = db
    .select({ g: grades, taskTitle: tasks.title, studentName: students.fullName, studentCode: students.code, graderName: users.fullName, editedByName: editor.fullName })
    .from(grades)
    .innerJoin(tasks, eq(tasks.id, grades.taskId))
    .innerJoin(students, eq(students.id, grades.studentId))
    .innerJoin(users, eq(users.id, grades.graderId))
    .leftJoin(editor, eq(editor.id, grades.editedBy))
    .where(and(eq(tasks.courseId, courseId), eq(grades.isCurrent, true), isNull(grades.discardedAt), filter.taskId ? eq(grades.taskId, filter.taskId) : undefined, filter.graderId ? eq(grades.graderId, filter.graderId) : undefined))
    .orderBy(asc(grades.updatedAt), asc(grades.id))
    .all();
  if (rows.length === 0) return [];
  const taskIds = [...new Set(rows.map((r) => r.g.taskId))];
  const scores = loadScores(db, taskIds);
  const reviewer = effectiveReviewer(db, courseId);
  const flags = new Map(taskIds.map((id) => [id, taskSettingsOf(db, id).similarity]));
  const rotation = new Set(
    db
      .select({ taskId: allocations.taskId, studentId: allocations.studentId })
      .from(allocations)
      .where(and(inArray(allocations.taskId, taskIds), eq(allocations.overrideConfirmed, true)))
      .all()
      .map((a) => scoreKey(a.taskId, a.studentId)),
  );
  const subs = new Map(db.select().from(submissions).where(inArray(submissions.taskId, taskIds)).all().map((s) => [scoreKey(s.taskId, s.studentId), s]));
  const runs = db
    .select()
    .from(analysisRuns)
    .where(and(inArray(analysisRuns.submissionId, [...subs.values()].map((s) => s.id)), eq(analysisRuns.status, "done")))
    .orderBy(desc(analysisRuns.id))
    .all();
  const rubrics = new Map<number, Rubric>();
  const rubricOf = (id: number) => {
    if (!rubrics.has(id)) rubrics.set(id, getVersionForGrading(db as Db, actor, id));
    return rubrics.get(id)!;
  };
  return rows.map(({ g, taskTitle, studentName, studentCode, graderName, editedByName }) => {
    const key = scoreKey(g.taskId, g.studentId);
    const score = scores.get(key) ?? null;
    const final = score?.final ?? null;
    const sub = subs.get(key);
    const run = sub ? runs.find((r) => r.submissionId === sub.id && r.versionHash === sub.versionHash) : undefined;
    const report = run ? parseReport(run.report) : null;
    const top = report ? similarityHits(report).find((h) => h.studentId !== g.studentId) : undefined;
    const level = top ? similarityLevel(top.score, flags.get(g.taskId)!) : "none";
    const older = olderSheetNotice(db, g);
    return {
      gradeId: g.id,
      taskId: g.taskId,
      taskTitle,
      studentId: g.studentId,
      studentName,
      studentCode,
      graderId: g.graderId,
      graderName,
      ownGrade: reviewer?.id === g.graderId,
      final,
      feedbackHash: score ? feedbackHashOf(g.commentStudent, score) : "",
      needsRescore: older !== null && !older.accepted,
      olderSheet: older ? { graded: older.graded, current: older.current, accepted: older.accepted, regrade: older.regrade } : null,
      bucket: reviewBucket(g, score),
      note: g.reviewNote,
      reviewedAt: g.reviewedAt,
      editedByName,
      isTest: g.isTest,
      similarity: top && level !== "none" ? { score: top.score, level } : null,
      rotationOverride: rotation.has(key),
      submittedAt: g.updatedAt,
      counts: withCounts && g.rubricVersionId ? saveCounts(rubricOf(g.rubricVersionId), g.answers as Answers, g.autoAnswers ?? {}) : null,
    } satisfies ReviewRow;
  });
}

const emptyCounts = (): Record<ReviewBucket, number> => ({ to_review: 0, returned: 0, approved: 0, changed: 0 });

/** The review list of a course: any active admin may look; only the reviewer gets the actions (see `assertReviewer`). */
export function listReview(db: Db, actor: Actor, courseId: number, filter: ReviewFilter = {}): ReviewList {
  assertAdmin(db, actor);
  const rows = collect(db, actor, courseId, filter, true);
  const counts = emptyCounts();
  for (const r of rows) counts[r.bucket] += 1;
  const all = filter.taskId || filter.graderId ? collect(db, actor, courseId, {}, false) : rows;
  return {
    reviewer: effectiveReviewer(db, courseId),
    rows,
    counts,
    tasks: [...new Map(all.map((r) => [r.taskId, { id: r.taskId, title: r.taskTitle }])).values()],
    graders: [...new Map(all.map((r) => [r.graderId, { id: r.graderId, name: r.graderName }])).values()].sort((a, b) => a.name.localeCompare(b.name, "en")),
  };
}

/**
 * What the nav badge shows: grades that need the reviewer (to review + changed after approval). Deliberately cheap — it
 * runs on every page for the reviewer: current grades plus the score tables only, no analysis reports, no similarity or
 * rotation lookups, no sheet parsing.
 */
export function reviewCount(db: Reader, courseId: number): number {
  const rows = db
    .select({ g: grades })
    .from(grades)
    .innerJoin(tasks, eq(tasks.id, grades.taskId))
    .where(and(eq(tasks.courseId, courseId), eq(grades.isCurrent, true), isNull(grades.discardedAt)))
    .all();
  if (rows.length === 0) return 0;
  const scores = loadScores(db, [...new Set(rows.map((r) => r.g.taskId))]);
  return rows.filter(({ g }) => {
    const bucket = reviewBucket(g, scores.get(scoreKey(g.taskId, g.studentId)) ?? null);
    return bucket === "to_review" || bucket === "changed";
  }).length;
}

/** Load a grade the reviewer is about to act on: still current, in a writable course, the actor the reviewer. */
function loadForReview(tx: Tx, actor: Actor, gradeId: number): { grade: Grade; courseId: number; reviewer: ReturnType<typeof assertReviewer> } {
  const found = tx
    .select({ g: grades, courseId: tasks.courseId })
    .from(grades)
    .innerJoin(tasks, eq(tasks.id, grades.taskId))
    .where(eq(grades.id, gradeId))
    .get();
  if (!found || found.courseId === null) throw new DomainError("grade_not_found", "Grade not found");
  const reviewer = assertReviewer(tx, actor, found.courseId);
  if (!found.g.isCurrent || found.g.discardedAt) throw new DomainError("stale_grade", "This grade was replaced by a newer version — reload the list.");
  assertReviewableInThisMode(tx, found.g);
  return { grade: found.g, courseId: found.courseId, reviewer };
}

/**
 * Safe mode never changes real data (the same rule as N2): its review actions work on test grades only. Approving,
 * returning or editing a real grade waits for live mode.
 */
export function assertReviewableInThisMode(tx: Pick<Db, "select">, grade: Pick<Grade, "isTest">): void {
  if (!grade.isTest && getSafetyMode(tx).mode === "safe") throw new DomainError("real_grade_in_safe_mode", "Real grades are reviewed in live mode.");
}

function scoreOf(tx: Tx, grade: Pick<Grade, "taskId" | "studentId">): ScoreRecord {
  const score = loadScores(tx, [grade.taskId]).get(scoreKey(grade.taskId, grade.studentId));
  if (!score || score.final === null) throw new DomainError("no_score", "This grade has no score yet");
  return score;
}

/** What the reviewer saw when they opened the grade; an approval is refused when the grade is no longer exactly that. */
export interface Expected {
  final: number;
  feedbackHash: string;
}

const CHANGED = "This grade changed since you opened it — reload to see the current score and text.";
const sameExpected = (e: Expected, final: number, feedbackHash: string) => Math.abs(e.final - final) < 1e-9 && e.feedbackHash === feedbackHash;

function stamp(tx: Tx, grade: Grade, reviewerId: number, score: ScoreRecord, now: Date, acceptOlderSheet = false): void {
  tx.update(grades)
    .set({
      ...(acceptOlderSheet ? { olderSheet: "accepted" as const } : {}),
      reviewStatus: "approved",
      reviewedBy: reviewerId,
      reviewedAt: now,
      reviewNote: grade.editedBy ? grade.reviewNote : null,
      approvedFinal: score.final,
      approvedCommentHash: commentHash(grade.commentStudent),
      approvedFeedbackHash: feedbackHashOf(grade.commentStudent, score),
    })
    .where(eq(grades.id, grade.id))
    .run();
}

/** Sheet statuses that still owe the responses sheet a row (or a reconcile-then-retry) once the grade is approved. */
const OWES_SHEET_ROW: readonly Grade["sheetStatus"][] = ["pending", "failed", "unknown"];

export interface ApproveResult {
  gradeId: number;
  /** false: it was already approved and nothing changed since. */
  approved: boolean;
  /** S51: the reviewer accepted it on the older sheet version it was graded with (it can be published now). */
  acceptedOlderSheet: boolean;
  /** The task appends approved grades to its Google responses sheet and this one has not been sent yet. */
  appendPending: boolean;
}

export interface ApproveOptions {
  /**
   * S51: the grade was made with an older sheet version than the task's assigned one and the reviewer accepts it on
   * that version (a typo-only sheet change, say): it stays on its version and publishes like any approved grade.
   */
  keepOlderSheet?: boolean;
}

/** The older-sheet notice of a grade that the reviewer has not accepted yet; null when there is nothing to accept. */
function unacceptedOlderSheet(tx: Pick<Db, "select">, grade: Grade): OlderSheetNotice | null {
  const notice = olderSheetNotice(tx, grade);
  return notice && !notice.accepted ? notice : null;
}

/**
 * Reviewer: approve one grade, exactly as they saw it (`expected` final score and student-visible text). Idempotent.
 * A grade that changed since it was opened (another admin's adjustment, say) is refused, never approved blind. With
 * `keepOlderSheet`, a grade made with an older sheet version is accepted on that version too (also when it was
 * approved before).
 */
export function approveGrade(db: Db, actor: Actor, gradeId: number, expected: Expected, now: Date = new Date(), opts: ApproveOptions = {}): ApproveResult {
  return db.transaction(
    (tx) => {
      const { grade, reviewer } = loadForReview(tx, actor, gradeId);
      if (grade.reviewStatus === "returned") throw new DomainError("returned", "This grade was returned to the grader — it can be approved after they resubmit.");
      const score = scoreOf(tx, grade);
      if (!sameExpected(expected, score.final!, feedbackHashOf(grade.commentStudent, score))) throw new DomainError("changed_since_opened", CHANGED);
      const appendPending = OWES_SHEET_ROW.includes(grade.sheetStatus);
      const older = opts.keepOlderSheet ? unacceptedOlderSheet(tx, grade) : null;
      if (older) {
        const meta = { gradeId, taskId: grade.taskId, studentId: grade.studentId, rubricVersionId: grade.rubricVersionId, graded: older.graded, current: older.current };
        audit(tx, { actorId: reviewer.id, action: "review.accept_older_sheet", target: `grade:${gradeId}`, meta }, now);
      }
      if (reviewBucket(grade, score) === "approved") {
        if (older) tx.update(grades).set({ olderSheet: "accepted" }).where(eq(grades.id, gradeId)).run();
        return { gradeId, approved: false, acceptedOlderSheet: older !== null, appendPending };
      }
      stamp(tx, grade, reviewer.id, score, now, older !== null);
      audit(tx, { actorId: reviewer.id, action: "review.approve", target: `grade:${gradeId}`, meta: { gradeId, taskId: grade.taskId, studentId: grade.studentId, final: score.final } }, now);
      return { gradeId, approved: true, acceptedOlderSheet: older !== null, appendPending };
    },
    { behavior: "immediate" },
  );
}

export interface ReturnOptions {
  /**
   * S51: the grade was made with an older sheet version; the grader regrades it with the task's assigned version
   * (their answers to unchanged questions are carried over). The note says so on its first line.
   */
  regrade?: boolean;
}

/**
 * Reviewer: send a grade back to the grader with a note (required, except for a regrade, whose first line says what
 * to do); the grader is emailed (student code only).
 */
export function returnGrade(db: Db, actor: Actor, gradeId: number, note: string, now: Date = new Date(), opts: ReturnOptions = {}): void {
  const given = note.trim().replace(/\r\n/g, "\n");
  if (!given && !opts.regrade) throw new DomainError("note_required", "Write a note for the grader — what should they look at?");
  db.transaction(
    (tx) => {
      const { grade, reviewer } = loadForReview(tx, actor, gradeId);
      const older = opts.regrade ? olderSheetNotice(tx, grade) : null;
      if (opts.regrade && !older) throw new DomainError("not_older_sheet", "This grade already uses the task's current grading sheet — return it without a regrade.");
      const text = (older ? `Regrade with the current grading sheet (v${older.current}).${given ? `\n${given}` : ""}` : given).slice(0, NOTE_MAX);
      tx.update(grades)
        .set({
          reviewStatus: "returned",
          reviewedBy: reviewer.id,
          reviewedAt: now,
          reviewNote: text,
          approvedFinal: null,
          approvedCommentHash: null,
          approvedFeedbackHash: null,
          ...(older ? { olderSheet: "regrade" as const } : {}),
        })
        .where(eq(grades.id, gradeId))
        .run();
      const meta = { gradeId, taskId: grade.taskId, studentId: grade.studentId, graderId: grade.graderId, ...(older ? { regrade: { from: older.graded, to: older.current } } : {}) };
      audit(tx, { actorId: reviewer.id, action: "review.return", target: `grade:${gradeId}`, meta }, now);
      const grader = tx.select().from(users).where(eq(users.id, grade.graderId)).get();
      const student = tx.select({ code: students.code }).from(students).where(eq(students.id, grade.studentId)).get();
      const task = tx.select({ title: tasks.title }).from(tasks).where(eq(tasks.id, grade.taskId)).get();
      if (grader?.active && grader.id !== reviewer.id) {
        const data = { studentCode: student?.code ?? "(no code)", taskTitle: task?.title ?? "", reviewerName: reviewer.fullName, note: text, link: `${baseUrl()}/queue/${grade.taskId}` };
        notify(tx, { kind: "review_returned", taskId: grade.taskId, graderId: grader.id, actorId: reviewer.id, dedupeKey: `review.returned:${gradeId}:${now.getTime()}`, mail: { template: "review_returned", data } }, now);
      }
    },
    { behavior: "immediate" },
  );
}

function show(v: unknown): string {
  const text = Array.isArray(v) ? v.join(", ") : typeof v === "string" ? v : "";
  return text.trim() ? text.trim().replace(/\s+/g, " ").slice(0, 80) : "(none)";
}

/** One line per sheet row whose answer differs, plus the comments — what the grader is told about an edit. */
export function describeChanges(rubric: Rubric, before: Readonly<Record<string, unknown>>, after: Readonly<Record<string, unknown>>): string[] {
  const out: string[] = [];
  for (const u of unitsOf(rubric)) {
    if (u.role === "grader_code") continue;
    const a = own(before, u.key);
    const b = own(after, u.key);
    if (JSON.stringify(a ?? null) === JSON.stringify(b ?? null)) continue;
    // the Student item can be corrected since S44: the grader sees both codes
    const label =
      u.role === "student_code" ? "Student code" : u.role === "student_comment" ? "Comment to the student" : u.role === "teacher_comment" ? "Comment to the teachers" : u.row ? `${u.title} — ${u.row}` : u.title;
    out.push(u.options.length > 0 || u.role === "student_code" ? `${label}: ${show(a)} → ${show(b)}` : `${label} changed`);
  }
  return out;
}

export interface EditApproveResult extends SaveGradeResult {
  changes: string[];
}

/**
 * Reviewer: correct a grade and approve the result in one transaction. The new version keeps the original grader,
 * records the reviewer in `editedBy`, and leaves the previous version in the history. The grader is told (an
 * in-app note on the grade plus an email with the changed rows, student code only). `openedGradeId` is the version the
 * reviewer was editing: if the grader resubmitted meanwhile, nothing is saved and the reviewer reloads. `expected` is the
 * final score and student-visible text the page showed: the approval is stamped over the reviewer's own edits only, so if an
 * adjustment or override changed since (another admin, say) the save is refused too — they never saw it.
 */
export function editAndApprove(db: Db, actor: Actor, input: SaveGradeInput & { openedGradeId: number; expected: Expected }, now: Date = new Date()): EditApproveResult {
  return db.transaction(
    (tx) => {
      const task = tx.select({ courseId: tasks.courseId }).from(tasks).where(eq(tasks.id, input.taskId)).get();
      if (!task || task.courseId === null) throw new DomainError("task_not_found", "Task not found");
      const reviewer = assertReviewer(tx, actor, task.courseId);
      assertTaskWritable(tx, input.taskId);
      const before = tx
        .select()
        .from(grades)
        .where(and(eq(grades.taskId, input.taskId), eq(grades.studentId, input.studentId), eq(grades.isCurrent, true)))
        .get();
      if (!before) throw new DomainError("no_grade", "There is no grade to edit yet — grade the student first.");
      if (before.id !== input.openedGradeId) throw new DomainError("stale_grade", "The grader resubmitted while you were editing — reload to see the new version. Nothing was saved.");
      assertReviewableInThisMode(tx, before);
      const seenScore = scoreOf(tx, before);
      if (!sameExpected(input.expected, seenScore.final!, feedbackHashOf(before.commentStudent, seenScore))) throw new DomainError("changed_since_opened", "This grade changed since you opened it — reload; nothing was saved.");
      const saveInput: SaveGradeInput = { taskId: input.taskId, studentId: input.studentId, answers: input.answers, rubricVersionId: input.rubricVersionId, confirmResubmit: true };
      const saved = saveGradeIn(tx, actor, saveInput, now, { editedBy: reviewer.id });
      const rubric = getVersionForGrading(tx as Db, actor, saved.grade.rubricVersionId!);
      const changes = describeChanges(rubric, before.answers, saved.grade.answers);
      const summary = changes.length > 0 ? changes.join("\n").slice(0, 2000) : "Edited by the reviewer.";
      const score = scoreOf(tx, saved.grade);
      const final = score.final;
      // S51: saved on the older sheet version the grade was made with = the reviewer accepts it on that version
      const keptOlder = olderSheetNotice(tx, saved.grade) !== null;
      const stamped = { ...saved.grade, reviewNote: summary, ...(keptOlder ? { olderSheet: "accepted" as const } : {}) };
      tx.update(grades).set({ reviewNote: summary }).where(eq(grades.id, saved.grade.id)).run();
      stamp(tx, stamped, reviewer.id, score, now, keptOlder);
      audit(
        tx,
        { actorId: reviewer.id, action: "review.edit_approve", target: `grade:${saved.grade.id}`, meta: { gradeId: saved.grade.id, previous: before.id, graderId: saved.grade.graderId, taskId: input.taskId, studentId: input.studentId, final, changed: changes.length, ...(keptOlder ? { keptOlderSheet: true } : {}) } },
        now,
      );
      const grader = tx.select().from(users).where(eq(users.id, saved.grade.graderId)).get();
      const student = tx.select({ code: students.code }).from(students).where(eq(students.id, input.studentId)).get();
      const taskRow = tx.select({ title: tasks.title }).from(tasks).where(eq(tasks.id, input.taskId)).get();
      if (grader?.active && grader.id !== reviewer.id) {
        const data = { studentCode: student?.code ?? "(no code)", taskTitle: taskRow?.title ?? "", reviewerName: reviewer.fullName, changes: changes.slice(0, 20), link: `${baseUrl()}/queue/${input.taskId}` };
        notify(tx, { kind: "review_returned", taskId: input.taskId, graderId: grader.id, actorId: reviewer.id, dedupeKey: `review.edited:${saved.grade.id}`, mail: { template: "review_edited", data } }, now);
      }
      return { ...saved, grade: { ...stamped, reviewStatus: "approved", reviewedBy: reviewer.id, reviewedAt: now, approvedFinal: final, approvedCommentHash: commentHash(saved.grade.commentStudent), approvedFeedbackHash: feedbackHashOf(saved.grade.commentStudent, score) }, changes };
    },
    { behavior: "immediate" },
  );
}

/**
 * Send the responses-sheet rows of just-approved grades (per-task toggle, safe-mode rules and retry logic live in
 * `appendGradeToSheet`, which itself refuses anything not approved). A failure is recorded on the grade, never thrown.
 */
export async function appendApproved(db: Db, gradeIds: number[], sheets: Parameters<typeof appendGradeToSheet>[2], now: Date = new Date()): Promise<void> {
  for (const id of gradeIds) await appendGradeToSheet(db, id, sheets, now);
}

export interface HeldGrade {
  row: ReviewRow;
  reasons: string[];
  /** S51: held only because it was made with an older sheet version — "Approve all" may accept it on that version. */
  olderSheetOnly: boolean;
}

export interface ApproveAllPreview {
  /** Submitted grades "Approve all" would approve. */
  approvable: ReviewRow[];
  /** Submitted grades that need a look and are approved one by one. */
  held: HeldGrade[];
}

const olderSheetReason = (o: NonNullable<ReviewRow["olderSheet"]>) => `graded with sheet v${o.graded} (the task uses v${o.current})`;

function heldReasons(row: ReviewRow, live: boolean): string[] {
  const reasons: string[] = [];
  if (!live && !row.isTest) reasons.push("real grade — reviewed in live mode");
  if (row.needsRescore && row.olderSheet) reasons.push(olderSheetReason(row.olderSheet));
  if (row.similarity) reasons.push("high similarity");
  if (row.rotationOverride) reasons.push("rotation override");
  const c = row.counts;
  if (c && c.autoKept + c.edited > 0 && c.edited / (c.autoKept + c.edited) > 0.5) reasons.push("more than half of the checker's rows edited");
  if (live && row.isTest) reasons.push("test grade in live mode");
  return reasons;
}

/**
 * What "Approve all" does for a task: plain submitted grades are approvable; grades changed after approval and returned
 * ones are never part of it; submitted ones that deserve a look are held with the reasons.
 */
export function previewApproveAll(db: Db, actor: Actor, taskId: number): ApproveAllPreview {
  assertAdmin(db, actor);
  const task = db.select({ courseId: tasks.courseId }).from(tasks).where(eq(tasks.id, taskId)).get();
  if (!task || task.courseId === null) throw new DomainError("task_not_found", "Task not found");
  const live = getSafetyMode(db).mode === "live";
  const out: ApproveAllPreview = { approvable: [], held: [] };
  for (const row of collect(db, actor, task.courseId, { taskId }, true)) {
    if (row.bucket !== "to_review") continue;
    const reasons = heldReasons(row, live);
    const olderSheetOnly = row.needsRescore && reasons.length === 1;
    if (reasons.length > 0) out.held.push({ row, reasons, olderSheetOnly });
    else out.approvable.push(row);
  }
  return out;
}

/** A grade as the dialog listed it. */
export interface ShownGrade extends Expected {
  gradeId: number;
}

export interface ApproveAllOptions {
  /** S51: also approve the listed grades held only for an older sheet version, accepting each on its own version. */
  acceptOlderSheet?: boolean;
}

/**
 * Reviewer: approve exactly the grades the "Approve all" dialog listed (see `previewApproveAll`), each as it was shown.
 * Idempotent; one audit entry per grade. Anything the reviewer did not see is never approved: a grade submitted after the
 * dialog opened is simply not in the list, and a listed grade that changed (or was replaced) since refuses the whole
 * batch — nothing is approved — so the reviewer looks again. With `acceptOlderSheet`, grades held only for an older sheet
 * version may be in the list too; they are accepted on their own version.
 */
export function approveAll(
  db: Db,
  actor: Actor,
  taskId: number,
  shown: ShownGrade[],
  now: Date = new Date(),
  opts: ApproveAllOptions = {},
): { approved: number; held: number; acceptedOlderSheet: number; appendIds: number[] } {
  return db.transaction(
    (tx) => {
      const task = tx.select({ courseId: tasks.courseId }).from(tasks).where(eq(tasks.id, taskId)).get();
      if (!task || task.courseId === null) throw new DomainError("task_not_found", "Task not found");
      const reviewer = assertReviewer(tx, actor, task.courseId);
      assertTaskWritable(tx, taskId);
      const preview = previewApproveAll(tx as Db, actor, taskId);
      const olderOnly = new Set(opts.acceptOlderSheet ? preview.held.filter((h) => h.olderSheetOnly).map((h) => h.row.gradeId) : []);
      const current = new Map(collect(tx as Db, actor, task.courseId, { taskId }, false).map((r) => [r.gradeId, r]));
      const todo: ReviewRow[] = [];
      // each grade once, whatever the list says (a repeated id must not be stamped, audited or counted twice)
      const unique = [...new Map(shown.map((s) => [s.gradeId, s])).values()];
      for (const s of unique) {
        const row = current.get(s.gradeId);
        if (!row || row.final === null || !sameExpected(s, row.final, row.feedbackHash)) throw new DomainError("changed_since_opened", "The list changed since you opened the dialog — reload and look again. Nothing was approved.");
        if (row.bucket === "approved") continue; // an earlier click already approved it
        if (!preview.approvable.some((r) => r.gradeId === s.gradeId) && !olderOnly.has(s.gradeId)) throw new DomainError("changed_since_opened", "The list changed since you opened the dialog — reload and look again. Nothing was approved.");
        todo.push(row);
      }
      let approved = 0;
      let acceptedOlderSheet = 0;
      const appendIds: number[] = [];
      for (const row of todo) {
        const grade = tx.select().from(grades).where(eq(grades.id, row.gradeId)).get()!;
        const score = scoreOf(tx, grade);
        const accept = olderOnly.has(grade.id);
        stamp(tx, grade, reviewer.id, score, now, accept);
        if (accept) {
          acceptedOlderSheet += 1;
          const meta = { gradeId: grade.id, taskId, studentId: row.studentId, rubricVersionId: grade.rubricVersionId, graded: row.olderSheet?.graded, current: row.olderSheet?.current, via: "approve_all" };
          audit(tx, { actorId: reviewer.id, action: "review.accept_older_sheet", target: `grade:${grade.id}`, meta }, now);
        }
        audit(tx, { actorId: reviewer.id, action: "review.approve", target: `grade:${grade.id}`, meta: { gradeId: grade.id, taskId, studentId: row.studentId, final: score.final, via: "approve_all" } }, now);
        approved += 1;
        if (OWES_SHEET_ROW.includes(grade.sheetStatus)) appendIds.push(grade.id);
      }
      for (const s of unique) {
        const row = current.get(s.gradeId);
        if (row?.bucket === "approved" && OWES_SHEET_ROW.includes(tx.select({ st: grades.sheetStatus }).from(grades).where(eq(grades.id, s.gradeId)).get()!.st)) appendIds.push(s.gradeId);
      }
      const held = preview.held.length - acceptedOlderSheet;
      audit(tx, { actorId: reviewer.id, action: "review.approve_all", target: `task:${taskId}`, meta: { approved, held, shown: unique.length, acceptedOlderSheet } }, now);
      return { approved, held, acceptedOlderSheet, appendIds: [...new Set(appendIds)] };
    },
    { behavior: "immediate" },
  );
}

/** "Remind me": the reviewer mails themselves "N grades waiting" (once a day, nothing when nothing waits). */
export function remindMe(db: Db, actor: Actor, courseId: number, now: Date = new Date()): { queued: boolean; count: number } {
  return db.transaction(
    (tx) => {
      const reviewer = assertReviewer(tx, actor, courseId);
      const course = assertCourseWritable(tx, courseId);
      const count = collect(tx as Db, actor, courseId, {}, false).filter((r) => r.bucket === "to_review" || r.bucket === "changed").length;
      if (count === 0) return { queued: false, count };
      const day = now.toISOString().slice(0, 10);
      const id = enqueueMail(tx, reviewer.email, "review_digest", { courseName: course.name, count, link: `${baseUrl()}/admin/review` }, { createdBy: reviewer.id, dedupeKey: `review.digest:${courseId}:${reviewer.id}:${day}` }, now);
      if (id) audit(tx, { actorId: reviewer.id, action: "review.remind", target: `course:${courseId}`, meta: { count } }, now);
      return { queued: id !== null, count };
    },
    { behavior: "immediate" },
  );
}

