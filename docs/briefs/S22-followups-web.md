# S22 brief — worker `rosgrader-s19-history` — web follow-ups (v0.13)

**Why:** close every open web-side follow-up from the v0.12 reviews, so the app is finished before the user starts
testing and inviting graders.

## Setup
- **Branch** `s22-followups-web`. Start from origin/main (v0.12.1 or later): `git fetch origin && git switch -c
  s22-followups-web origin/main`. Use your existing worktree, or create `/Volumes/PortableSSD/Projects/IAS0220_grading-s22`.
- **Draft PR** "S22: web follow-ups".
- **Rules** (as in S18–S21):
  - TDD, synthetic data, no network in tests.
  - No merge, no force push, no AI trailers.
  - No newpc access and no `.env` reads.
  - Files under 800 lines.
  - Every e2e run goes under `/tmp/rosgrader-e2e.lock`.
  - Run plain `npm run test:clock`.
  - Disk: no clones; keep scratch files small.
- **Migration:** you own **0022**. Its `when` must be greater than 0021's (1790990789915). The journal test enforces
  this.

## Build
1. **Excel dry-run fingerprint** (`lib/excel/**`, `admin/import-export/**`, `components/admin/WorkbookImport.tsx`).
   - The dry run returns a fingerprint: sha256 of the uploaded bytes plus a hash of the computed plan.
   - Apply must send it back. The server recomputes it inside the transaction and refuses with 409 on mismatch.
     Mismatches include another file chosen during an in-flight dry run, the DB changing in between, or Replace
     toggled.
   - A missing `dryRunOverwrite` counts as "off".
   - Drop a late dry-run response after `invalidate()`: use a generation ref.
2. **audit_log index**: migration 0022 adds `(target, action)` to `audit_log`, used by the "Link broken" query
   (`lib/rubrics/task-sheet.ts`). Remove the scan comment. Add a test that EXPLAIN QUERY PLAN uses the index.
3. **One e2e-seam helper**: `lib/env/e2e-seam.ts` exporting `isE2eSeamEnabled(env)`, meaning NODE_ENV is development
   or test AND ROSGRADER_E2E === "1". Use it from `lib/ai/providers.ts` and `lib/rubrics/form-source.ts`, and keep
   their tests.
4. **Top bar at 320 px with Large text** (`components/shell/**`): there must be no horizontal overflow at 320, 375 and
   390 px for S, M and L. The user menu and the notifications count stay reachable.
5. **Flaky e2e tests.**
   - `s21-comfort.spec.ts:68`: "database is locked" when the test writes the DB while the server writes. Use the
     app's own seams, or retry with busy_timeout.
   - `rubric-sheet.spec.ts:54`: the "Move item up" stability timeout.
   - For each, show it failing under `--repeat-each=10` with CPU throttling before the fix, and passing after.
6. **Rubric points input**: already clamped. Check that the server schema bounds match, and fix any mismatch.

## Tests
A unit test for each item. Add e2e for the fingerprint 409 and for the 320 px Large layout.

## Definition of Done
- In `apps/web`: lint (0 warnings), typecheck, npm test, test:clock, build, and test:e2e in both configs.
- From the root: test:deploy.
- A security-reviewer pass, with its findings fixed.
- Reply to `rosgrader-v0-12-improvements` with the PR number, sha, CI URL and tails.
