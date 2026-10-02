# S17 brief — worker `rosgrader-s17-sheets` — grading sheets in one step

**Why:** Getting a task's grading sheet into use from a Google Form link takes too many steps today:
1. Task Settings → Links only saves the link.
2. Grading sheets → New → Import creates a draft.
3. The admin has to Publish it.
4. Then "Use for a task" → Assign.
5. Updating means pasting the link into the import dialog again.

On newpc, `rubrics = 0` and `task_rubric = 0`.

## User decisions (2026-10-02/03)
- Grading sheets are universal: one per task, for everyone. Only admins change them, and graders just grade.
- An admin pastes the link once, and the app loads the sheet.
- Updates can be made from the link or edited in the app.
- **Points are set in the app** (the existing editor). If a Google service account is ever configured, points from
  the Numeric tab are applied automatically (existing `readWeights` path). Without one, the sheet loads with 0
  points and a clear "Set points" call to action.

## Setup and rules
- **Branch:** `s17-sheets`, in worktree `/Volumes/PortableSSD/Projects/IAS0220_grading-s17`.
- **Before you start:** run `git fetch origin && git merge --no-edit origin/main`. **Start only after S20 is merged**
  (conflicts in `admin/tasks/**`); the supervisor tells you when. Until then, read and plan only.
- **PR:** a draft titled "S17: grading sheets in one step".
- **Rules** (same as the other sessions):
  - TDD, with synthetic forms only (the existing parser fixtures).
  - No network in tests.
  - No merge, no force push, no AI trailers.
  - Never touch newpc or read `.env`.
  - Files under 800 lines.

**Allowed paths:**
- `apps/web/src/lib/rubrics/**`
- `apps/web/src/lib/google/form-parser.ts` (only if needed)
- `apps/web/src/app/(app)/admin/rubrics/**`
- `apps/web/src/app/(app)/admin/tasks/**`
- `apps/web/src/components/admin/TaskSettingsForms.tsx`
- `apps/web/src/components/rubric/builder/**` (the publish/assign UX only)
- `apps/web/e2e/**`
- `docs/runbooks/**`

## Build
1. **Load sheet** (task Settings → Links, and the Tasks list row action). The admin pastes the Google Form link
   (viewform or forms.gle) and clicks **Load sheet**. In one action the app:
   - parses the public form, reusing `importGoogleForm` / `saveImportedRubric`;
   - creates or updates the draft;
   - **publishes it**;
   - **assigns it to the task** (`task_rubric`), audited.

   If there are no points yet, show "Loaded — set the points" with a link to the editor. Graders see the sheet
   immediately.
2. **Update from link** (task page and sheet page). It re-fetches the form and shows a short diff summary (added,
   removed or renamed questions and options).
   - **No change:** "Nothing changed".
   - **Change:** a new version, plus a one-click **"Use the new version"** (publish + assign).
   - Existing grades keep their version, and the existing re-score preview is offered.
   - **Edited draft:** if the current draft was edited in the app, offer "keep my edits" or "replace with the
     form". Never silently overwrite.
3. **Publish → Use now.** Publishing in the editor offers "Use for <task> now" in the same dialog, so there is no
   separate assign step.
4. **Tasks overview.** Each task row shows its sheet status:
   - "Sheet vN"
   - "Not loaded"
   - "Link broken" (with the reason)
   - "Points missing"

   Add **Load all** for tasks that have a link but no sheet. It runs sequentially, with a progress list.
5. **Points.** Editor improvements for fast entry:
   - a points column per option with tab-through;
   - "Yes = +x / No = 0" quick fill per grid;
   - a total/maximum preview.
6. **Graders** never see links or setup. A task without a sheet keeps the existing "No grading sheet assigned" text.
7. **Runbook:** a `docs/runbooks/grading-sheets.md` section "Load a task's sheet in one step".

## Tests
- **Unit:**
  - Load sheet goes form → published → assigned in one transaction, and is audited.
  - Update from link: unchanged, changed (new version), and the edited-draft choice.
  - The status computation for each task row.
  - Load all continues past a broken link.
- **e2e** (fake form HTML):
  - admin pastes the link → Load sheet → a grader opens a student and sees the sheet;
  - Update from link with a changed fixture → "Use the new version";
  - points quick fill updates the total.

## Definition of Done
- **In `apps/web`:** lint (0 warnings), `npm run typecheck`, `npm test`, `npm run test:clock`, build, test:e2e (both
  configs).
- **From the repo root:** `npm run test:deploy`.
- **Security review:** run a security-reviewer pass (fetching external form HTML: SSRF guards in
  `form-parser.ts` stay intact) and fix what it finds.
- **Report:** reply to the supervisor with the PR number, head sha, command tails, findings and screenshot paths.
