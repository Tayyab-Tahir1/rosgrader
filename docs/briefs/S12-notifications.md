# S12 brief — worker `rosgrader-s12-notify` (Sonnet high, local session) — notifications: in-app + email

**Goal (one line):** everyone learns about what concerns them, in the app and by email, without being spammed.
A grader who gets students from an admin hears about it right away, in one email per admin action.

**Starts after S10 is merged** (it can run in parallel with S11: disjoint paths except `db/**` migrations, where
the later one renumbers on rebase). Read first: `docs/PROGRESS.md` → `docs/PLAN.md` §3 rows "Notifications",
"Email (2026-09-30)", "Safe mode", "Allocation (updated)", "Admin review before publish" →
`src/lib/mail/**` (outbox, templates, worker, notify) → `src/lib/allocation/{board,distribute,drops,queue}.ts` →
`src/lib/review/**` (existing return/edit/digest mails) → `src/lib/moodle/sync.ts` (where resubmissions are
detected) → `src/app/(app)/profile/**` (reminder opt-out from S5) → `src/components/shell/**`.

## Rules
- Local session, branch **`s12-notifications`** from `main`, worktree
  `/Volumes/PortableSSD/Projects/IAS0220_grading-s12`. Draft PR `S12: notifications`. No merge, no push to main.
  Conventional commits, no AI trailers.
- Allowed paths:
  - `apps/web/src/lib/notify/**` (new);
  - `apps/web/src/lib/mail/**` (templates and digest);
  - `apps/web/src/lib/allocation/{board,drops}.ts` and `apps/web/src/lib/moodle/sync.ts`: **emit hooks only**,
    one call after commit, no behaviour change;
  - `apps/web/src/lib/review/**`: route the existing mails through notify;
  - `apps/web/src/app/(app)/{notifications,profile}/**`;
  - `apps/web/src/app/(app)/admin/tasks/**`: the grade-by date field only;
  - `apps/web/src/components/{shell,notify}/**`;
  - `apps/web/src/lib/db/**` (additive migration);
  - `apps/web/e2e/**`.
- No new deps. TDD. No network in tests. Synthetic data. Files < 800 lines.
- **Mail always goes through `enqueueMail`**, so the safe-mode rules (suppressed unless allowlisted) apply
  automatically. Never call the transport directly.
- **Privacy:** emails name students by **student code** only (as S9's mails do), never by name or email. The app's
  notification page can show names to users who may see that student.

## Design
1. **Model** (additive migration):
   - `notifications`: id, userId, kind, title, body, link, data JSON, createdAt, readAt, emailedAt, digestAt,
     dedupeKey (unique per user).
   - `notification_prefs`: userId, kind, `mode email_now | digest | app_only`. Defaults are in code.
   - `courses` (or `tasks`): optional `gradeByAt` per task.
2. **`lib/notify`:**
   - `notify(db, {userIds, kind, title, body, link, data, dedupeKey})` writes rows **inside the caller's
     transaction**.
   - After commit, a dispatcher sends `email_now` kinds through the outbox (respecting prefs and mandatory kinds).
   - One digest per user per day at 07:30 Europe/Tallinn, using the in-process timer pattern from the mail worker.
     It is idempotent across restarts (no double digest), groups by kind, and links to the notifications page.
3. **Events** (each with a test that it fires once, for the right people, with the right counts):
   - **assigned**: Distribute, Distribute new and reassign (from the drops pool or a manual move) produce **one
     notification and one email per affected grader per action**: "You have N new students in <Task>. Grade by
     <date>", with a link to the queue. Admins who assign to themselves get it too (in-app only by default).
   - **unassigned**: a student moved away from you: "<code> in <Task> was moved to another grader by <admin>".
   - **resubmitted**: Moodle sync sees a newer submission version for a student assigned to you (ungraded or
     graded): "<code> resubmitted <Task>; re-check needed".
   - **returned / edited**: S9's mails go through notify, so they appear in the bell too. Mandatory email.
   - **grade_due**: a task with `gradeByAt`; at 2 days before and on the day, graders with remaining students get
     "N students left in <Task>, due <date>". It is skipped when nothing is left. It replaces nothing: the
     admin's manual "Remind graders" stays.
   - **Admins:** `drop_needs_reassign` (to all admins: "<grader> dropped <code> in <Task>"), `review_waiting` (to
     the effective reviewer; see item 3a), `invite_accepted` (to the inviter, app only by
     default).
   - Governance mails stay as they are (S5) and also appear in the bell.
3a. **`review_waiting`: once per task, never daily or per grade** (user decision 2026-10-02):
   - Fires **when the task is complete for review**: every student of that task who needs grading (S4's eligibility:
     submitted, not on extension, not excluded) has a current submitted or approved grade. No `to do`, no `in
     progress`, no drop awaiting reassignment. Message: "Task 4.1 is fully graded: 52 grades waiting for your
     review", linking to `/admin/review?task=…`.
   - **Or on the task's grade-by date** (morning, Europe/Tallinn), if it hasn't fired yet: "Task 4.1 is due today:
     40 grades waiting for review, 12 students not graded yet (by grader: …)".
   - At most **one** per task per completion. If the task becomes incomplete again (a resubmission or new
     submission) and later complete again, it may fire again, once (dedupe key = task + completion generation).
     The grade-by-date message fires at most once per task.
   - It is **not** part of any daily digest. S9's manual "Remind me" stays as is.
   - Tests: no mail while students remain; exactly one when the last grade is submitted; one on the grade-by date
     when incomplete; none on that date if the completion message already went; it re-fires once after a
     resubmission makes the task incomplete and then complete again.
4. **UI:**
   - A bell in the top bar with an unread count (cheap query) and a popover of the latest 8.
   - A `/notifications` page: tabs Unread and All, mark read or all read, filter by kind. Items link to the queue,
     student or review.
   - Profile → **Notifications**: a per-kind mode (email now / daily digest / app only). Mandatory kinds are shown
     locked, with the reason.
   - Admin → Tasks: a "Grade by" date field.
   - Accessible: the bell has an aria-live count and keyboard support.
5. **Safe mode:** in-app notifications always work. Emails follow the outbox rules (suppressed and visible in
   `/admin/outbox` unless allowlisted). Test that a Distribute in safe mode creates in-app notifications and
   **suppressed** emails only.

## Tests
- Unit:
  - `review_waiting` per item 3a (all five cases);
  - one email per grader per Distribute (not per student), with the right N;
  - a reassign notifies both the new and the old grader;
  - a resubmission is detected once per version;
  - grade-due fires at −2 days and on the day, never twice, and is skipped when done;
  - prefs are honoured and mandatory kinds forced;
  - the digest is idempotent across restarts and groups correctly;
  - dedupe works;
  - safe mode suppresses mail;
  - no student names or emails appear in mail bodies (checked against a synthetic fixture with names).
- **e2e:** an admin distributes, so the grader's bell shows "N new students" and the outbox has one mail per grader
  (suppressed in safe mode, visible); the grader marks it read; a pref changed to digest means no immediate mail.

## Definition of Done (reply to `rosgrader-grading-hub`, paste in the PR)
From `apps/web` (`npm ci` in `services/relay` first): `npm run lint` (0 warnings) · `npm run typecheck` · `npm test` ·
`npm run build` · `npm run test:e2e`. Screenshots (1440 and 390 mobile, light and dark): the bell popover, the
notifications page, the Profile notification settings, and the assignment email (HTML render from `/admin/outbox`).
