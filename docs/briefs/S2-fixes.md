# S2 fixes — worker `rosgrader-s2-integrations` (same cloud session, branch `s2-integrations`)

Supervisor fresh-clone verification: lint ✓ · typecheck ✓ · 25 files / **215 tests** ✓ · build ✓ · e2e 22 ✓;
fixtures synthetic ✓. Score semantics (position value; negative weight costs weight×(1−value)) **confirmed** against
the real Numeric tab (e.g. −3 row: Yes 0, Almost −1.5, No −3; +3 row: Yes 3, No 0). Independent review found
the items below. TDD (failing test with the exact input first), re-run DoD, add a "Fix round 1" section to the PR
description (item → commit → test). Same rules as `docs/briefs/S2-integrations.md`.

## HIGH (supervisor, from real Moodle data)
1. **Task identity from real Moodle titles** (`sync.ts:59-67` `slugify`, `excel/types.ts` `slugOfSheetName`).
   Real titles (course 37892): `Task 1: Environment setup`, `Task 2 - ROS nodes, topics and messages`,
   `Task 3.1 - MuJoCo XML - Visualization of the robot`, `Task 3.2 MuJoCo XML - Add collision and inertial
   properties`, `Task 4.1: Robot visualization`, `Task 7 - Position and Orientation control of your Differential
   Drive Robot with a PID controller`, `Task 8.1: Following one object`, `Task 9: Turtlebots`. Derive the slug
   from the leading `^\s*task\s*(\d+(?:[.,_]\d+)?)` → `task-3.1` (normalise `,`/`_` to `.`); keep the full title
   for display; fall back to the old slugify only when no number is found (and flag it). Excel sheets `Task1`,
   `Task3.1`, `Task 3.1` and checker spec ids `task-3.1` must all resolve to the same slug. Test with every title
   above; ensure uniqueness per course (duplicate → flagged, not merged).

## MEDIUM (review)
2. **Deleted/renamed Moodle assignments** (`sync.ts:232, 273-274`): tasks missing from the snapshot get
   `removedAt` (additive column) and are excluded from staleness, queues and distribution; reappearing clears it.
   Their submissions are kept but marked stale. Test.
3. **Blank "Done" resets done** (`excel/plan.ts ~214`): `row.done === null` = no opinion → keep `cur.done`;
   compare/write only when non-null. Note the **real workbook uses `x` for done and blank otherwise** — so blank
   must never flip a stored `true`; test exactly that.
4. **Duplicate normalised headers** (`google/response-row.ts:114-119,167`): `buildResponseRow` throws
   `SheetMappingError` if any written key or any rubric key is in `duplicates`. Test with two "Comments" items and
   with title `A [B]` + grid `A`/row `B`.
5. **Archive race** (`sync.ts:256-259`, `courses.ts:67-79`): re-assert `assertCourseWritable(tx, id)` as the
   first statement inside each write transaction; re-read `existing` inside the transaction. Test by archiving
   between fetch and write (inject a hook).
6. **Group submissions / unknown status** (`sync.ts:192,198`): separate counters (`skippedGroupSubmissions`,
   `skippedUnknownStatus`, `skippedUnknownUsers`) in `SyncResult`; surface group submissions as a warning.

## LOW (review)
7. Zod: `.nullish()` for Moodle fields that can be null (`email`, `idnumber`, `mimetype`, `timemodified`,
   `roles[].shortname`, …), normalise with `?? undefined`; one null must not block a course sync. Test.
8. `safeCell`: keep formula-injection protection, but also prefix `'` for answer strings that USER_ENTERED would
   coerce (dates like `1/2`, ranges `3-4`, `1e3`, and leading `\n=`) — **except** the timestamp column. Real
   answers are option strings, so add a test that every option string of the four form fixtures round-trips
   unchanged.
9. Download cache: include the submission's own `timemodified` in the version hash; after download `stat` and
   compare with the declared size (mismatch → error, file removed); report the real size.
10. Migration 0003 on a DB with legacy `course_id IS NULL` tasks: fail loudly at boot/migration with a clear
    message (no production DB exists yet — deploy is S7), and document it.
11. Cross-process sync ordering: inside the write transaction skip applying a snapshot older than
    `courses.lastSyncedAt` (store fetch start time). Test.
12. `fetchSubmissionFiles`: add an explicit `actor` parameter + authorisation hook (admin, or grader allocated to
    that student) and the course-writable/archived read rule; S4 wires the UI. Test the refusal.

## New requirement from the user (2026-09-30) — distribution eligibility (PLAN §3 "Allocation (updated)")
13. Export a pure, tested `eligibleForDistribution(submission, now)` in `src/lib/moodle/eligibility.ts` returning
    `eligible | waiting_extension {until} | not_submitted | draft | already_graded` from the synced data (status
    submitted/reopened, extension in the future, grade present). S4 builds the Distribute UI on top of it.

## Answers to your questions
- Q1: Package number in the real workbook = **bare 6-digit code** (e.g. `26xxxx`); keep accepting `ias0220_<code>`.
- Q2: Done = **`x`** when done, blank otherwise (see item 3).
- Q3: Yes — Excel-imported Done counts as done in dashboards (source `excel`), overridden by a real grade.
- Q4: Sync uses the token of the **logged-in admin or grader who triggers it** (queue open / admin "Sync now");
  background re-sync uses the most recently used **admin** token that is still valid; store which token synced.

## Definition of Done (paste in the PR)
From `apps/web`: `npm run lint` · `npm run typecheck` · `npm test` · `npm run build` · `npm run test:e2e`.
