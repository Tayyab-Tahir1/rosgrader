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

Every load, update, publish and assignment is in the audit log (`rubric.load_sheet`, `rubric.update_from_link`,
`rubric.publish`, `rubric.assign`). A failed load is logged as `rubric.load_failed`, with the reason. A failed
load leaves nothing behind: no draft, no version and no link change.
