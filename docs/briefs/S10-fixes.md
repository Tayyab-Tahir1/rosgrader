# S10 fixes — worker `rosgrader-s10-copy` (same local session, branch `s10-copy-review`)

Supervisor fresh-clone verification of `28b122e`: checker 278 passed / 1 skipped · lint ✓ (0 warnings) ·
typecheck ✓ · 83 files / **856 tests** ✓ · build ✓ · **86 e2e** ✓. Independent review (Opus): 0 CRITICAL/HIGH,
5 MEDIUM, 3 LOW, all reproduced (repro scripts in the supervisor's scratchpad; the scenarios are below). TDD (failing
test with the exact scenario first), full DoD, and a "Fix round 1" section in the PR (item → commit → test). Same
rules as `S10-copy-review.md`, plus the checker interpreter `services/checker/.venv/bin/python`.

## 0. Rebase first: S9 is merged
`git fetch origin && git rebase origin/main`. S9 added `/admin/review` (`src/app/(app)/admin/review/**`,
`src/components/review/ReviewTable.tsx`, `src/lib/review/**`) and edited the workspace top bar (`ReviewShell.tsx`).
Keep both sides. Then **finish brief items 6 and 7**:
- the "Copy group of N" chip on `/admin/review` rows, using your `CopyGroupChip` and `copyBadges`;
- S9's Approve all already holds flagged grades, so keep that.
You may edit `src/components/review/ReviewTable.tsx` and `src/app/(app)/admin/review/page.tsx` for the chip only.

**Answer to your question:** keep the whole chained group for the chip count. Graders see names only from their own
student's direct matches, as now.

## MEDIUM
1. **Access widens through same-named files** (`lib/grades/similarity.ts` ~326/333/342, `peerCopies`).
   - Repro: A has `a/main.py` and `pkg/main.py`. The hit has `shared_files: []` and one region
     `{file: "pkg/main.py", peer_file: "pkg/helper.py"}`. B has `pkg/helper.py` and `pkg/main.py`.
     `peerCopies(..., [B], "main.py")` returns B's `pkg/main.py`, which no hit lists.
   - Fix: a peer file may be served only if it is in that hit's `shared_files` **or** is the `peer_file` of one of
     the hit's regions. Never fall back to a basename otherwise; skip or refuse that peer.
   - Choose `mineEntry` from the entry that actually matches a region's `file`, not the first suffix match.
   - Tests: the repro, plus a regression showing `peerSharedFile`-equivalent behaviour.
2. **Quadratic region building** (`services/checker/checker/similarity.py` ~218 `next(run … touches(chain))`, ~226
   `_contained`).
   - Measured: two students with 186 KB files of blocks repeated 8× in shuffled order take 78 s in `compare`
     (326M `touches` calls). The 180 s analysis timeout then turns the whole report into an error.
   - Fix: sort chains by start line and sweep (or an interval index per (file, peer_file)); replace `_contained`
     with a sort-based pass; cap chains per file pair (largest by tokens) before merging.
   - Test: that pathological fixture (generated in the test, not committed as a big file) finishes `compare` in
     < 2 s, with the same regions as before on the existing fixtures.
3. **Starter code highlighted between copied blocks** (`similarity.py` ~135/196/210, `CHAIN_GAP = 2*K`).
   - Repro: A and B share copied block 1, then a 3-line template helper, then copied block 2. One region `(2,13)` is
     reported and includes the template lines 7–9.
   - Fix: keep the template's **full** k-gram hash set, mark the subject lines covered by any template k-gram, and
     split or clip regions at those lines; also never chain across a gap containing template-covered tokens.
   - Test: the interleaved case gives two regions and no template line highlighted.
4. **"Compare this section" opens the wrong peer file** (`similarity.ts` ~342/357).
   - Repro: my `pkg/node.py` lines 1–2 match B's `pkg/util.py` (40 tokens); lines 4–5 match B's `pkg/node.py`
     (20 tokens). The compare view shows `util.py` only.
   - Fix: the route accepts a `line` hint (and/or `peer_file`). For each peer it picks the peer file whose region
     covers that line; otherwise it uses the most tokens. The column header shows a peer-file switcher limited to
     that peer's region and shared files.
   - Test: the repro opens `node.py` with `[[4,5]]` highlighted.
5. **Stale regions and groups after a peer resubmits** (`similarity.ts` ~343-357; analysis runs keyed only by the
   subject's `versionHash`).
   - Record each peer's version hash in the run, as an additive field in the stored report meta or in a column;
     `cachedPeers` already knows it.
   - `peerCopies`, `copyGroups` and `copyBadges` drop hits whose peer version is no longer current. The compare view
     and the notice say "Peer resubmitted — re-analyse to compare", with the existing re-analyse button.
   - Test: B resubmits, A's compare shows that message, and B is no longer in A's group until re-analysis.

## LOW
6. Region edges: trim leading and trailing lines where the run covers less than half of that line's tokens. Test: the
   copied method `(7,11)/(9,13)` no longer reports `(7,13)/(9,15)`.
7. `copyBadges` on every queue load: select only the latest done run per (submission, version) in SQL, and
   zod-parse only those. Add a test that counts parsed reports.
8. Compare view: `AbortController` in the fetch effect, and a per-user concurrency limit of 1 on the multi-peer
   route (a second request waits or gets 429). Test.

## Definition of Done (paste in the PR)
`services/checker`: `.venv/bin/python -m pytest -q`. `apps/web` (`npm ci` in `services/relay` first):
`npm run lint` (0 warnings) · `npm run typecheck` · `npm test` · `npm run build` · `npm run test:e2e`. Regenerate the
copy screenshots if the UI changed.
