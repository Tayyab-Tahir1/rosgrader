# S9 brief — worker `rosgrader-s9-review` (Sonnet high) — admin review before publish + S5 follow-ups

**Goal (one line):** a grader's Submit sends the grade to the **reviewing admin**, who approves, returns, or edits
it. Only approved grades can be published to Moodle, and only the reviewer can publish. Also close the S5
re-verification follow-ups.

Read first: `docs/PROGRESS.md` → `docs/PLAN.md` §3 rows "Admin review before publish", "Safe mode", "Admin governance",
"Points", "Moodle push" → `src/lib/grades/**` (save, repo `loadScores`, adjustments, sheet-append) →
`src/lib/publish/**` → `src/lib/safety/**` → `src/lib/auth/{users,governance}.ts` (admin seniority = `adminSince`) →
`src/app/(app)/review/**`, `src/app/(app)/admin/{tasks,settings}/**`, `src/components/rubric/GradingSheet.tsx`,
`src/lib/allocation/queue.ts`, `src/lib/mail/**` (templates, `enqueueMail`).

## Rules
- Cloud session, branch **`s9-review-gate`** from `main` (S5 merged). Draft PR `S9: admin review before publish`.
  No merge, no push to main. Conventional commits, no AI trailers. TDD for `lib/**`, e2e for flows. Files < 800 lines.
  Additive migration (next number after main's latest). No new deps. No network in tests. Synthetic data only.
- Push in slices: (1) S5 follow-ups, (2) review model + reviewer setting, (3) review UI + grader side,
  (4) publish/sheet gating + notifications, (5) screenshots + report.
- Safe mode stays intact. The review flow works fully in safe mode on test grades (approve, return, edit,
  Publish = Dry run). Test grades are still never published or appended in live mode.

## Part A — S5 follow-ups (from the fix-round re-verification; reproduce each with a failing test first)
1. **N1** `lib/safety/mode.ts` Go-live restore picks the highest-id non-test grade, which can be a re-score history
   copy (`lib/rubrics/rescore.ts` inserts the old version with a newer id). Restore **exactly the grade the test
   grade superseded**: record `supersededGradeId` on the grade when saving (additive column), follow it back through
   test grades. Test: re-score R (v1→v2, history copy H) → back to safe → test resubmission → Go live discard →
   R is current, not H.
2. **N2** `lib/grades/adjustments.ts`: in safe mode `setOverride`/`clearOverride`/`removeAdjustment` must **not
   clear real rows**. A test override **shadows** the real one (live `loadScores` ignores test rows, so the real one
   shows again); clearing/removing a real row in safe mode records a test "tombstone" that only applies in safe
   mode. After Go live (discard or keep), the real override/adjustments are exactly as before. Test: the reviewer's
   scenario (real override 9 → safe → test override 3 → Go live → final 9).
3. **N3** `lib/ai/redact.ts:28` email regex is quadratic. Bound it (`[A-Z0-9._%+-]{1,64}@[A-Z0-9.-]{1,253}\.[A-Z]{2,24}`)
   and in `prompt.ts` redact only `text.slice(0, excerptChars + 512)` before cutting. Test: 8 files ×
   `"QUJD".repeat(10000)` builds a prompt in < 500 ms.
4. **N4** Teacher-authored text (`row.options`, row titles, section titles) is **not** run through name redaction.
   2-letter name parts are redacted only for the graded student and only when next to another of their name parts.
   Test: classmate "Min-jun No" → options still contain "No".
5. **N5** Mail send: claim each row with `UPDATE … SET status='sending' WHERE id=? AND status='queued'` before
   sending; a row Go live suppressed mid-pass is not sent. Test.
6. **N6** Publish claims are stamped with `new Date()` at claim time, not the run's start time. Test.
7. **N7** `ai/image.ts`: cut the JPEG at the first `FFD9` after start-of-scan; drop trailing data. Test.
8. Folding: map letters with no decomposed form (`Ł→L, ł→l, Ø→O, ø→o, Đ→D, đ→d, ß→ss, Æ→AE, æ→ae, Œ→OE, œ→oe,
   Þ→Th, þ→th`) before matching. Test with `Łukasz Wałęsa` / `Søren Ørsted`.

## Part B — Admin review before publish (user requirement, 2026-10-01)
1. **Reviewer setting** (per course; it covers all tasks of the course):
   - `courses.reviewerUserId` (additive, nullable).
   - The **effective reviewer** is the chosen user if they are an active admin; otherwise it is the **first admin**:
     the active admin with the earliest `adminSince` (ties broken by user id). Use one pure function
     `effectiveReviewer(db, courseId)` everywhere.
   - **Only the first admin** can change the setting, in Admin → Settings → "Reviewing admin": a picker of active
     admins, audited, and the new reviewer gets an email.
   - If the chosen reviewer stops being an admin or is deactivated, the role falls back to the first admin
     automatically, and a banner is shown to all admins.
   - Archived courses are read-only.
2. **Review state on grades** (additive): `reviewStatus` `submitted | returned | approved`, `reviewedBy`,
   `reviewedAt`, `reviewNote`, `approvedFinal` (final score at approval), `approvedCommentHash`.
   - A grader's Submit sets `submitted`. Grade save already creates a new version; the new version starts as
     `submitted`.
   - **Any later change to an approved grade's final score or student comment** puts it back to `submitted`, with
     the reason "changed after approval". This covers a resubmission, a re-score, an adjustment or override by any
     admin, or a late penalty. Detect it by comparing `approvedFinal` and the comment hash with the current values.
     A change made inside the reviewer's own "Edit and approve" stays approved.
3. **Reviewer actions** (server actions; each re-checks that the actor is `effectiveReviewer`, the course is
   writable, and the grade is still current; each is audited):
   - **Approve**: sets `approved`, `approvedFinal`, and the hash.
   - **Return to grader**: a note is required. The grade becomes `returned`, the grader's queue shows
     "Returned: <note>" at the top, and the grader gets an email. The grader edits and resubmits, which sets
     `submitted` again. Returned grades are not publishable.
   - **Edit and approve**: the reviewer opens the sheet in edit mode (answers, comments, and adjustments with the
     usual reasons). Save creates a new grade version. The original grader stays the grader; record
     `editedBy = reviewer` and keep the previous version in history. The result is approved in the same
     transaction. The grader gets an in-app note and an email: "Your grade for <student>, <task> was edited by
     <reviewer>". The email is a summary of the changed rows, with no student names, using the student code only.
   - **Approve all** (per task): a confirmation dialog shows the count of `submitted` grades that are not "changed
     after approval". It lists the ones it **won't** approve because they need a look: high similarity flag,
     rotation override, edited-auto rows over 50 %, test grades in live mode. Those must be approved one by one.
     Idempotent; one audit entry per grade.
   - The reviewer's **own** grades appear in the same list with an "own grade" chip and use the same actions.
4. **Review UI** `/admin/review`:
   - Visible to all admins. Only the reviewer sees action buttons; other admins see "Reviewer: <name>",
     read-only.
   - Tabs: **To review · Returned · Approved · Changed after approval**. Filters: task and grader.
   - Each row shows: student (code + name), grader, score, auto-kept / edited / manual counts, similarity and
     rotation chips, submitted time.
   - Opening a row shows the grade in view mode with the analysis report and files (reuse the review workspace in
     read-only mode). Buttons: Approve · Return… · Edit and approve. Keyboard: `a` approve, `r` return, `n` next.
   - A nav badge shows the reviewer's to-review count.
   - **Grader side:** after Submit, the grade shows "Waiting for review". The queue chip shows Submitted / Returned
     / Approved / Published. The Returned note sits on top of the sheet.
5. **Publish and outputs gated on approval**:
   - Publish preview gains the statuses **awaiting review / returned / approved / changed after approval**. Only
     approved grades whose current final and comment still match the approval are **ready**.
   - Apply (and Dry run) is allowed only for the effective reviewer. Other admins see the preview read-only with
     "Only <reviewer> can publish".
   - The library `applyPublish` also refuses non-reviewers.
   - **Google responses-sheet append happens on approval** (the approved version), not on grader submit. The
     existing per-task toggle, safe-mode rules and retry logic stay. Edit and approve appends only the final
     approved version, so no correction rows are needed.
6. **Notifications** through the S5 outbox (safe-mode rules apply): grader on return and on edit; new reviewer on
   assignment; optional reviewer digest "N grades waiting" via an admin-triggered "Remind me" (no scheduler).
7. **Tests:**
   - `effectiveReviewer` matrix: none chosen, chosen, chosen then demoted or deactivated, ties.
   - Only the first admin can set the reviewer.
   - Every action refuses non-reviewers, including direct action POSTs by another admin and by a grader.
   - Submit → `submitted`; approve; return → resubmit → approve.
   - An adjustment by another admin after approval → changed after approval → not ready in preview.
   - Re-score after approval → back to review.
   - Edit and approve keeps the grader attribution, history and email.
   - Approve all skips flagged grades.
   - The sheet append fires on approval only, once.
   - `applyPublish` refuses a non-reviewer.
   - Safe mode: the whole flow works with test grades and Publish = Dry run.
   - **e2e:** grader submits → admin B (not the reviewer) can view but sees no buttons → reviewer returns with a
     note → grader sees the note and resubmits → reviewer edits and approves → grader sees "edited by" → publish
     preview shows it ready, and Dry run works in safe mode. Also: first admin changes the reviewer → the old
     reviewer loses the buttons.

## Definition of Done (from `apps/web`; `npm ci` in `services/relay` first; paste in the PR)
`npm run lint` (0 warnings) · `npm run typecheck` · `npm test` · `npm run build` · `npm run test:e2e`; screenshots
of `/admin/review` (list + open grade), the grader queue with Returned / Waiting chips, and the reviewer setting into
`docs/screens/` (1440, light and dark).

## Reply
Draft PR description: DoD outputs, migration, screens, deviations/skips and why, questions.
