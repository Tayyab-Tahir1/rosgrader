# S7 fixes, round 2 — same local session, branch `s7-deploy` (last round)

Supervisor verification of `f050f03`: `test:release` 22/22 · `test:deploy` 91/91 · web 982/982 · typecheck · build ·
checker 278/1. Re-verification (Opus, data safety): items 1–10 closed, but the fixes add **1 HIGH and 4 MEDIUM**
(plus 1 old MEDIUM). All are reproduced with node:test scripts that drive your sandbox (read only):
`/private/tmp/claude-501/-Volumes-PortableSSD-Projects-IAS0220-grading/14d75583-1c38-46ea-b4bc-cd3c4d731ade/scratchpad/rt2/`
(`new.test.mjs` cases A–F and I, `h.test.mjs`, `k.test.mjs`, `k2.test.mjs`). Copy each scenario into
`deploy/test/` as a failing test first. Three root causes cover most of it. TDD, `test:deploy` and `test:release`,
and a "Fix round 2" section in PR #10. Fix before v0.9.0.

## Root causes (fix these, and the findings follow)
- **R1. Lock state is never advanced** after success or after a successful restore.
- **R2. The restore-point record is written before the switch or restore succeeds.**
- **R3. `current` is pointed back before the database restore succeeds.**

## HIGH
1. **K: a healthy update leaves its lock** (`deploy/bin/rosgrader` ~489-492). `DONE=1` is set, but the lock stays
   `phase=health-check migrated=1` until `sync_cli` and `prune_releases` finish. A SIGHUP or Ctrl-C during prune,
   or an `rm -rf` error under `set -e`, then leaves a lock that blocks every nightly backup, and the advised
   `rosgrader recover` undoes the healthy update.
   - Clear the lock, or set phase `done`, **at** `DONE=1`.
   - Make `sync_cli` and prune failures warnings only.
   - `cmd_recover` refuses when `current` is the lock's target and all health checks pass ("update finished; nothing
     to recover", then it clears the lock).
   - Tests: k.test and k2.test.

## MEDIUM
2. **C: `recover` run twice restores again.** After a successful restore, write `migrated=0` and phase `restored` to
   the lock, so a re-run only restarts. Test: new.test C (the grade saved after recovery stays in the live DB).
3. **F/H: `current` points at the old release while the DB has the new schema.** Switch `current` back only after
   the restore succeeds; until then, leave it on the target, keep it stopped and keep the lock. Test:
   new.test F and h.test H (after RESTORE FAILED or ABORTED, `current` is not an old release with a newer schema).
4. **A: a failed update overwrites the restore point.** Write `shared/restore-point` only after an update succeeds,
   and keep the previous record during the attempt (store the pending one in the lock state). Test: new.test A
   (`--rollback` to v0.9.0 still works after a failed v0.10→v0.11).
5. **B: a failed rollback restore can't be retried.** In `cmd_rollback`, rewrite the record only after the restore
   and the link switch succeed. Test: new.test B.
6. **E (old): `recover()` ignores a failed stop.** Abort if `stop rosgrader.target` fails, as `--update` does. Test:
   new.test E.

## LOW
7. **D:** `recover` doesn't `rm -rf` the target release when `previous` points at it.
8. **NPROC upper bound:** clamp `CHECKER_SANDBOX_NPROC` to the hard `RLIMIT_NPROC` (and at most 65 536). Catch
   `subprocess.SubprocessError` in `run_build`, so a sandbox setup failure reports the build as `error` with a reason
   instead of failing the whole report. Test with "1000000".
9. The schema check (~439) refuses when `dbtool level` fails, instead of treating it as 0. Validate the record's
   `level=` field.
10. The migrate-failure branch (~552) keeps the lock and reports when its restore fails.
11. `backup_health` uses only `daily-*` for the 36 h check. Chain the manual-restore docs with `&&`.

## Definition of Done (reply to `rosgrader-grading-hub`)
`npm run test:deploy` and `npm run test:release` (all of rt2's scenarios now in the repo and passing), checker pytest
(Mac venv read-only, or newpc), and `git diff --stat` showing only `deploy/**`, `docs/runbooks/**`,
`services/checker/checker/sandbox.py` and its test. No newpc rehearsal needed again unless you change the
`--update` happy path; if you do, use a local file:// origin and clean up afterwards.
