# S4b brief — finish S4 slice 5: grading sheet in the review workspace + grade save

Continue on branch **`s4-ui`** (PR #6, draft). Slices 1–4 and the first half of slice 5 are pushed (queue, allocation,
admin pages, point adjustments, checker client + analysis-on-open cache, review workspace panes, submission file
routes, similarity side-by-side; S8 merged in, S4 migration `0007_s4_grading`). Supervisor check at `e84cf20`: none
of `markVersionGraded`, `validateAnswers`, `appendRow`, or an embedded `GradingSheet` exist in the review route yet.

Read first: `docs/briefs/S4-ui.md` (full brief — rules, integration duties, items 2, 2a, 2c, 2d, 2e) →
`docs/PLAN.md` §3 → `apps/web/src/components/rubric/**` (GradingSheet API) → `src/lib/rubrics/{model,scoring,repo}.ts`
→ `src/lib/google/{response-row,sheets}.ts` → the existing review workspace on the branch
(`src/app/(app)/review/**`, `src/components/review/**`, `src/lib/grades/**`). Same rules as `S4-ui.md`.

## Remaining deliverables
1. **Embed `GradingSheet`** in the review workspace (side-panel and full-sheet layouts, view vs complete mode):
   rubric = the task's **assigned** published/frozen version; `autoAnswers` from the analysis report mapped
   `row_key_norm` ↔ `keyNorm` (only `basis: auto` pre-selected; needs_human hints never pre-selected below 0.5);
   identity codes as `lockedKeys`; media shown; server-side draft autosave per grader+student.
2. **Grade save** (`src/lib/grades/save.ts`, server action): one transaction — re-check actor (allocated grader or
   admin) + `assertTaskWritable`; `validateAnswers` on the posted answers (reject duplicates/unknown keys/missing
   required); verify the version is the task's assigned one; `scoreRubric` + adjustments/late penalty → final;
   `markVersionGraded(tx, …)`; store auto answers + final answers + analysis run id + rubricVersionId; audit. After
   commit: optional Google responses-sheet append (per-task toggle) via `buildResponseRow`/`appendRow`, with a
   retryable `sheetSync` state (pending/ok/failed + error) shown to the grader and admins; never double-append.
   Edit & resubmit: new grade version, previous kept in history; sheet correction row only after confirmation.
3. **Submit UX**: summary modal (points preview, auto kept / edited / manual counts, comments) → submit → read-only
   "Submitted by … · time · sheet row N"; next-student navigation; rotation confirmation before opening remains.
4. **Tests**: unit for save (every refusal path, idempotency, frozen version, adjustments applied, sheet append
   retry without duplicates using a fake Sheets client); **e2e**: grader opens an allocated fixture student →
   analysis runs (fake checker) → auto rows pre-filled → answers the needs-you rows → Submit enabled only when
   complete → grade saved → queue shows Graded with points; grader cannot open or save another grader's student
   (URL + direct action POST); admin sees the grade and can adjust.
5. **Finish S4 overall**: screenshots of all real screens into `docs/screens/` (1440 & 1024, light+dark), remove
   nothing from `/mockup/*`, and replace the PR placeholder with the **full report** (DoD outputs, screen list,
   deviations/skips and why, questions).

## Definition of Done (from `apps/web`; run `npm ci` in `services/relay` too — e2e starts the synthetic relay)
`npm run lint` · `npm run typecheck` · `npm test` · `npm run build` · `npm run test:e2e` — paste outputs.
