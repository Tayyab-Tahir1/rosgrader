# S10 brief — worker `rosgrader-s10-copy` (Sonnet high) — copied-code warnings in the file and section, compare all

**Goal (one line):** when the checker finds that a student's work matches one or more other students, the grader
sees it **where it happens**. A notice appears when a matching file is opened, the copied lines are highlighted
with a pop-up naming the matching students, and one click opens a **compare view of both or all** of them side by
side.

**User requirement (2026-10-02, PLAN §3 "Copy review"):** "if there are multiple students it should show a pop-up
(in the file and also in the section which is copied) and there should be an option so the user can click and
review both or all."

Read first: `docs/PROGRESS.md` → `docs/PLAN.md` §3 → `services/checker/README.md` (report contract, compatibility
rule) → `services/checker/checker/similarity.py` + `models.py` (`SimilarityMatch`) →
`apps/web/src/components/workspace/{SimilarityPanel,SourcePane,FileTreePane,ReviewShell,types}.tsx` →
`src/lib/grades/similarity.ts` (`peerSharedFile`, access rules) → `src/lib/checker-client/diff.ts` →
`src/app/(app)/admin/similarity/**` → `src/app/(app)/review/[task]/[student]/{page.tsx,peer/route.ts}`.

## Rules
- Cloud session, branch **`s10-copy-review`** from `main`. Draft PR `S10: copy review`. No merge, no push to main.
  Conventional commits, no AI trailers.
- S9 (review gate) is finishing in parallel and also edits the review workspace (`ReviewShell.tsx` top bar).
  **Before your final push**, `git fetch && git rebase origin/main` and keep both sides.
- Allowed paths: `services/checker/**`, `apps/web/src/components/workspace/**`, `apps/web/src/components/similarity/**`
  (new), `apps/web/src/lib/grades/similarity.ts`, `apps/web/src/lib/checker-client/**`,
  `apps/web/src/app/(app)/review/[task]/[student]/**`, `apps/web/src/app/(app)/admin/similarity/**`,
  `apps/web/src/app/(app)/queue/**` (chip only), `apps/web/src/components/queue/**` (chip only),
  `apps/web/src/components/review/**` (chip only), `apps/web/e2e/**`, `fixtures/**` (synthetic only).
- TDD (`pytest` for the checker, vitest for `lib/**`), e2e for the flows. No new deps. Files < 800 lines. No network
  in tests. Synthetic data only.
- **Access rules do not widen.** A grader can open a peer's file only when that peer appears in **this** student's
  similarity result and the grader may open this student; the server checks every peer id and file path (no path
  traversal). Admins can open everything. Keep the existing peer route's checks and extend them to N peers.

## Deliverables
1. **Checker: matched regions** (additive, `schema_version` stays `"1"`; bump the checker minor version; regenerate
   `report.schema.json`):
   - Keep token → (line) positions through fingerprinting.
   - For each flagged peer, add
     `regions: [{ file, lines: [start, end], peer_file, peer_lines: [start, end], tokens }]`. Merge adjacent or
     overlapping fingerprint hits into ranges, drop ranges shorter than the k-gram, cap at 50 ranges per peer, and
     sort by file and start line.
   - Template and common-fingerprint exclusion still applies, so starter code is never highlighted.
   - Tests on synthetic fixtures:
     - a copied function shows up as the right line range;
     - a renamed-variable copy is still found;
     - template code yields no regions;
     - three students sharing one block each list the other two;
     - the schema is regenerated and old reports without `regions` still validate.
2. **Copy groups** (`src/lib/grades/similarity.ts`, pure): from the task's latest analysis results, build groups of
   students connected by flagged matches (union-find over pairs at or above the task's flag threshold).
   - Each group has its members, the max score, and its shared files.
   - The review workspace and the admin similarity page use the same function.
   - Tests: a pair, a chain of 3, two separate groups, and a sub-threshold pair excluded.
3. **In the file (code viewer, `SourcePane`)**:
   - Opening a file that has matches shows a **notice bar** at the top of the file: "Possible copying: this file
     matches **N students** (Student 07 · 82 %, Student 12 · 64 %)", with buttons **Compare all** and **Compare
     with…** (choose one).
   - The file tree marks matching files with an icon and a count.
   - The first time a student is opened in a session, a dismissible **pop-up** says "Possible copying with N
     students in K files", with buttons "Show first match" and "Compare all". It reappears when new results arrive.
4. **In the copied section**:
   - Copied line ranges are highlighted, with a gutter marker per range.
   - Hover, focus or click on a range opens a **popover** with the matching students, each with its score and the
     peer's file:lines, plus buttons **Compare this section** (opens the compare view scrolled to these lines) and
     **Compare all**.
   - Keyboard: `]` and `[` jump to the next and previous copied section. Marker colours follow the existing
     warn/fail tokens (AA contrast, reduced motion respected).
   - **The grading sheet header** shows a matching chip, "Possible copying (N students)", that opens the same
     compare view. Graders see it while filling in the sheet.
5. **Compare view** (`components/similarity/CompareView.tsx`, a dialog and also a full page at
   `/review/[task]/[student]/compare?peers=…&file=…`):
   - 2 to 4 columns: this student plus the chosen peers. If there are more than 3 peers, a picker chooses which
     ones; all group members are listed.
   - Synchronised scrolling anchored on the matched regions. Matching lines are highlighted per peer pair, with a
     colour legend per peer.
   - A file switcher limited to the shared files. "Next/previous copied section".
   - Peer names are shown as in the existing panel. A "Download all" for admins only is optional; skip it if it
     needs new deps.
   - Server: a new route or extend the existing peer route to return several peers' copies of a file in one call,
     with the access rules above.
6. **Lists**:
   - The queue row, `/admin/review` row and `/admin/similarity/[task]` show a "Copy group of N" chip; hovering
     lists the members.
   - The admin similarity page gains a **Groups** view (group → members → Compare all).
7. **Reviewer link:** in `/admin/review`, a grade from a copy group shows the chip, and Approve all already holds it
   (S9). Keep that behaviour.

## Tests
- Checker pytest as in item 1.
- Vitest: copy groups; region-to-line mapping; peer access refusals (a peer not in this student's results; a path
  traversal attempt; a grader without access to the student).
- **e2e** (synthetic fixture with a group of 3):
  - the grader opens a student and sees the pop-up;
  - opening a file shows the notice bar;
  - copied lines are highlighted, and the popover lists both peers;
  - Compare all shows 3 columns with highlights;
  - Compare this section scrolls to the range;
  - the queue chip reads "Copy group of 3";
  - a grader who doesn't hold this student is refused on the compare URL and the API.

## Definition of Done (paste in the PR)
`services/checker`: `python -m pytest -q` (its venv). `apps/web` (`npm ci` in `services/relay` first): `npm run lint`
(0 warnings) · `npm run typecheck` · `npm test` · `npm run build` · `npm run test:e2e`. Screenshots into
`docs/screens/` (1440, light and dark): the pop-up, the file notice bar, the highlighted section with its popover, the
compare view with 3 columns, and the admin groups view.

## Reply
Draft PR description: DoD outputs, contract change (fields and an example), screens, deviations/skips and why,
questions.
