# S9 fixes — worker `rosgrader-s9-review` (same cloud session, branch `s9-review-gate`)

Supervisor fresh-clone verification of `8b28f17`: lint ✓ (0 warnings) · typecheck ✓ · 87 files / **929 tests** ✓ ·
build ✓ · **81 e2e** ✓. Independent review (Opus): authorization holds (no direct way for a grader or a non-reviewer
admin to approve, publish, append or change the reviewer). 0 CRITICAL, 1 HIGH, 4 MEDIUM, 5 LOW, all reproduced with
tests. TDD (failing test with the exact scenario first), full DoD, and a "Fix round 1" section in the PR description
(item → commit → test). Same rules as `S9-review-gate.md`. Rebase on `origin/main` first.

**This is the last cloud round for this project.** Finish everything here: no follow-ups get moved to a later
session.

## Answers to your questions
1. Yes: the reviewer approves their own grades with the same actions (user decision). Keep the "own grade" chip.
2. Yes: **Approve all** also holds grades that need a re-score. List them with the other holds.
3. No: Returned grades don't count in the reviewer's badge.

## HIGH
1. **Text that reaches Moodle can change after approval** (`lib/review/state.ts`, `publish/preview.ts`,
   `publish/feedback.ts`). The approval covers only `final` and the student comment, but with "include adjustments"
   the feedback also carries every adjustment and override reason.
   - Store `approvedFeedbackHash = sha256(buildFeedback({comment, adjustments, override}, includeAdjustments=true))`
     (the full student-visible text, whatever the toggle), and compare it in `reviewBucket` together with `final`.
   - Any change to a reason, or a +2/−2 pair with new reasons, then goes to "changed after approval".
   - Tests: the reviewer's two repros (override with the same value and new reason; ±2 adjustments after publish).

## MEDIUM
2. **`editAndApprove` doesn't check the version the reviewer opened** (`lib/review/review.ts`,
   `admin/review/actions.ts`).
   - Pass the opened `gradeId` from the sheet. Inside the transaction, throw `stale_grade` if the current grade id
     differs.
   - The UI says "The grader resubmitted while you were editing — reload to see the new version"; nothing is saved.
   - Test: v1 open → grader resubmits v2 → save is refused and v2 is untouched.
3. **N1 regression for test grades saved before 0014** (`lib/safety/mode.ts`, migration).
   - Backfill `superseded_grade_id` in a new additive migration: for each test grade, the real grade of the same
     task and student with the greatest `created_at < T.created_at`, lowest id on ties.
   - Use the same rule as the fallback in `supersededRealGrade` when the chain ends at NULL.
   - Test: the reviewer's "legacy" repro.
4. **A stale reviewer comes back when re-promoted** (`lib/review/reviewer.ts`, `lib/auth/users.ts`). Store
   `reviewerChosenAt`, and accept the chosen user only if their current `adminSince <= reviewerChosenAt`.
   Otherwise fall back to the first admin. Test: choose C → C steps down → C promoted again by another admin →
   effective reviewer is still the first admin.
5. **Approve stamps what is current at click time, not what the reviewer saw** (`approveGrade`, `approveAll`).
   - The page sends the expected `final` plus the feedback hash for Approve, and the exact grade id list shown in
     the dialog for Approve all.
   - The server refuses on any mismatch ("changed since you opened it — reload") and never approves ids that
     weren't shown.
   - Tests: an adjustment by another admin between open and Approve → refused; a grade submitted after the Approve
     all dialog opened → not approved.

## Safe mode and review actions (supervisor decision)
6. In safe mode, review actions (approve, return, edit and approve, approve all) on **non-test** grades are refused:
   "Real grades are reviewed in live mode." This matches N2's rule that safe mode never changes real data. Test
   grades go through the whole flow as before. Tests for both.

## LOW
7. **L1:** a second Return emails its note too. Put `reviewedAt` in the dedupe key. Test.
8. **L2:** the 0015 backfill marks grades with `publishedAt` as `approved` (`approvedFinal` and hashes computed in the
   migration step, or on first read if SQL can't compute them). Unpublished existing grades stay `submitted`.
   Document this in the PR.
9. **L3:** on approve, an approved grade whose `sheetStatus` is `failed` or `unknown` also takes the normal
   reconcile-then-retry path. Test.
10. **L4:** publish re-checks `assertReviewer` per student, inside each claim transaction. Test: a reviewer change
    mid-run stops the remaining students.
11. **L5:** the nav badge uses a lightweight count query: no report JSON, no similarity or rotation lookups. Add a
    test that it issues no query on `analysis_runs`.

## Definition of Done (from `apps/web`; `npm ci` in `services/relay` first; paste in the PR)
`npm run lint` (0 warnings) · `npm run typecheck` · `npm test` · `npm run build` · `npm run test:e2e`.
