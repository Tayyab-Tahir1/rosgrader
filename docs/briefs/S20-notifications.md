# S20 brief — worker `rosgrader-s20-notify` — notifications (a reduced S12, with the user's choices)

**Base.** Follow `docs/briefs/S12-notifications.md` (read it fully). Where this brief differs, this brief wins.

**User decisions (2026-10-03).**
- Mail goes through the dedicated Gmail no-reply. It is configured on newpc and tested: an invite was delivered.
- **Email** these events:
  1. **students assigned to me**: one email per grader per action, grouped;
  2. **resubmission / reopened**;
  3. **reviewer summary**: once per task, when every needs-grading submission of that task is submitted, or on the
     grade-by date. Never daily, never one per grade;
  4. **grade returned** to the grader (the template exists);
  5. **grading-deadline reminder**: 2 days before the grade-by date and on the day.
- `unassigned` and other informational events are **in-app only**: a minimal `/notifications` list and a small unread
  count in the top bar.
- Each person can switch each email kind off in Profile → Notifications. Governance mail stays mandatory for admins.

## Setup
- Branch **`s20-notifications`** (worktree `/Volumes/PortableSSD/Projects/IAS0220_grading-s20`).
- Start with `git fetch origin && git merge --no-edit origin/main`. **S19 must be merged first.** The supervisor
  tells you when; until then, read and plan only.
- Draft PR "S20: notifications".
- Rules as in S18/S19:
  - TDD, synthetic data, no network in tests;
  - no merge, no force push, no AI trailers;
  - never touch newpc, never read `.env` files;
  - files under 800 lines.

**Allowed paths:**
- new `apps/web/src/lib/notify/**`
- `apps/web/src/lib/mail/**`
- `apps/web/src/lib/review/**` (routing to notify only)
- emit-only hooks in:
  - `apps/web/src/lib/allocation/{board,distribute,drops}.ts`
  - `apps/web/src/lib/moodle/sync.ts` (resubmitted/reopened detection)
  - `apps/web/src/lib/auth/gate.ts` (`invite_accepted` → in-app for admins)
- `apps/web/src/app/(app)/profile/NotificationsForm.tsx` and the profile page section
- `apps/web/src/app/(app)/notifications/**` (new)
- the top-bar unread count in `apps/web/src/components/shell/**`
- `apps/web/src/app/(app)/admin/tasks/[task]/settings/**` (grade-by date field)
- `apps/web/src/app/(app)/admin/outbox/**`
- `apps/web/src/lib/db/**` (additive migration, next free number after main)
- `apps/web/e2e/**`
- `docs/runbooks/**`

## Build
1. **Migration:**
   - `notifications` (in-app: userId, kind, payload, readAt, createdAt)
   - `notification_prefs` (userId, kind, emailEnabled)
   - `tasks.grade_by_at`
   - Migrate the existing `users.reminders_opt_out` into prefs. Keep the column; it may be dropped later.
2. **`lib/notify`:** one `notify(db, event)` entry point.
   - It decides in-app and/or email per kind and per prefs.
   - Email goes through `enqueueMail` with a `dedupeKey`:
     - assigned: per grader per action id;
     - review_waiting: per task;
     - grade_due: per task per stage;
     - resubmitted: per submission version.
   - Safe-mode gating stays inside `enqueueMail`, unchanged.
   - **Emails identify students by code only**, never by name or email.
   - Links use `ROSGRADER_BASE_URL`.
3. **Events.**
   - **Hooks:**
     - allocation actions (assign, move, distribute) → `assigned` for the grader who received students; one email
       per action listing the count and the task;
     - sync detects a new submission version, or the status becomes `reopened`, for an allocated student →
       `resubmitted`, sent to that grader.
   - **`review_waiting`:** computed by a check that runs on the existing mail-worker tick (in-process). It fires once
       per task when every needs-grading submission is submitted for review, or when `grade_by_at` is reached.
   - **`grade_due`:** the same tick, 2 days before `grade_by_at` and on the day.
   - **`review_returned`:** route the existing template through `notify`.
4. **Profile → Notifications:** one checkbox per email kind, each with a one-line explanation.
5. **`/notifications`:** a list of the user's in-app notifications with "mark all read"; unread count in the top bar.
6. **Outbox auto-refresh (user request):** while any row is queued, `/admin/outbox` refreshes itself every 5 s with
   `router.refresh()` and no full reload. It stops when nothing is queued. Pause it while the tab is hidden.
7. **Task settings:** a "Grade by" date field. Default: due date + 7 days. It is shown to the grader in the queue.

## Tests
- **Unit:**
  - each event → the right recipients, prefs respected, `dedupeKey` prevents duplicates;
  - safe mode → suppressed rows only (an allowlisted address is delivered);
  - emails never contain a student name or email (assert on the rendered HTML and text);
  - `review_waiting` fires once at completion and once at the grade-by date, never twice;
  - `grade_due` stages;
  - migrating the prefs from `reminders_opt_out`.
- **e2e:**
  - distribute → the grader's in-app notification plus an outbox row;
  - Profile toggle off → no email for that kind;
  - the outbox auto-refresh flips Queued → Sent without a reload. Use the dev transport.

## Definition of Done
- In `apps/web`, all pass: lint (0 warnings), `npm run typecheck`, `npm test`, `npm run test:clock`, build,
  test:e2e (both configs).
- From the repo root: `npm run test:deploy`.
- Run a security-reviewer pass and fix what it finds.
- Reply to the supervisor (`rosgrader-grading-hub`, or whichever session dispatched you) with the PR number, head sha,
  command tails, findings and screenshot paths.
