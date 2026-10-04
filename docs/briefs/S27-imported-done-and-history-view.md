# S27 brief — worker `rosgrader-s17-sheets` — imported grading counts as done; a clear history view (v0.14.2)

**User feedback (2026-10-04, after importing the Task 1/2/3.1 responses sheets on v0.14.1):**
- "In my queue the history looks very messy, it should look more professional and properly organized with some kind
  of plots or something easy to review. Also per student to list here is not that necessary. I can see the grades by
  clicking on each student."
- "As the responses sheets are loaded, tasks 1, 2 and 3.1 should be fetched with that and fill the information. But
  this is still showing like grading is pending." My queue shows Task 1 "0/8 graded · 6 to do · 2 in progress", although
  these students were graded on the sheet.
- Also: a workbook student whose name is spelled differently from Moodle (order, middle name, accents) got no code, so
  their responses rows are "unmatched student".

## Setup
- **Branch:** `s27-imported-done` from origin/main (v0.14.1 or later).
- **Draft PR:** "S27: imported grading counts as done; history view".
- **Rules:** same as S26.
  - TDD, synthetic data only.
  - No merge, no force push, no AI trailers.
  - e2e under the lock.
  - No clones.
- **Load the `dataviz` and `frontend-design` skills before any chart or UI work.**
- **Migration:** only if needed; 0026 is next.

## Build

### 1. An imported grading completes the student for that task
- A student who has an imported grading for a task (`sheet_gradings`, latest per task+student, any grader) counts as
  **graded (imported)**, unless the current submission is newer than the grading (`submissions.timemodified >
  graded_at`). In that case it is **to do**, with "Resubmitted after the imported grade".
- **Where:**
  - My queue counts and lists (`lib/allocation/queue.ts`);
  - Overview matrix (`/admin/overview`);
  - Allocation board graded counts;
  - task progress bars;
  - grade-by reminders and notifications (an imported-graded student is not "waiting");
  - the review queue (imported gradings never appear "To review").
- **Distinct look:**
  - a neutral "Imported" chip with the grade, e.g. "93.33 · imported"; never the same look as an app grade;
  - tooltip: who graded it and when.
- **Never:**
  - publish to Moodle;
  - append to a sheet;
  - count as an app grade in exports.
  - An admin can still open the student and grade in the app; an app grade then supersedes the imported one for status.
- **Distribution:** a student graded on the sheet is not offered as "Distribute new" for that task.
  - Do NOT auto-remove existing allocations.
  - Do show "Already graded on the sheet" on the board, so the admin can leave them.
- **Tests:**
  - queue state per case: imported, imported + resubmitted, imported + app grade, no import;
  - overview cell;
  - review queue exclusion;
  - reminders skip;
  - distribution skip;
  - an app grade wins.

### 2. History becomes a summary, not a list
**My queue → History.** Replace the long per-student card list with a compact, professional summary of *my* past
grading:
- **One row of KPI tiles:** gradings, tasks covered, average grade, latest activity.
- **Per task, a small card:**
  - number graded by me and my average;
  - a small **grade distribution chart** (histogram of 0–100 in 10-point bins, inline SVG, no new dependency unless the dataviz skill says otherwise);
  - min/median/max;
  - a link to the task's queue.
- **Optional:** a tiny timeline (gradings per day) when it reads well.
- **One link "View all past grading"** to a dedicated page `/queue/history`:
  - a dense, sortable table (student, task, grade, date, source chip);
  - task filter;
  - search;
  - pagination;
  - each row links to the student's review page, where the full answers and comments already show.
- **No per-student cards on My queue.**

**Admin side:** `/admin/overview` (or a new History tab under Import/Export, whichever fits the existing nav better) gets the same per-task summary, for all graders:
- distribution per task;
- gradings per grader;
- the unmatched-row badge.

**Visual quality:**
- follow the app's existing tokens, typography and chips;
- light and dark mode;
- 320 px without horizontal scroll;
- charts get accessible labels or a data table fallback;
- no default-template look (see `~/.claude/rules/web/design-quality.md`).

**The student review page:** keep the existing past-grading block, but tidy it:
- grade + date + grader on one line;
- comment;
- answers collapsed.

### 3. Workbook name matching tolerates order, middle names and accents
- **Where:** `lib/excel/plan.ts`. Students are matched today on `foldName("first last")` / `foldName(fullName)`.
- **Add a fallback, used only when the exact match finds nothing:**
  - compare token sets after folding: lower-case, strip diacritics, collapse hyphens/apostrophes, ignore order;
  - a match needs all tokens of the shorter name to be in the longer one and at least 2 tokens;
  - it must be **unique** among the course's students; otherwise "ambiguous".
- Mark these as "matched by name (tolerant)" in the dry run, so the admin sees them.
- **Tests:** swapped order, middle name, ü/u, a hyphenated surname, two candidates → ambiguous, a single token → no match.

## Definition of Done
- **Full DoD:** lint, typecheck, test, test:clock, build, e2e (both configs), test:deploy.
- **Screenshots:** My queue (light + dark, 1440 and 390) and /queue/history in the PR description.
- **Review:** a security-reviewer pass (who sees which grades on the new pages; graders only their own on /queue/history).
- **Report:** reply to `rosgrader-v0-12-improvements` with the PR, sha, CI, tails and the screenshot paths.
