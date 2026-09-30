# S8 fixes — worker `rosgrader-s8-rubrics` (same cloud session, branch `s8-rubrics`)

Supervisor fresh-clone verification of `80f8bb6`: lint ✓ · typecheck ✓ · 38 files / **423 tests** ✓ · build ✓ ·
28 e2e ✓ (10 screenshot captures skipped). Screenshots reviewed — look is right. Independent review (Opus):
0 CRITICAL, 2 HIGH, 1 MEDIUM, 4 LOW — all reproduced by running the modules. Plus one new user requirement.
TDD (failing test with the exact input first), full DoD, "Fix round 1" section in the PR description (item → commit
→ test). Same rules as `docs/briefs/S8-rubrics.md`.

## 0. Rebase first — S6 is merged
`git fetch origin && git rebase origin/main`. `main` now ends at **`0005_admin_governance`** (S6). Regenerate your
migration as **`0006_rubrics_media`** with drizzle-kit (journal + snapshot consistent); add a test that a fresh DB
migrates 0000→0006 and that 0006 applies on top of an existing 0005 database. Resolve any conflicts in
`src/app/(app)/admin/**` nav/layout (S6 added the governance banner there) — keep both.

## HIGH
1. **Duplicate options inflate multi-choice scores** (`src/lib/rubrics/scoring.ts:54`, `validateAnswers` 98-103):
   `{Q:["A","A","A"]}` validates and scores 6/2. Reject arrays with duplicates (`duplicate_option`) in
   `validateAnswers`, and score `new Set(selected)`. Also reject answers for keys not in the rubric
   (`unknown_key`) and non-string/array shapes — S4 will re-validate posted answers on the server with this.
2. **Assigning sheets to archived-course / removed tasks** (`repo.ts:288-302` `assignToTask`, `listTaskBriefs`
   436-445): call S2's `assertTaskWritable(tx, taskId)` inside the transaction and reject `removedAt` tasks; same
   check in `createRubric`, `duplicateRubric`, `saveImportedRubric` whenever a `taskId` is set; picker filters
   archived courses and removed tasks.

## MEDIUM
3. **Imported-sheet score ≠ S2 `scoreFromWeights`**: (a) **decision: a blank/unanswered row scores 0 (no penalty,
   no credit)** in both functions — required rows cannot be blank on submit anyway; change S2's
   `src/lib/google/weights.ts` `answerValue`/`scoreFromWeights` accordingly (you may edit that file for this item
   only) and update its tests; (b) store **unrounded** option points; round only totals (2 decimals, half-up) in one
   shared helper used by both. Add a property-style test comparing both functions over all four form fixtures with
   random answers (incl. blanks) — must be equal.

## LOW
4. `Object.hasOwn(answers, key)` everywhere answers are read (`scoring.ts:51,92`, `GradingSheet`); test with item
   titles `constructor`, `toString`, `__proto__`.
5. Refuse import when the parsed `formId` is empty (both `saveImportedRubric` matching and `fetchImages`'
   responderUri check).
6. Stale chunked uploads: cap active uploads per user (e.g. 3) and purge parts older than 1 h on a timer / on each
   upload call; test.
7. `isGoogleContentUrl`: restrict to `*.googleusercontent.com` (+ the exact Forms/Drive download hosts you actually
   see in the API contract); test that `sites.google.com` / `script.google.com` are refused.

## New user requirement (2026-09-30, PLAN §3 "Points")
8. **Re-score existing grades after a points change.** When a new version of a sheet (only points/required changed,
   or any change) is assigned to a task that already has grades on an older version: admin action **"Re-score
   existing grades with version n"** → preview table (student, grader, old score, new score, Δ; rows whose answers
   no longer map to the new version are listed as "needs regrade" and skipped) → apply in one transaction: each
   grade gets `rubricVersionId` = new version, recomputed score, and an audit entry with old/new; the old version
   stays frozen and the previous score is kept in history. Only answer keys identical by `keyNorm` carry over. Pure
   function `planRescore(oldVersion, newVersion, grades)` + repo `applyRescore` (admin-only, course writable).
   Tests: points-only change; option removed → needs regrade; archived course refused; idempotent re-apply.
   UI: a button + preview dialog on `/admin/rubrics/[id]` (S4 will surface a link from the task page).

## Definition of Done (from `apps/web`, paste in the PR)
`npm run lint` · `npm run typecheck` · `npm test` · `npm run build` · `npm run test:e2e`; migration 0000→0006 test
output.
