# Publishing final grades to Moodle

Admin → **Tasks → (task) → Publish** (`/admin/tasks/<id>/publish`). Admin-only; nothing is automatic.

## What gets sent

For each student: the **final score** (`override ?? rubric score + adjustments`, never below 0 unless the task allows
it) and the **comment to the student**. With **Include adjustments (with reasons) in the comment** ticked, the
point adjustments (and an exceptional override) are appended with their reasons. One call per student:
`mod_assign_save_grade` with `applytoall=0`, `attemptnumber=-1` (the latest attempt), comment format plain text.
The call uses **the acting admin's own Moodle token** (the one captured at their Uni-ID sign-in), so Moodle records
that admin as the grader. The page reads the assignment (`mod_assign_get_assignments`) for the grade maximum.

## The preview

| Status | Meaning |
|---|---|
| Ready | Has a final score, never published. |
| Changed since published | Published before; the score or comment is different now (re-published on the next Apply). |
| Published | Already in Moodle and unchanged — skipped. |
| No grade | Nothing to publish yet. |
| Needs re-score | The grade was made with an older grading-sheet version than the task uses (re-score it under Grading sheets first). |
| Test grade — excluded | Saved while safe mode was on; never published once the app is live. |
| No Moodle id / Out of range / Not gradable | The student has no Moodle id (sync the course); the score is above Moodle's maximum or negative; the Moodle assignment grades with a *scale* or has no grade. Fix in Moodle or in the grade, then re-open the page. |

**Apply** sends every Ready/Changed student, one at a time. A failure for one student doesn't stop the others:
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
