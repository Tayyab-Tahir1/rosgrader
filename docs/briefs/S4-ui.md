# S4 brief — worker `rosgrader-s4-ui` (Sonnet high, routine + design) — the real UI on real data paths

> **S8 builds the shared `GradingSheet` component** (`src/components/rubric/**`) and the Rubric v2 model — embed and
> wire it; do not build a second sheet component.
>
> Mockup **approved by the user on 2026-09-30** without changes — build the real screens in that exact visual
> language. Supervisor note carried over: the queue shows auto-check results only for students that were opened
> (analysed); never-opened rows show "Runs when you open" (PLAN §3 "Autonomy trigger").

**Goal (one line):** turn the approved S1 mockups into the working app: grader queue, review workspace wired to
the checker report and rubric, admin overview/allocation/graders/students/users & invites/tasks config/import-
export/audit screens — all backed by the DB and the S2/S3 modules, tested end-to-end on synthetic fixtures.

**Early start (supervisor decision 2026-09-30):** S4 starts while S8 is in its fix round (PR #5). Work in this
slice order: **(1)** queue + course switcher, **(2)** allocation/Distribute/drops/balancing, **(3)** admin pages
(overview, graders, students timeline, tasks & courses, import/export, audit, similarity), **(4)** point adjustments
& late penalty — none of these need S8. **Before slice (5) review workspace + grading sheet + grade save**, run
`git fetch origin` and check `git log origin/main --oneline | grep "Merge S8"`: when S8 is merged, `git merge
origin/main` (renumber your own migration after S8's `0006` if you added one) and build slice 5 on S8's
`GradingSheet`. If S8 is still not merged when you reach slice 5, finish slices 1–4 polish/tests first, then check
again every ~10 minutes (do not build a substitute sheet component).

**Once S8 is merged** `main` has S1 (foundation, auth, invites), S2 (Moodle sync, multi-course,
Forms/Sheets, Excel, `eligibility.ts`, `task-slug.ts`), S3 (checker service + report contract), S6 (Uni-ID relay
login, governance + banner, `app/(app)/admin/users/**`), S8 (Rubric v2, media, rubric builder at
`app/(app)/admin/rubrics/**`, shared `GradingSheet`, re-score). Read first: `docs/PROGRESS.md` (all entries) →
`docs/PLAN.md` §3 (every row — many user decisions landed after the mockup), §4, §6 → `design-system/rosgrader/
MASTER.md` + `TOKENS.md` + `globals.css` → `docs/mockups/*.png` → `/mockup/*` routes + `src/mock/` →
`src/components/rubric/**` (GradingSheet API) → `src/lib/{auth,db,moodle,google,excel,rubrics,media}` →
`services/checker/README.md` (report contract, match on `row_key_norm`).

**Integration duties (the glue nobody else built):**
- Grade save = one transaction: server-side `validateAnswers` (S8) on the posted answers → score with the task's
  **assigned** rubric version (verify it is the one assigned) → `markVersionGraded(tx, …)` → grade row
  (auto answers + final answers + analysis run id + rubricVersionId) → audit; then (outside the transaction) the
  optional Google responses-sheet append (S2 `buildResponseRow`/`appendRow`, per-task toggle) with retry state.
- Checker answers → GradingSheet `autoAnswers` by `row_key_norm` ↔ rubric `keyNorm`; only `basis: auto` rows are
  pre-selected; needs_human rows show the hint, never pre-selected when confidence < 0.5.
- Identity codes (grader code, student code) are app-filled and passed as `lockedKeys`.
- Every mutation on task-level data calls S2's `assertCourseWritable/assertTaskWritable`; `fetchSubmissionFiles`
  with the actor (admin or allocated grader).
- Moodle token for sync/downloads = the acting user's stored encrypted token (S6); on `invalidtoken` → re-login.
- Distribution uses S2 `eligibleForDistribution`; course switcher + Courses admin page use S2 `courses.ts`.

## Rules
- Cloud session, branch **`s4-ui`**, draft PR `S4: UI`; no merge/push to main; conventional commits.
- Allowed paths: `apps/web/src/app/**`, `apps/web/src/components/**`, `apps/web/src/lib/checker-client/**`,
  `apps/web/src/lib/allocation/**`, `apps/web/src/lib/grades/**`, `apps/web/src/lib/db/**` (additive migration only,
  next number after main's latest), `apps/web/e2e/**`, `docs/screens/**`. Changes to
  `src/lib/{auth,moodle,google,excel,rubrics,media}` only if a bug blocks you — describe each in the PR.
- This is the largest session: commit and push in slices (in the order above), keeping DoD green at each push, so partial progress is never lost.
- Use the vendored skills (`.claude/skills/`): `frontend-design` quality bar + `ui-ux-pro-max` checklist before
  delivery (contrast, focus, keyboard, reduced motion, 1440/1024/768 layouts, no emoji icons). Reuse the S1 tokens
  and components — do not invent a second visual language. Keep `/mockup/*` until the supervisor removes it.
- Access control on **every** page, server action and file route: graders only see students allocated to them
  (and their own history); admins see all. Add e2e tests that try to reach another grader's student by URL.
- Next.js 16: read `node_modules/next/dist/docs/` for server actions, caching, streaming. Node 20 compatible.
- TDD for logic in `src/lib/**`; e2e for flows. Hermetic: a fake checker (HTTP stub serving fixture reports from
  `services/checker/tests/golden/`) and fake Moodle/Sheets clients injected in test mode.

## Deliverables
1. **Grader queue** `/queue/[task]` — filters, keyboard nav, status/late/extension/auto-check/graded-before chips.
2. **Review workspace** `/review/[task]/[student]` — on open: ensure files cached (S2 `fetchSubmissionFiles`),
   call checker `/analyse` once per submission version (cache in `analysis_runs`, "Re-analyse" button), show
   progress states; file tree, code viewer (Shiki, line anchors from evidence), image viewer, build log,
   similarity panel; report + rubric form rendered from the parsed form with pre-selected answers (confidence dot,
   auto / needs-you), comment fields with per-row snippet suggestions from failed checks; "Download original";
   **rotation dialog** when the grader graded this student before (confirm → `overrideConfirmed`); Save → DB
   grade + S2 `appendRow` to the responses sheet (idempotent: re-save updates DB and appends a correction row
   only after confirmation — describe behaviour in PR) → next student.
2a. **The grading sheet** (user request 2026-09-30) — the task's Google-Form rubric rendered in-app is the grading
   sheet; make it first-class:
   - Filter tabs on the sheet: **Needs you (n)** · **Auto — verify (n)** · **Edited (n)** · **All**; default tab =
     "Needs you" when n > 0. Counts update live. A progress line "27/30 answered · 3 left".
   - Two layouts, toggle remembered per user: **Side panel** (next to code/screenshots, as in the mockup) and
     **Full sheet** (full-width, form-like, sections per criterion exactly like the Google Form, with the form's
     section texts and reference images; evidence opens in a drawer). Keyboard: 1-9 picks options, n/p next/prev
     row needing input.
   - Auto rows show the evidence one-liner + confidence; "needs you" rows are visually distinct (accent outline) and
     show the checker's hint/suggestion if any (never pre-selected when basis = needs_human and confidence < 0.5).
   - **Submit** (= Save grade) is disabled until every required row has an answer; a review summary modal shows
     points preview (Numeric-tab weights), counts (auto kept / edited / manual), both comments, then "Submit to
     responses sheet". After submit: read-only "Submitted by <grader> · <time> · sheet row N" with "Edit & resubmit"
     (admin or same grader; appends a correction row after confirmation, per item 2).
   - Draft autosave (server-side, per grader+student) so nothing is lost when switching students.
   - **Media & modes (user request 2026-09-30):** the sheet has a **View** mode (read-only, for a submitted or
     someone else's grade — admin) and an **Edit / Complete** mode; render `RubricItem` images (and videos if
     present, `<video controls preload="metadata">`) inline at their form position with click-to-zoom; Submit is
     unavailable until every required item is answered (show which ones are missing). S4 renders whatever media
     the Rubric model carries; importing images (Forms API) and the builder come in S8 — design the components
     so S8 only has to supply data.
2b. **Similarity (possible copying) made prominent** (user request 2026-09-30):
   - Queue: a "Similar to …" warning chip on any analysed student whose top similarity ≥ 0.5 (red ≥ 0.8).
   - Review: a Similarity panel listing matched students (name + code + score + shared files) with a
     **side-by-side diff** of each shared file (theirs vs this student's), highlights on matching regions.
   - Admin: `/admin/similarity` per task — all pairs ≥ threshold, sortable, with who graded each side; threshold
     configurable per task (default 0.5 flag / 0.8 strong).
   - Wording is neutral ("high similarity — review"), never "plagiarism"; the checker never changes a grade for it.
2c. **Editing auto answers before saving** (user request 2026-09-30): every auto answer is only a suggestion —
   any option can be changed with one click (keyboard too); a changed row shows **"edited · auto said X"** with an
   undo-to-auto control; an "Accept all auto" button exists but still requires Save; Save shows a summary
   ("27 auto kept · 3 edited · 2 answered manually"). Store both the auto answer and the final answer per row in
   the grade record (analysis run id + overrides), so admins can later measure checker accuracy
   (`/admin/overview` → per-task "auto agreement %").
2d. **Rotation warning up front, on the list** (user request 2026-09-30): the grader must see it *before*
   opening a student.
   - Queue row: an amber **"You graded in Task 2, 3.1"** chip (all earlier tasks of this course where this
     grader graded the student) with tooltip; a summary above the table ("3 of your 10 students were graded by
     you before"); a filter/toggle "Hide / show students I graded before"; sort puts them last by default.
   - **Visual treatment**: the whole row is highlighted — amber left accent bar (3–4 px) + subtle amber-tinted
     row background (semantic token `--status-rotation-*`, AA contrast in light and dark), plus the chip with a
     history icon. Highlight survives hover/selected states (combine, don't replace).
   - **Hover card** (Radix HoverCard / Tooltip; also opens on keyboard focus and on tap for touch) showing, per
     earlier task: task name, date you graded, points you gave, your comment-to-student first line, and a link
     "Open that grade" (read-only); plus "Other graders of this student: Task 1 · Grader Beta". Same card on the
     admin allocation board cells.
   - Row action right in the queue (no need to open the student): **"Drop"** (optional reason, e.g. "graded
     before"; allowed until grading has started) → the student leaves the grader's list and appears in the
     admin's **Unassigned** pool with the reason; audited. Graders never take or swap others' students.
   - Opening such a student asks for confirmation **before** the review workspace loads and **before** any
     analysis runs (no wasted checker run if the grader backs out); confirming records `overrideConfirmed`.
   - Admin allocation board shows the same chip on every student×grader cell and the Unassigned pool (dropped,
     with reasons, + newly eligible) with one-click reassign to any grader **or to themselves**.
2e. **Admin point adjustments** (user request 2026-09-30): on any grade an admin can add **adjustments**
   (± points, required reason, e.g. "bonus: extra feature", "late penalty") and, exceptionally, a **final-score
   override** (value + required reason) that replaces the computed total; the grader of that student sees them
   (read-only) with the reason. Optional per-task **automatic late penalty** (off by default; e.g. −1 pt per day
   late, cap, grace minutes; extensions respected) applied as a visible system adjustment. Final score =
   override ?? (rubric score + Σ adjustments), never below 0 unless the task allows it. All audited; overview
   matrix and exports show computed vs final; Moodle publish (S5) uses the final score. Tests: adjustment math,
   override precedence, late penalty with/without extension, grader cannot adjust, audit entries.
3. **Allocation** `src/lib/allocation/` (pure, tested) + `/admin/tasks/[task]/allocation` — PLAN §3 "Allocation
   (updated)": **"Distribute"** button (admin) assigns only **eligible** students (Moodle status submitted; not
   graded; not under an extension whose extended deadline is still in the future → shown as "Waiting —
   extension until …"; no-submission and draft excluded; late included + flagged) evenly across **all active users** (every admin is
   always a grader too — no opt-out toggle), minimising repeat grader–student pairs; preview before
   apply; **"Distribute new"** for later arrivals; manual reassign (drag or menu) with rotation warning;
   Unassigned pool (dropped + newly eligible). Tests: eligibility matrix (submitted/draft/new/extension
   future/extension past/late/graded), balance ±1, repeat-pair minimisation, admin-as-grader, idempotent
   "Distribute new".
3b. **Balancing, drops, under-loaded graders** (user request 2026-09-30, PLAN §3 "Allocation (updated)"):
   - Pool = **all active users**: every admin is always also a grader (admins have a grader queue like everyone;
     their extra power is the admin area). No "I grade students" switch, no "include me" toggle.
   - Uneven split: ⌊n/g⌋ each + remainder as +1 to r people, **rotating across tasks** (who got +1 last task goes
     last; tie-break fewer total students this course); preview shows each person's count (e.g. "9 · 9 · 8 · 8 · 8").
   - Dropped student: badge **"Dropped by <name> · <relative time> · <reason> — needs reassignment"** (warn colour)
     in the Unassigned pool, admin overview matrix cell and student timeline; stays until reassigned; audited.
   - Reassign dialog suggests graders **below fair share** first ("Grader Beta · 6 of fair 8 · can take 2"),
     with rotation warnings; allocation board highlights under-loaded graders and shows over/under per person;
     one-click "Rebalance dropped" assigns all dropped students to the under-loaded graders (preview → apply).
   - Tests: 25 students / 4 graders → 7·6·6·6 then next task the +1 rotates; admins always included;
     drop → pool badge; rebalance picks under-loaded graders and avoids repeat pairs when possible.
4. **Admin**: `/admin/overview` (students × tasks matrix), `/admin/graders` (assigned/done/remaining/avg time),
   `/admin/students/[id]` (timeline), `/admin/users` (users + invites, role-first invite flow, copy link once),
   `/admin/tasks` (Moodle assignment ↔ form URL ↔ responses sheet ↔ spec, "parse form" preview, weights preview),
   `/admin/import-export` (xlsx dry-run diff → apply; export), `/admin/audit`.
5. **Profile** `/profile` — grader code, (AI key slot left for S5).
6. Screenshots of every real screen (light+dark, 1440 & 1024) into `docs/screens/`.

## Definition of Done (from `apps/web`)
`npm run lint` · `npx tsc --noEmit` · `npm test` · `npm run build` · `npm run test:e2e` — paste outputs.
Headline: e2e flows passed (grader grades a student end-to-end on fixture data; admin allocates with rotation
confirm; grader blocked from another grader's student).

## Reply
Draft PR description: DoD outputs, screen list, deviations/skips and why, questions.
