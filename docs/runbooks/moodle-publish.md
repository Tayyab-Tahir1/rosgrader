# Publishing final grades to Moodle

Admin → **Review → Publish** (`/admin/review?tab=publish&task=<id>`). Since S46 this is the only place; the old
**Tasks → (task) → Publish** link redirects here. Admin-only, and only the course's reviewing admin can press Publish.
**Approving a grade sends nothing to Moodle**: approved grades wait on this tab until they are published (the tab's
badge counts approved grades never sent).

## Choosing who is sent

The tab shows one task at a time (the task menu says how many approved grades of each are not in Moodle yet). Every
Ready / Changed student starts **ticked**; untick anyone who should wait, or use the header box for all or none.
**Publish to Moodle (N)** (or **Dry run (N)** in safe mode) sends exactly the ticked students; the server re-checks
each one, so a stale page can't send a student who is no longer sendable.

## TA meetings

Each row shows the student's TA meeting **for that task** (only meetings logged for the task count; "General / other"
never does): attended with the rating and TA, absent, or none. A student who would go out without an attended
meeting is **flagged red**.

**Only students who attended a TA meeting** (the switch, saved per course, reviewing admin only, audited) holds every
student without an attended meeting for the task: *Held: no TA meeting*, not tickable. Next to it, **with a TA rating
of at least N/10** also holds attended students rated below N, or not rated (*Held: TA rating too low*). Both apply
only while the switch is on. Students already published and unchanged stay *Published*. Logging the meeting (or
turning the switch off) releases them. The Review list flags the same students red.

## What gets sent

For each student: the **final score** (`override ?? rubric score + adjustments`, never below 0 unless the task allows
it) and the **comment to the student**. With **Include adjustments (with reasons) in the comment** ticked, the
point adjustments (and an exceptional override) are appended with their reasons. One call per student:
`mod_assign_save_grade` with `applytoall=0`, `attemptnumber=-1` (the latest attempt), comment format plain text.
The call uses **the reviewing admin's own Moodle connection** when it works, else **another connected admin's**
(those whose connection can call `mod_assign_save_grade` first): publishing works as long as some admin's Moodle is
connected. Moodle records the grade under the account used; the tab names it, and the run's audit entry
(`publish.apply`) stores `moodleAccountUserId` and `via` (`own` / `fallback`). An account Moodle refuses as expired
is marked expired (its owner is alerted) and the next one is tried. The page reads the assignment (`mod_assign_get_assignments`) for the grade maximum.

## The preview

| Status | Meaning |
|---|---|
| Ready | Has a final score, never published. |
| Changed since published | Published before; the score or comment is different now (re-published on the next Apply). |
| Published | Already in Moodle and unchanged — skipped. |
| No grade | Nothing to publish yet. |
| Needs re-score | The grade was made with an older grading-sheet version than the task uses. The reviewer approves it on that version (**Approve on v<n>**), returns it for a regrade, or an admin re-scores it under Grading sheets. See grading-sheets.md "Grades made with an older version". |
| Test grade — excluded | Saved while safe mode was on; never published once the app is live. |
| Awaiting review / Returned / Changed after approval | Not approved (or changed since): approve it on Review first. |
| Held: no TA meeting / Held: TA rating too low | The TA-meeting switch is on (see above). |
| No Moodle id / Out of range / Not gradable | The student has no Moodle id (sync the course); the score is above Moodle's maximum or negative; the Moodle assignment grades with a *scale* or has no grade. Fix in Moodle or in the grade, then re-open the page. Since v1.12 a sheet with bonus parts can't push a score above the maximum (see below), so "Out of range" means an admin's override above it, or a maximum changed in Moodle since the last sync. |

**Publish** sends the ticked Ready/Changed students, one at a time. A failure for one student doesn't stop the others:
that row shows *Last attempt failed: …* with a **Retry** button (and the next Apply retries it too). Re-running
Apply is safe — already-published, unchanged students are skipped, so nothing is sent twice. Every attempt is stored
per student (score, comment, result) and the run is in the audit log; a successful publish sets the grade's
`publishedAt`.

Archived courses (and assignments removed from Moodle) are read-only: the preview shows, Apply is disabled.

## Marking workflow

If the assignment uses *marking workflow* (detected from `markingworkflow`), grades are saved but students can't see
them until the state is **Released**. The page says so and offers a *Marking workflow state* menu; the default,
**Leave unchanged**, sends an empty `workflowstate` (so the existing state is not touched). Choose *Released to
students* only when you want publishing to also release the grades. Without marking workflow the state is never sent.

## Safe mode

While safe mode is on (see `safe-mode.md`) the same preview is shown but **Apply becomes Dry run**: per student it
records "would send grade X, feedback Y" in the publish log, makes **no Moodle request** and sets no `publishedAt`.
Courses listed in `ROSGRADER_SAFE_MOODLE_COURSES` (a sandbox course) get the real **Publish**, even in safe mode.
In live mode, test grades are always excluded.

## Bonus parts and the maximum

A grading sheet may be worth more than the Moodle assignment's maximum (bonus parts). The app reads each assignment's
maximum at every course sync, and a final score (sheet points plus adjustments) never goes above it. Bonus points only
fill points lost elsewhere: 85 + 5 bonus = 90, and 100 + 5 bonus = 100. The score breakdown on the grade shows a
**Task maximum** line when the cap applied. An admin's override is taken as set. A task synced before v1.12 has no
known maximum until its course syncs again.

Since v1.13 no task counts more than 100, also when Moodle's maximum is unknown or higher. A sheet with a bonus part
shows its compulsory part, its bonus part and the capped total apart: in the sheet header, in the Submit summary, in
the score breakdown and in the grades table.

### Comments that did not reach Moodle (Task 6.x)

Sheets whose comment field was not recognised as the comment to the student (Task 6.1 and 6.2: "Comments: reasons
for losing points or else") stored no comment, so their grades went to Moodle without one. v1.13 recovers the
comments once, at the first start after the update (audit action `grades.comments_recovered`). Approvals stay. On
the publish page those grades then show as updates: publish the task again to send the comments.

