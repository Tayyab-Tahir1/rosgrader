# S19 brief — worker `rosgrader-s19-history` (new local session) — student codes, Excel/Moodle history, pending graders

## Why
- On newpc (v0.11.1), **0 of 74 students have a code**. Moodle returns no `idnumber`, and nobody has applied the
  workbook yet.
- The user wants the earlier grading history kept properly:
  - who graded what, done, comments, HW submitted, and the Overview Yes/No in Grading_2026.xlsx;
  - existing Moodle grades.
- Graders listed in the Excel who aren't users yet must not lose their history.

## User decisions (2026-10-03)
- **Student code** = the Excel **Package number** (6 digits). S18 also fills it from the submission's package name.
- The workbook is **uploaded in the app**, using the existing Import/Export flow, dry run first.
- **Pending graders.** Excel graders without an account are kept as pending graders that hold their history. **When
  inviting someone, the admin picks which Excel name they are.** On that person's first sign-in, the history moves to
  them.

## Setup and rules
- Branch **`s19-codes-history`** from `origin/main`, in worktree `/Volumes/PortableSSD/Projects/IAS0220_grading-s19`.
- Open a draft PR "S19: codes, history, pending graders".
- TDD. Synthetic fixtures only: build workbooks with `lib/excel/testing/build-workbook.ts`, and **never commit the
  real workbook**.
- No network in tests. No merge, no force push, no AI trailers. Don't touch newpc and don't read `.env`.
- Keep every file under 800 lines.

**Allowed paths:**
- `apps/web/src/lib/moodle/student-code.ts`
- `apps/web/src/lib/excel/**`
- `apps/web/src/lib/allocation/{rotation,timeline}.ts`
- `apps/web/src/lib/auth/{invites,gate}.ts`
- new `apps/web/src/lib/moodle/grade-history.ts`
- `apps/web/src/lib/grades/sheet-append.ts` (the warning only)
- `apps/web/src/app/(app)/admin/{students,import-export,users,overview}/**`
- `apps/web/src/lib/db/**` (additive migration **0018** only)
- `apps/web/e2e/**`
- `docs/runbooks/**`

**S18 runs in parallel.** It owns `lib/grades/*`, `lib/moodle/files.ts`, `review/**` and `components/workspace/**`, so
stay out of those.

## Build
1. **Migration 0018 (additive):**
   - `pending_graders`: id, courseId, excelName, nameKey (normalised, unique per course), createdAt, claimedBy?,
     claimedAt?
   - `pending_allocations`: taskId, studentId, pendingGraderId; unique on (task, student)
   - `grading_marks`: add `hw_submitted` and `overview_done` (nullable)
   - `external_grades`: taskId, studentId, source `moodle|excel`, grade (nullable), graderLabel, gradedAt, importedAt;
     unique on (task, student, source)
   - `invites`: add `pending_grader_id` (nullable)
2. **Codes.**
   - Add `setManualCode(db, actor, studentId, code)`: admin only, `^\d{6}$`, source `manual`, audited
     `student.code_set`. Reuse the conflict and ownership logic in `student-code.ts`.
   - Admin → Students:
     - filters **Missing code** and **Conflict**, and an inline edit;
     - the code source shown next to each code (Excel / package / manual / Moodle);
     - the sync and import conflict notes made visible.
   - `sheet-append.ts`: when the code is empty, warn "Student code missing — fill it in Admin → Students". Don't block.
3. **Excel import** (`lib/excel/plan.ts` and apply, both as they are today):
   - **Graders:**
     - Unmatched graders become pending graders instead of being dropped.
     - The dry run lists them as "Kept for <name> until they join (N students across M tasks)".
     - Their rows go into `pending_allocations`. Done and comments go into `grading_marks`, as today.
   - **Overview and HW submitted:** store the Overview Yes/No (`overview_done`) and "HW submitted" (`hw_submitted`).
     Keep the existing "Overview disagrees" report.
   - **Timeline** (`lib/allocation/timeline.ts`): show Excel comments and the pending grader's name, e.g. "Marked done
     by Dimitris (imported workbook)".
   - **Rotation** (`rotation.ts:81`): "graded before" also counts history through `pending_allocations`, labelled
     with the Excel name.
   - **Re-importing** is idempotent: unchanged rows are skipped, and a pending grader is never duplicated.
4. **Moodle grade history.** Admin → Import/Export gets **"Import Moodle grades as history"**.
   - It calls the existing `getGrades` (`mod_assign_get_grades`, read-only; it is on the safe-mode allowlist) for each
     task, through `serviceAccess`.
   - It stores the results in `external_grades`, with source `moodle` and the grader as Moodle reports it (a label
     only, never linked to a user).
   - The timeline and overview show them as "Imported (Moodle)".
   - They are **never** published or re-sent.
   - It is idempotent and audited.
5. **Invites and claiming history.**
   - The invite form gets an optional select, "This person is… (Excel grader name)", listing unclaimed pending graders.
     It is stored in `invites.pending_grader_id`.
   - Inside `claimInvite` (`lib/auth/gate.ts`, the same IMMEDIATE transaction that both the Uni-ID and Microsoft gates
     use):
     - turn that pending grader's `pending_allocations` into `allocations` only where the student has no live
       allocation for that task;
     - leave clashes as history, audited `history.clash`;
     - mark the pending grader claimed;
     - audit `history.claimed` with counts.
   - Admin → Users shows each user's claimed Excel name.
   - Revoking an unused invite frees the pending grader again.

## Tests
- **Unit:**
  - plan and apply with pending graders: the dry run text, and idempotent re-import;
  - Overview and HW submitted are stored;
  - rotation counts pending history;
  - the timeline shows comments and the pending name;
  - `setManualCode`: valid, invalid, taken, and audited;
  - Moodle history import is idempotent, and a test asserts nothing in it can be published;
  - claim inside the invite transaction: the move, clashes, rollback when the invite was already used, a revoked
    invite frees the grader;
  - sheet-append warns when the code is missing.
- **e2e** (fake Moodle, synthetic workbook):
  1. upload, dry run, see pending "Dimitris", apply;
  2. Students shows the codes;
  3. invite as "Dimitris" and redeem through dev login;
  4. the new grader's queue holds the moved allocations, and the timeline shows "Dimitris".
- **Screens** (1440 and 390): Students with filters, the import dry run, the invite form.

## Definition of Done
- In `apps/web`, all pass: lint (0 warnings), `npm run typecheck`, `npm test`, `npm run test:clock`, build, and
  test:e2e (both configs).
- From the repo root: `npm run test:deploy`.
- Run a security-reviewer pass (import parsing, the claim transaction, admin-only actions) and fix what it finds.
- Reply to `rosgrader-grading-hub` with the PR number, head sha, command tails, findings and screenshots.
