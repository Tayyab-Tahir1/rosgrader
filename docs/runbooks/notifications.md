# Notifications (S20)

Everyone hears about what concerns them, in the app and by email, without being spammed. Mail goes through the
outbox (`/admin/outbox`) and the dedicated no-reply Gmail account (see `gmail-noreply.md`); safe mode applies as for
every other mail: only addresses in `ROSGRADER_SAFE_MAIL_TO` are delivered, the rest is kept as "suppressed".

## What is sent

| Kind | Who | In the app | Email | When |
|---|---|---|---|---|
| Students assigned | the grader who received students | yes | yes | Distribute, Distribute new, Rebalance, a manual move: **one per grader per action**, with the count |
| Moved away | the grader who lost a student | yes | no | a manual move |
| Resubmitted / reopened | the grader holding the student | yes | yes | the Moodle sync sees a new version of submitted work, or the status becomes *reopened* (once per version) |
| Grade returned / edited | the grader | yes | yes | the reviewer returns a grade with a note, or edits and approves it |
| Grades waiting for review | the course's reviewing admin | yes | yes | see below |
| Grading deadline | graders with students left | yes | yes | 08:00 Tallinn two days before the grade-by date, and 08:00 on the day |
| Dropped student | every other active admin | yes | no | a grader drops a student |
| New user | every active admin | yes | no | an invitation is redeemed |
| Admin votes | admins | — | always | unchanged (S5), not switchable |

Nobody gets an email about their own action (an admin who distributes and receives students sees it in the app only).
Emails identify students by **code only**, never by name or email; links use `ROSGRADER_BASE_URL`.

## Grades waiting for review

At most one message per task "completion":

- **Fully graded**: after the task's due date, every submission that needs grading has a current grade that is not
  returned, no student with a running extension is still ungraded, and at least one grade waits for review.
- **Grade-by date**: from 08:00 Tallinn on the grade-by date, if no "fully graded" message went: "N waiting, M not
  graded yet", with the graders who still have work.
- Only a **new or resubmitted Moodle submission** (or one whose extension ended) re-arms it: once the grader has graded
  that too, the "fully graded" message may go once more. Grade saves, rescores, returns and the reviewer's own *Edit
  and approve* never trigger it again.
- **Tasks more than 7 days past their grade-by date are not checked at all** (no late "fully graded" message — the
  grade-by-date message already went). Tasks of archived courses and tasks removed from Moodle are skipped too. A task
  with neither a due date nor a grade-by date still gets the "fully graded" message (only the date-based messages need
  a date).

## Grade-by date

Admin → Tasks → a task → **Settings → Grade by**. Empty = the Tallinn day 7 days after the Moodle due date. Graders see
it in their queue. It is always a whole day in Europe/Tallinn (it ends at 23:59), so the 08:00 "on the day" reminder
always has its morning. Moving the date arms the deadline reminders again for the new date.

## Switching email off

Profile → Notifications: one checkbox per email kind. The in-app notification always appears. The old "grading
reminders" opt-out (`users.reminders_opt_out`) became the *Grading-deadline reminders* switch (migration 0019); it also
covers the admin's manual "Remind graders". The column is kept in step for now.

## Where it runs

- Events from admin actions, the Moodle sync, the review and the sign-in are written in the same transaction as the
  action (`lib/notify`).
- The review and deadline checks run on the in-process mail sender's 30-second tick (`lib/notify/tick.ts`), so a mail
  can take up to ~30 s to leave. `/admin/outbox` refreshes itself every 5 s while anything is queued.
- Everything is idempotent, so restarts and repeated ticks never send twice. The **`notifications` table is the dedupe
  source of truth** (not `mail_outbox.dedupe_key`): a mail is queued only when its notification row is written for the
  first time, so pruning old outbox rows never re-sends anything. Any retention of `notifications` must keep the rows
  of live tasks.
- A mail that cannot be queued (bad address, missing secret key, …) is skipped and logged; the action that caused it
  (Distribute, a sync, a return) still succeeds and the in-app notification stays.
