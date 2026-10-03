# S23 brief — worker `rosgrader-s18-files` — files, relay and deploy follow-ups (v0.13)

**Why:** close the open follow-ups outside the web UI. The update on newpc on 2026-10-03 failed once because the
user's interactive shell runs nvm Node 22, while the release was built for the system Node 20.

## Setup
- **Branch:** `s23-followups-ops`, created from origin/main (v0.12.1 or later).
- **PR:** a draft titled "S23: files, relay and deploy follow-ups".
- **Rules:** the same as S22:
  - TDD.
  - Synthetic data only.
  - No network in tests.
  - No merge, no force push, no AI trailers.
  - Don't access newpc.
  - Run e2e under the shared lock.
  - Run plain test:clock.
  - No clones.
- **Migration:** none.

## Build
1. **The update CLI pins the system Node** (`deploy/bin/rosgrader`, `deploy/bin/rosgrader-move`, `install.sh` only if
   needed).
   - Every node or npm call (dbtool, npm ci, build) runs with `PATH=/usr/local/bin:/usr/bin:/bin` plus the CLI's own
     directory, which is the same PATH as the units.
   - Before building, it refuses with a clear message if that Node's major version differs from the one the current
     release was built with. Record the version in the release dir.
   - Test with a fake nvm node first on PATH.
   - Keep `install.sh` and the units byte-identical, or update the frozen-hash test deliberately and explain why.
2. **Archive pending or unavailable** (`lib/grades/analysis.ts`): when an archive in the submission is still pending
   or unavailable, the analysis is never stored as done. Use the same handling as `view.transient`. Decide readiness
   from what `prepareArchives` returned, not from a second clock read.
3. **Download temp name** (`lib/moodle/files.ts` / `client.ts`): download to a dot-leading random temp name. A student
   file named `x.zip.part` must not collide.
4. **`safeSegment`** (`lib/files/paths.ts`): strip control characters before NFC so the function is idempotent. Strip
   the C1 controls (U+0080–U+009F) and the bidi overrides (U+202A–U+202E, U+2066–U+2069). Fuzz test:
   f(f(x)) === f(x), with no leading dot and no separators.
5. **`checkerInput` copy path tests**: cover the EXDEV/EPERM fallback, and confirm that EEXIST is never copied over.
6. **Relay number display** (`services/relay`): add `#idRemoteNGC_DisplaySign` explicitly to `MS.numberDisplay`, as
   seen live on 2026-10-03. Mark it confirmed in the selectors table, and add a fixture test.

## Definition of Done
- **Relay:** lint, tsc and vitest pass.
- **Web:** the full set passes (lint, typecheck, test, test:clock, build, e2e in both configs).
- **Repo root:** test:deploy and test:release pass.
- **Review:** run a security-reviewer pass.
- **Report:** reply to `rosgrader-v0-12-improvements` with the PR, sha, CI and tails.
