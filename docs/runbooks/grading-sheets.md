# Grading sheets

Every task has one grading sheet, and every grader of that task uses it. Only admins change sheets; graders just
grade. Graders never see the form link or any setup. A task without a sheet shows "No grading sheet assigned".

## Load a task's sheet in one step

1. Open **Tasks → Configure** (the task's **Settings** tab).
2. Under **Links**, paste the Google Form's link into **Google Form link**. Use the published link
   (`…/forms/d/e/<id>/viewform`) or a `forms.gle/…` short link.
3. Click **Load sheet**. In one step, the app:
   - saves the link;
   - reads the public form;
   - creates the sheet (or updates its draft);
   - publishes it;
   - makes it the task's sheet.

   Graders see it immediately.
4. The public form has no points, so the sheet usually loads with 0 points. The message then says "Loaded — set
   the points".
   - Click **Set the points**, then **Edit (new version)**.
   - Enter the points. You have two ways to do this:
     - **Quick fill** on a grid: "Yes" = +x and every other option = 0, on all rows.
     - **Typing:** **Enter** jumps to the next points field.
   - The header shows the sheet's maximum.
   - Click **Publish**, then **Use for <task> now** in the same dialog.

If a Google service account is configured and the task has a responses sheet, points from the sheet's **Numeric** tab
are applied automatically (see `google-service-account.md`).

**Several tasks at once:** on **Tasks**, each row shows its sheet status:

| Status | Meaning |
|---|---|
| Sheet vN | Loaded and in use. |
| Sheet vN · points missing | Loaded, but every option is still worth 0. |
| Not loaded | No sheet yet. |
| Link broken: <reason> | The last load failed. It clears on the next successful load. |

- **Load** on a row loads that task from its saved link.
- **Load all** loads every task that has a link but no sheet. It goes one task after the other, shows a progress
  list, and continues past broken links.

## Update a sheet from its link

After the Google Form changes, open the task's **Settings** (or the sheet in **Grading sheets**) and click
**Update from link**. There are four possible outcomes:

- **Nothing changed:** nothing is written. Points you set in the app never count as a change.
- **The form changed:** the app shows what was added, removed or renamed and makes a new version.
  - Points you set carry over to every question and option that is still there. New ones start at 0.
  - The new version is **not** used until you click **Use the new version**.
  - Grades already given keep the version they were made with. **Set the points · re-score existing grades** opens
    the version, where you can preview a re-score.
- **The draft was edited in the app:** you choose **Keep my edits** (the form is not applied) or **Replace with the
  form** (points carry over). A draft is never overwritten silently.
- **Another task uses the same sheet:** the result says "Also used by: …". Only the task you are on moves. Each
  other task has its own **Move <task> too** button.

## Grades made with an older version (typo fixes)

When a task moves to a new sheet version, grades already given stay on the version they were made with. Publish
holds them as **Needs re-score** until one of these settles them:

- **Approve on v<n>** (the reviewer, on the grade): the grade stays on its version and is approved. It publishes like
  any approved grade, and a later re-score leaves it alone. Use it when the new version only fixed wording.
  **Edit** on such a grade corrects it on its own version and approves it the same way.
- **Approve all** (the reviewer, Review tab) lists these grades as held; tick **Also approve the N grades made with an
  older sheet version** to approve them on their own versions too. A grade held for any other reason as well is
  still approved one by one.
- **Return… → Regrade with the current sheet** (the reviewer): the grader gets the grade back on the version the
  task now uses, with their answers to unchanged questions already filled in. The note is optional; its first line
  says "Regrade with the current grading sheet (v<n>)." The grader can't resubmit it on the older version.
- **Re-score grades** (an admin, in the sheet editor): moves the grades to the new version where every answer still
  fits, as before. Grades the reviewer accepted on their own version are counted and skipped.

### Fix wording without a new version

To fix a typo without making a new version at all, open the published version in **Grading sheets** and click
**Fix wording**. Every title, description, option, column and row label of that version can be corrected in place:

- The version number stays, so grades made with it stay on it and need no re-score. Scores don't change.
- Points, options, questions, `required` and grader/student code lists can't change here. The server refuses
  anything but wording, so use **Edit (new version)** for those.
- The answer keys (the responses-sheet header, the checker's rows) stay as they were. A fixed option or column label
  keeps its old label as a former label, so the checker's suggestions still match it. Answers stored with grades,
  their history copies and open drafts are relabelled with it.
- A sheet loaded from a Google Form keeps the form's wording. **Update from link** shows the difference until you fix
  the form too.
- A version used by an archived course can't be changed.

Audit entries: `review.accept_older_sheet`, `review.return` (with `regrade`), `rubric.text_fix` (each change with
before and after).

Every load, update, publish and assignment is in the audit log (`rubric.load_sheet`, `rubric.update_from_link`,
`rubric.publish`, `rubric.assign`). A failed load is logged as `rubric.load_failed`, with the reason. A failed
load leaves nothing behind: no draft, no version and no link change.

## Bonus parts and comment fields on the sheet

A section, question, grid or grid row whose title has the word "bonus" ("[Bonus] …", "Bonus task 1: …") is a bonus
part: graders see it tinted magenta with a **Bonus** chip, and the points show the compulsory part, the bonus part
and the total (at most 100) apart. The comment fields are tinted cyan with **To the student** / **To the teachers**.
A field counts as the comment to the student when its role says so (the sheet editor), or, when no field has that
role, when it is the only long text whose title says "comment" and not "teacher".

