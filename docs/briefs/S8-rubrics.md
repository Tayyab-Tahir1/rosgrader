# S8 brief — worker `rosgrader-s8-rubrics` (Opus, core) — native grading sheets: model, media, builder, Google-Form import

**Goal (one line):** make grading sheets native to ROSGrader — one versioned Rubric model with images/short
videos and per-option points, an admin **rubric builder**, a **Google Form importer** (structure + weights +
pictures), and the shared **grading-sheet component** (view mode + complete mode, submit gated on required
items) that S4 will embed in the review workspace.

Read first: `docs/PROGRESS.md` → `docs/PLAN.md` §3 rows "Grading sheets become native", "Rubric source",
"Grade output", "Allocation (updated)", §6 → `docs/briefs/S4-ui.md` items 2, 2a, 2c (how the sheet is used while
grading) → `design-system/rosgrader/MASTER.md` + `TOKENS.md` + `apps/web/src/app/globals.css` →
`apps/web/src/components/review/RubricForm.tsx` + `src/mock/rubric-task2.ts` (the approved mockup look) →
`fixtures/forms/*.json` → S2's parser on its branch: `git show origin/s2-integrations:apps/web/src/lib/google/form-parser.ts`
(and `weights.ts`) — S2 is in its fix round and will merge to main soon.

## Branching & parallel work (important)
- Branch **`s8-rubrics`** from `main`; draft PR `S8: native grading sheets`; no merge / push to main; conventional
  commits, no AI trailers.
- **S2** (`lib/{moodle,google,excel,files}`, migration 0003) and **S6** (`services/relay`, `lib/auth/**`,
  `app/login|invite|admin/users`, governance migration) run in parallel. Do **not** touch their paths.
- Allowed paths: `apps/web/src/lib/rubrics/**`, `apps/web/src/lib/media/**`, `apps/web/src/components/rubric/**`,
  `apps/web/src/app/admin/rubrics/**`, `apps/web/src/app/api/media/**`, `apps/web/src/app/mockup/rubric*/**`
  (builder/sheet demo pages on synthetic data), `apps/web/e2e/rubric*.spec.ts`, `apps/web/src/lib/db/**`
  (**additive** migration only), `fixtures/rubrics/**`, `fixtures/media/**` (tiny synthetic png/webm).
- **Migration numbering goes last:** before your final push, `git fetch`; rebase onto `main` (S2 and maybe S6
  merged by then) and regenerate your migration with drizzle-kit so numbers don't collide. If S2 has merged,
  replace your temporary adapter import path with the merged one.
- New npm deps allowed only if essential (e.g. a drag-and-drop lib like `@dnd-kit/*`); justify in the PR. Node 20
  compatible. Next.js 16: read `apps/web/node_modules/next/dist/docs/` for route handlers, file uploads, streaming.
- TDD for `lib/**`; e2e for builder + sheet flows; no network in tests; no real personal data; files < 800 lines.
- Use the vendored design skills (`.claude/skills/`: `frontend-design`, `ui-ux-pro-max` checklist) and the S1
  tokens/components — same visual language as the approved mockup.

