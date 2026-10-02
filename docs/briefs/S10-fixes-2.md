# S10 fixes, round 2 — same local session, branch `s10-copy-review` (last round)

Supervisor verification of `f9426b1`: checker 281 passed / 1 skipped · lint ✓ · typecheck ✓ · 93 files / **1020
tests** ✓ · build ✓ · **96 e2e** ✓. Re-verification (Opus): items 0, 4 and 7 closed; **item 3 not closed** (the
brief's own repro gives the same output as before); items 1, 2, 5 and 8 partial. No CRITICAL or HIGH. The
reviewer's scripts are in the supervisor scratchpad `rvn/` (read only):
`/private/tmp/claude-501/-Volumes-PortableSSD-Projects-IAS0220-grading/14d75583-1c38-46ea-b4bc-cd3c4d731ade/scratchpad/rvn/`
(`tmpl.py` equivalent, `item1_checker.py`, `perf_multi.py`, `asym.py`, `vt/repro.test.ts`). Turn each into a
failing test in the repo first. TDD, full DoD, "Fix round 2" section in PR #9.

## MEDIUM
1. **Item 3 is not closed: starter code between copied blocks is still highlighted.**
   - The brief's repro still reports `('node.py', (2,13), (2,13), 95)`, which includes template lines 7–9.
   - Cause: the edge k-grams of each chain reach one line into the template, so the two chains are line-adjacent and
     `_Run.touches()` merges them again.
   - Fix:
     - `touches()` refuses a merge when starter-code tokens lie between the two runs' token ranges.
     - As a backstop, split final regions at starter-code lines on **both** sides. Keep the peer's starter-code
       hashes and line marks too; this closes the subject-only clipping LOW.
   - The repo test must be **the brief's exact repro** (short helper lines), plus the asymmetric fixture case
     (`asym.py`: subject `(13,29)` vs peer `(11,29)` should clip the same starter-code lines on both sides).
2. **Multi-file cost still unbounded.** Per `perf_multi.py`, 40 files per student (843 KB) take 171 s, against the
   180 s timeout.
   - Use one hit budget per (subject, peer) across all file pairs, plus a cheap pre-filter that skips file pairs
     whose fingerprint intersection is below the k-gram minimum.
   - Run `_trim` only on runs that will be emitted, after `_drop_contained` and `MAX_REGIONS`.
   - Test: the 40-file case finishes `compare` in < 5 s with regions on the normal fixtures unchanged.
3. **Item 1, the realistic variant.** The real checker emits `shared_files: ['main.py']` (subject base names), and
   then `peerCopies(..., [B], "a/main.py")` serves B's `pkg/main.py`, which no region names.
   - Use the base-name fallback **only when the hit has no regions at all** (pre-0.2.0 reports).
   - Apply the same rule in `peerSharedFile`, so the single-peer panel can't serve it either.
   - Test with the report exactly as `item1_checker.py` produces it.

## LOW
4. `SimilarityPanel` ignores `stale`. Mark stale hits ("Peer resubmitted — re-analyse"), disable their compare
   buttons, and refuse stale peers in `peerSharedFile`. Test.
5. Queued comparisons run after the client has gone. Inside the queued job, check `request.signal.aborted` and return
   early (204/499); add a 30 s timeout on each chained job so a hung job can't block the user's queue. Tests: abort
   releases the queue; a hung job times out.
6. Item 6's named case (`def other(self):` vs `def zzz(self):` both normalising to `def V ( self ) :`) is a genuine
   token-identical line. **Accepted as is**; no change needed.

## Definition of Done (reply to `rosgrader-grading-hub` with the outputs)
Checker `.venv/bin/python -m pytest -q` · `apps/web`: `npm run lint` (0 warnings) · `npm run typecheck` · `npm test`
· `npm run build` · `npm run test:e2e`. Note: S7 may run builds on newpc but not e2e on the Mac; if e2e ports are busy,
wait and retry.
