# S2 brief — worker `rosgrader-s2-integrations` (Sonnet, routine) — Moodle, Google Forms/Sheets, Excel

**Goal (one line):** give the web app its data plumbing — a typed Moodle web-service client + sync into the DB
and file cache, a Google Form → rubric parser, a Google Sheets responses writer/reader and weights reader, and
Excel import/export in the course's existing layout — all tested against synthetic fixtures.

**S1 and S3 are merged to `main`.** S6 runs in parallel (auth/relay) and also adds a migration (admin
governance): **you own migration numbering this round** — S6 will rebase on your merge and regenerate its own. (uses S1's DB schema, crypto, auth helpers). Read first:
`docs/PROGRESS.md` (S0, S1 entries) → `docs/PLAN.md` §2 (Moodle, SharePoint, Drive, Forms facts), §3 rows
"Rubric source", "Grade output", "Excel", "Autonomy trigger", §5, §6 → `apps/web/src/lib/db/schema.ts` →
`fixtures/forms/*.json` → `services/checker/README.md` (report contract, if S3 has merged).

## Rules
- Cloud session on branch **`s2-integrations`** from `main`; draft PR `S2: integrations`; no merge/push to main;
  conventional commits, no AI trailers.
- Allowed paths: `apps/web/src/lib/{moodle,google,excel,files}/**`, `apps/web/src/lib/db/**` (**additive**
  migrations only; explain each in the PR), `apps/web/tests/**` or colocated `*.test.ts`,
  `fixtures/moodle/**`, `fixtures/excel/**`, `apps/web/package.json` (deps). Do not touch UI routes/components
  (S4), `services/**`, `docs/**`, `.claude/**`.
- Node 20-compatible code. Next.js 16 caveats: read `apps/web/node_modules/next/dist/docs/` before using
  caching/route APIs. No network in tests — inject `fetch` / clients. No real personal data in fixtures.
- TDD; files < 800 lines; no console.log/TODO; validate every external payload with `zod` at the boundary.

## Deliverables
1. **Moodle client** `src/lib/moodle/client.ts`: `callWs<T>(fn, params)` against
   `${MOODLE_URL}/webservice/rest/server.php?moodlewsrestformat=json` (POST, form-encoded, Moodle array param
   encoding `courseids[0]=…`), token per call; map Moodle error payloads `{exception, errorcode, message}` to typed
   errors (`invalidtoken` → re-login signal). Typed wrappers: `getSiteInfo`, `getEnrolledUsers(courseId)` (with
   `idnumber` if present), `getAssignments(courseId)`, `getSubmissions(assignIds)`, `getGrades(assignIds)`,
   `getUserFlags(assignIds)` (extensions), `saveGrade(...)` (used later by S5 publish). File download
   `downloadFile(fileurl, token, destPath)` via `webservice/pluginfile.php` with size cap + streaming.
2. **Sync** `src/lib/moodle/sync.ts`: `syncCourse(courseId, token)` upserts students, tasks (by cmid/assign id,
   title, due date, cutoff), submissions (status, timemodified, files list with fileurl/filesize/mimetype,
   `late` = timemodified > due date, extension from user flags, version hash of the file list); idempotent;
   staleness helper (`isStale(task, 5 min)`). `fetchSubmissionFiles(submission)` downloads into
   `${DATA_DIR}/submissions/<task>/<studentMoodleId>/<version>/` only when a grader opens the student (PLAN
   "Autonomy trigger") and returns the local path for the checker.
3. **Form parser** `src/lib/google/form-parser.ts`: `fetchForm(url)` (viewform HTML → `FB_PUBLIC_LOAD_DATA_`,
   accept `/forms/d/e/<id>/viewform` and prettyform wrapper URLs `…/form/vf/<id>`) and pure `parseForm(data)` →
   `Rubric { formId, title, description, items: RubricItem[] }` handling types 0,1,2,3,4(checkbox),5(scale),
   6,7,8,11 (image URLs kept for display); grid items expose `rows[]` + `options[]`; each answerable unit gets
   `rowKey = "<item title> [<row>]"` (grid) or `<item title>` (others) — identical to Sheets column headers.
   Tests use all four `fixtures/forms/*.json` (note Task 3.2 uses dropdowns for grader/student number).
4. **Sheets** `src/lib/google/sheets.ts`: service-account JWT auth (`GOOGLE_SA_JSON` path env; use
   `google-auth-library` + REST, or `googleapis` if you prefer — justify size), `readHeader(sheetId, tab)`,
   pure `buildResponseRow(header, grade)` that places timestamp (sheet locale `dd/MM/yyyy HH:mm:ss`), grader
   email, grader code, student code, each rowKey answer, comments into the matching columns (fail loudly on
   unmatched required keys; report extra columns), `appendRow`, and `readWeights(sheetId)` from the `Numeric` tab
   (row 1 headers, row 2 "Weights") → `Map<rowKey|column, weight>` + a pure `scoreFromWeights`. Mock HTTP in
   tests with recorded synthetic payloads in `fixtures/google/`.
5. **Excel** `src/lib/excel/`: `importGradingWorkbook(buffer)` reading sheets named like `Task1`, `Task2`,
   `Task3.1` … with columns `Eesnimi | Perekonnanimi | Package number | HW submitted | Grader | Done | Comments`
   (+ `Overview`) → student codes, allocations (grader first name → user match report), done flags, comments;
   dry-run diff before applying. `exportGradingWorkbook()` → same layout (Task sheets + Overview with Yes/No per
   task, green/red fills like the original). Use `exceljs`. Build the synthetic fixture workbook in a test helper.
6. **Multi-course (PLAN §3 "Multi-course / next years")**: additive migration adding `courses`
   (moodleCourseId unique, name, term, status `active|archived`, createdBy, createdAt, lastSyncedAt) and a
   `courseId` FK on tasks/students(enrolment)/submissions/allocations/grades (students may be enrolled in several
   courses → use a `course_students` join if cleaner; justify in PR). `listMyMoodleCourses(token)` via
   `core_enrol_get_users_courses`; `addOrUpdateCourseFromMoodle(courseId, token, actor)` = create/update the
   course + import its assignments as tasks (keeping existing form/sheet/spec mappings on re-sync) + roster +
   submissions; `archiveCourse` (read-only afterwards: every mutating lib function for that course refuses).
   Server-side functions only (admin-guarded with S1's `requireAdmin` / actor re-check); the UI comes in S4.
   Tests: two courses side by side (e.g. 2026 autumn and 2027 autumn fixtures) with overlapping student ids;
   re-sync idempotency; archived course refuses writes.
7. **Student code resolution** `src/lib/moodle/student-code.ts`: priority Moodle `idnumber` (6 digits) → Excel
   import → detected from package name; store `codeSource`; flag mismatches.

## Definition of Done (from `apps/web`, paste outputs in the PR)
`npm run lint` · `npx tsc --noEmit` · `npm test` · `npm run build`. Headline: parsed row counts per form
fixture (expect task-2 = 29 grid rows, task-3.1 = 23, task-3.2 = 11), xlsx round-trip equality, sync idempotency.

## Reply
In the draft PR description: DoD outputs, headline numbers, migrations added, deviations/skips and why, questions.
