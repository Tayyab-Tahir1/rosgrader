# S26 brief — worker `rosgrader-s19-history` — past grading from the Google responses sheets (v0.14)

**User request (2026-10-04):** "As the response sheets are added so it should pick the information from those (for
the submitted sheets) and for the next tasks the app will be used. This is important so the users will have previous
completed tasks information as well."

## Facts (supervisor checked 2026-10-04)

**Responses sheets.** Tasks 1, 2 and 3.1 have one in the course Drive folder, owned by the course lead.

**Tab `Form responses 1`, one row per form submission:**
- Timestamp in `dd/MM/yyyy HH:mm:ss`, Tallinn time.
- Grader email.
- "Code of the student grading": usually 6 digits, sometimes with a suffix such as `IAPM`.
- "Code of the student to grade": 6 digits.
- One column per grid row, header `Criterion N. … [row]`, holding the chosen option.
- "Comments to the student".
- "Comments to the teachers".

**Tab `Numeric`:**
- Row 1 holds abbreviated per-criterion headers. The numbering can differ from the form's (e.g. "Criterion 3
  Dimensions" is the form's "Criterion 4. Dimensions").
- Row 2 is `Weights`.
- From row 3 there is one row per submission: same timestamp, email and codes as the responses tab, the
  per-criterion points, "Comments to student", and **`Grade`** (last column, out of 100).
- Header row 1 can be localised: "Horodateur", "Adresse e-mail".

**Duplicates.** A student can appear in several rows, either a regrade or a second grader.

**App state.**
- The service account is **not** configured on newpc yet. `lib/google/sheets.ts` already has `SheetsClient`,
  `readHeader` and `readWeights`.
- `tasks.responses_sheet_id` is settable in Task → Settings.
- History today:
  - `external_grades` (source moodle|excel; unique on task + student + source);
  - `grading_marks`;
  - pending graders;
  - the timeline (`lib/allocation/timeline.ts`);
  - rotation counts history (`lib/allocation/rotation.ts`).

## Setup
- **Branch:** `s26-responses-history`, created from origin/main (v0.13.0 or later).
- **Draft PR:** "S26: past grading from responses sheets".
- **Rules** (as in S19/S22):
  - TDD, synthetic data only. Build fixtures that copy the real shape described above with invented names and codes;
    real sheets never go into the repo.
  - No network in tests.
  - No merge, no force push, no AI trailers.
  - No newpc access, no `.env` reads.
  - Files stay under 800 lines.
  - e2e only under the lock.
  - No clones.
- **Migration:** you own **0023**. Its `when` must be greater than 0022's.

## Build

1. **Two ways in. One parser and one plan for both.**
   - **(a) From the linked sheet.** In Task → Settings, **Import past grading** reads both tabs through the service
     account. When `GOOGLE_SA_JSON` is missing, say so plainly, link `docs/runbooks/google-service-account.md`, and
     offer (b).
   - **(b) Upload.** Admin → Import/Export → **Import a responses sheet (.xlsx)**, with a task picker. The admin gets
     the file from Google Sheets with File → Download → Microsoft Excel. Reuse the workbook import's xlsx reader and
     its size, type and zip limits.
2. **Plan, dry run first, like the Excel workbook import.**
   - **Matching:**
     - Each Numeric row is paired with its responses row by timestamp + student code.
     - Students are matched by code: digits only, 6 digits. Use the code stored by the app; there must be no
       name guessing.
     - Graders are matched by email, then by grader code (digits only), to a user. Otherwise they match an existing
       **pending grader** whose Excel name or email fits. Otherwise the grader is listed as unmatched and kept as a
       label.
   - **Result:**
     - The grade comes from Numeric `Grade`.
     - The answers come per criterion from the responses tab.
     - Both comments are kept.
     - The graded time is the timestamp in Europe/Tallinn.
   - **Duplicates:** the latest row per (task, student) is the result. Earlier rows are kept as history entries
     labelled "earlier grading".
   - **Dry run shows:**
     - counts: matched, unmatched student, unmatched grader, duplicates, rows without a grade;
     - a sample per category.
   - **Apply:**
     - runs in one IMMEDIATE transaction and is audited (`history.import_responses`);
     - is idempotent: re-importing the same sheet changes nothing, and a changed row updates its entry;
     - is fingerprint-checked against the dry run, the same pattern as S22.
3. **Storage (migration 0023, additive).**
   - Add `responses_sheet` to the external grade sources, or add a new `sheet_gradings` table if one row per
     submission is cleaner. You decide, and explain it in the PR.
   - Store: task, student, grader (user, pending grader or label), graded time, grade, answers (JSON
     criterion → option), comment to student, comment to teachers, source sheet id and row timestamp.
   - Pending graders' entries move to the user on claim, the same as S19's pending allocations.
4. **Who sees it.**
   - **Admins:** everything.
   - **A grader:** the past gradings of **students they are allocated to now**, on any task, shown in the review
     workspace's timeline and history. They see the grade, the answers per criterion, the comment to the student and
     who graded it. "Comments to the teachers" is admin-only.
   - **Their own past gradings:** a "My past grading" list in My queue → History.
   - Imported entries are labelled "Imported (responses sheet)". They are never editable, never published to Moodle
     and never appended to a sheet.
5. **Rotation.** Imported gradings count as "graded this student before" for the rotation rule. That applies to
   matched users and to pending graders.
6. **Safe mode.** Reading a sheet and uploading are reads, so they are allowed in safe mode.

## Tests
- **Unit:**
  - the parser on both tab shapes, including localised headers;
  - grader/student matching, the code suffix, duplicates and regrades;
  - idempotency;
  - the fingerprint 409;
  - the transaction rolling back on a race;
  - the claim moving entries;
  - visibility: a grader sees only allocated students, and no teacher comment;
  - rotation counting.
- **e2e:** upload a synthetic .xlsx, dry run, apply, open as a grader, see the past grading.

## Definition of Done
- **Web:** the full set (lint, typecheck, test, test:clock, build, e2e both configs).
- **Root:** test:deploy.
- **Reviews:** a security-reviewer pass, with findings fixed. Focus on the upload limits, what graders can see, and
  injection through sheet cells shown in the UI.
- **Report:** reply to `rosgrader-v0-12-improvements` with the PR, sha, CI and tails.

## Addition (2026-10-04, user)
"It should get the information from those and save it so my and other users should get the previous information
properly." The linked sheet is the main path; the upload is the fallback.

**Sync:**
- A daily automatic sync (at night, Tallinn time), plus a **Sync now** button in Task → Settings.
- Uses the same plan and apply code, idempotent.
- Applies only the rows that match. Unmatched rows are listed per task, with a badge in Admin → Import/Export.
- Every sync is audited.
- Failures show on the task, like "Link broken", and are retried next time.
- Without the service account the task shows "Connect Google to read past grading".
