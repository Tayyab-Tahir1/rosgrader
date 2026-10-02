# S7 fixes — worker `rosgrader-s7-deploy` (same local session, branch `s7-deploy`)

Supervisor fresh-clone verification of `f4ff290`: web lint ✓ · typecheck ✓ · 982 tests ✓ · build ✓ ·
`test:release` ✓ · `test:deploy` ✓ · `release.mjs --dry-run` ✓. Rehearsal on newpc ✓ (your report). Independent
review (Opus, data safety): 0 CRITICAL, **2 HIGH**, 2 MEDIUM, 6 LOW, all reproduced with node:test scripts driving
your `deploy/test/sandbox.mjs` harness. Fix everything **before v0.9.0 is tagged**, because this CLI will manage real
grades. TDD with the exact scenarios, full DoD, and a "Fix round 1" section in PR #10. The NPROC and
`--disable-userns` exception from my earlier message is part of this round.

## HIGH
1. **Automatic recovery destroys writes made during a failed attempt** (`deploy/bin/rosgrader` `recover` ~288-290;
   snapshot and stop order ~340-352).
   - Before `restore_db`, always save the live DB, WAL-safe:
     `dbtool backup "$DB" "$BACKUPS/failed-update-$PREV-to-$TARGET-<stamp>.sqlite"`. Fall back to copying the db plus
     `-wal`/`-shm`. Name that file in the output.
   - Take the restore-point backup **after** `stop rosgrader-web` succeeds.
   - **Abort before migrating if the stop fails** (no `|| true`).
   - Test: a grade written by the new release during the health window survives in the `failed-update-*` file. A
     grade written by the old release just before the stop is in the restore point.
2. **`--rollback` picks the restore point by filename** (~392 `grep "^pre-update-$prev-to-$cur-"`).
   - At every switch, record an explicit restore point in `shared/restore-point`: backup path, DB level, release and
     timestamp. `cmd_update` and a forward-going `cmd_rollback` both write it.
   - `--rollback` uses that record, prints the backup's timestamp in the y/N prompt ("grades saved after
     <timestamp> will be lost"), and refuses if the record is missing or inconsistent.
   - Add **`rosgrader recover`**: it reads target, previous and phase from the lock state after a crash, finishes the
     automatic recovery (with HIGH-1's safety copy) and clears the lock.
   - Fix the lock message: unlock or recover first, and never suggest `--rollback` when the phase is before
     `switching`.
   - Tests: the reviewer's chain scenario (update → rollback → grade C → rollback forward → grade D → rollback keeps
     C), and a SIGKILL during `migrating` → `recover` lands on the right release with the right DB.

## MEDIUM
3. **A failed restore is reported as success** (~174-177, 288-290).
   - `restore_db` copies to `.restore.tmp`. Only on success does it remove WAL/SHM and `mv` into place.
   - On failure it warns loudly, keeps the lock, does not restart, and exits non-zero.
   - Test: an unreadable backup → no "restored" message, the lock is kept, and the live DB is untouched.
4. **`--update <older tag>` downgrades past the schema** (~307-367). Refuse when the target's migration level is
   below the DB level or the target version is older than current, and point to `--rollback`. Test.

## LOW
5. A failed first deploy: `rm -f "$CURRENT"`, so a retry works and the target doesn't start a broken release at boot.
6. `deploy-newpc.md` manual restore uses the online backup (`dbtool backup`), never a bare `cp` of the main file.
7. Backup health: `rosgrader status` warns when the newest daily backup is older than 36 h; the backup service gets
   `OnFailure=` writing a marker that `status` shows.
8. Manual `rosgrader backup` writes `manual-*`, so it never counts toward the daily prune.
9. `rosgrader-checker.service`: `UnsetEnvironment=RELAY_SHARED_SECRET` (and any other secret the checker doesn't need).
10. `install.sh` re-run on a deployed host exits 0 with "already installed, vX running".

## Definition of Done (paste in the PR and the reply)
- `npm run test:deploy` and `npm run test:release`.
- `apps/web`: lint (0 warnings), typecheck, test, build.
- Checker pytest, run on newpc in a release venv.
- On newpc: re-run the rehearsal (local file:// origin only) including
  - a failed update with a grade written during the health window, showing the `failed-update-*` file contains it;
  - a crash-recover rehearsal;
  - the sandbox build `ok`, and the 500-process test capped.
- Then clean up the rehearsal so v0.9.0 starts fresh.