## Deliverables
1. **Rubric model v2** `src/lib/rubrics/model.ts` (+ zod): `Rubric { id, taskId?, title, description, version,
   status draft|published|frozen, source google_form|native, sourceRef?, sections: Section[] }`,
   `Section { id, title, description?, media?: Media[], items: Item[] }`, items: `grid` (rows[] × options[]),
   `single_choice`, `multi_choice`, `dropdown`, `short_text`, `long_text` (student comment / teacher comment
   roles), `text_block`, `media_block`; every answerable unit has a stable `key` + `keyNorm` (same convention as
   the checker's `row_key` / `row_key_norm` — `"<item title> [<row>]"`), `required`, and **points per option**
   (positive = earns, negative = penalty; mirrors the Numeric tab semantics already verified: value by option
   position is the *import default*, but native rubrics store explicit points per option). `Media { id, kind
   image|video, mediaId, alt, caption? }`. Pure `scoreRubric(rubric, answers)` + `validateAnswers` (missing required
   → list). Versioning: publishing freezes content; any grade referencing a version makes it immutable; "Edit"
   creates version n+1 (draft) copying n. Tests.
2. **Persistence** (additive migration): `rubrics` (+ `rubric_versions` JSON snapshot, status, createdBy, createdAt,
   publishedAt), `media` (id, sha256, mime, bytes, width/height or duration, originalName, uploadedBy, createdAt),
   `task_rubric` link (taskId → rubricVersionId current) — grades reference `rubricVersionId` (add nullable column
   on grades if needed, additive). Repository functions with admin guards (reuse S1 `assertAdmin`) + audit entries.
3. **Media** `src/lib/media/` + `src/app/api/media/[id]/route.ts`: upload (admin) with **server-side type
   sniffing** (magic bytes; allow png/jpeg/webp/gif, mp4/webm only; reject SVG/HTML/anything else), limits (image
   ≤ 10 MB, video ≤ 50 MB and ≤ 120 s — read duration from the container header without ffmpeg; if undeterminable,
   accept ≤ 50 MB and flag), store as `DATA_DIR/media/<sha256>.<ext>`, dedupe by hash; serve only to logged-in
   users with correct `Content-Type`, `X-Content-Type-Options: nosniff`, `Content-Disposition: inline`, range
   requests for video, long cache with ETag. Tests incl. spoofed extension, SVG, oversize, path traversal in id.
4. **Google Form import** `src/lib/rubrics/import-google.ts`: from S2's parsed form (adapter over its `Rubric`
   type) → Rubric v2 draft; weights from S2's `readWeights` output → option points using the verified semantics;
   **images via the Google Forms API** (`forms.get` with the service account, scope `forms.body.readonly`;
   `imageItem.image.contentUri` and item images are short-lived URLs → download immediately into media storage);
   when no service account / no access → import without images and list them as "missing images" with a
   re-try button. Mock the Forms API in tests with a synthetic payload shaped like the real API (document the
   fields you rely on). Idempotent re-import creates a new draft version, never mutates a frozen one.
5. **Shared grading-sheet component** `src/components/rubric/GradingSheet.tsx` (+ subcomponents), props:
   `{ rubric, answers, autoAnswers?, mode: 'view'|'complete', onChange, onSubmit }`:
   - renders every item type + images (click-to-zoom lightbox, alt text) + videos (`<video controls
     preload="metadata">`) at their positions; section headers like the Google Form;
   - complete mode: filter tabs **Needs you · Auto — verify · Edited · All**, "27/30 answered · 3 left",
     auto rows with evidence slot + confidence dot, "edited · auto said X" with undo, keyboard (1-9 options,
     n/p next/prev needing input), **Submit disabled until all required items answered** (lists missing ones);
   - view mode: read-only with "Submitted by … · time" slot;
   - both layouts (side panel / full sheet) via a prop; accessible (labels, focus, AA contrast, reduced motion).
   S4 will embed it in the review workspace and wire data; you provide it + stories on the mockup demo pages.
6. **Admin rubric builder** `/admin/rubrics` (list per course/task, status, version) and
   `/admin/rubrics/[id]/edit`: add/reorder (drag + keyboard) sections, items, grid rows, options; set points and
   required; attach images/videos (upload with progress, alt text); text blocks; **live preview as grader**
   (the same `GradingSheet`); validation (duplicate keys, empty options, no required items → warn); publish →
   frozen version; "Duplicate from…" another task/course; "Import from Google Form" (URL + optional responses
   sheet id for weights); assign a published version to a task. Autosave drafts.
7. **Demo** `/mockup/rubric-builder` and `/mockup/grading-sheet` on synthetic data (incl. one image + one tiny
   video from `fixtures/media/`), and Playwright screenshots (1440 light/dark) into `docs/mockups/`.

## Tests first
Model: scoring (positive/negative points, multi-choice), required validation, key normalisation, versioning
immutability (graded version cannot change; edit makes n+1). Media: sniffing, limits, dedupe, auth on serve,
range requests. Import: the four `fixtures/forms/*.json` → rubrics with the right item/row counts (task-2 29 grid
rows, task-3.1 23, task-3.2 11), weights → points, images via mocked Forms API stored as media, missing-images
path. Component: submit gating, filters/counts, edited/undo, view mode read-only, keyboard. E2E: admin builds a
sheet with an image + video → publishes → preview as grader → complete → submit enabled only when complete.

## Definition of Done (from `apps/web`, paste in the PR)
`npm run lint` · `npm run typecheck` · `npm test` · `npm run build` · `npm run test:e2e`.

## Reply
Draft PR description: DoD outputs, screenshots list, migration notes (after rebase), deviations/skips and why,
the exact Forms API fields relied on, questions for the supervisor.
