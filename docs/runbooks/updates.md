# Releases and updates

A release is a **git tag `vMAJOR.MINOR.PATCH`** on the private GitHub repo. `v1.0.0` is reserved for go-live
([go-live.md](go-live.md)). newpc pulls tags through a read-only deploy key and builds each one into its own
directory while the old version keeps serving. Layout and install: [deploy-newpc.md](deploy-newpc.md).

## 1. Make a release (on the Mac)

```bash
git switch main && git pull           # clean tree, on main
npm run release -- --dry-run minor    # preview: version bump and the CHANGELOG section; changes nothing
npm run release -- minor              # patch | minor | major | X.Y.Z (an explicit version must be higher)
git show --stat HEAD && git tag -n    # check the chore(release) commit and the annotated tag
git push origin main vX.Y.Z           # the script only prints this line; it never pushes
```

The script refuses to run (apart from `--dry-run`, which only warns) unless the tree is clean, you are on `main`, and
local `main` equals `origin/main` — so only pushed commits are tagged.

The script bumps `version` in the root and `apps/web` `package.json` (and the lockfile entry), writes the new
`CHANGELOG.md` section from the conventional commits since the last tag (`feat`, `fix`, `perf`, `refactor` grouped;
`docs`, `test`, `chore` left out; `!` marks breaking changes), commits `chore(release): vX.Y.Z` and creates the
annotated tag. The version shows in the footer of every page and on **About** with the git sha.

If `main` only accepts pull requests, push the release commit through a PR first and tag the merge commit
(`git tag -a vX.Y.Z <sha> -m vX.Y.Z && git push origin vX.Y.Z`); the tag must point at a commit on `main`.

## 2. Update newpc

```bash
ssh newpc
rosgrader --check                # fetches tags; lists newer releases with their CHANGELOG sections
rosgrader --update               # latest tag; or: rosgrader --update v0.10.0
```

`--update` does, in order, logging to `shared/update.log`:

1. takes the lock `shared/update.lock` (refuses if a previous update is half-done, and while the web app's daily
   cleanup holds `shared/cleanup.lock` with a live pid: "try again in a minute"; a stale cleanup lock is ignored and
   left for the app to clear); refuses a target **older** than
   the running version or whose database schema is older than the database (use `--rollback` to go back);
2. checks out the tag into `releases/<v>/`;
3. `npm ci` for web and relay, the web build, the checker venv and its `requirements.txt` — **old version still
   serving**. Since v0.13 every node / npm / python3 call (dbtool too) runs with `PATH=/usr/local/bin:/usr/bin:/bin`
   plus the CLI's own directory, so an nvm Node in your shell is never used. Before building, it refuses if npm or
   `python3 -m venv` is missing, or if the system Node's major differs from the one the running release was built with
   (recorded in `releases/<v>/.rg-node`; rerun with `RG_NODE_CHANGE=1` when a Node upgrade is intended);
4. **stops web** (aborting with nothing changed if the stop fails), then backs up the database to
   `pre-update-<old>-to-<new>-*.sqlite` and records it in `shared/restore-point`. Taking the backup after the stop
   means it holds every grade the old release saved;
5. runs the migrations and checks that the database is then at exactly the release's migration level (any other
   level fails the update, which rolls back like a failed migration), switches `current`, installs the release's unit files and CLI, restarts `rosgrader.target`;
6. waits (up to 90 s) for web `/healthz`, relay `/healthz` and checker `/health`;
7. **if anything fails after step 4 starts** (including a failed `systemctl` call, Ctrl-C, SIGTERM or a dropped ssh
   session): first saves the live database as `failed-update-<old>-to-<new>-*.sqlite` (so grades the new release saved
   during its short life are never lost), then switches `current` back, restores the restore point *only if
   migrations ran*, restarts and prints what happened. If stopping the services, saving or restoring fails it stops, keeps the lock, leaves
   `current` on the new release (never the old one on a newer schema) and says so — it never reports a restore that did
   not happen. After a successful restore the lock records that, so running `recover` again only restarts. A build or stop failure changes
   nothing at all.

Then it prunes to the last 3 releases (always keeping `current` and `previous`) and prunes the backups (newest 5
update/rollback copies and 14 dailies kept, the restore point's backup always; see
[deploy-newpc.md](deploy-newpc.md#backups-and-restore)). The lock is released as soon as the
health check has passed; installing the new CLI and pruning afterwards only warn if they fail, so a healthy update
never leaves a stale lock. `shared/restore-point` is written at that moment, so a failed attempt never replaces the
record of the last good update.

### The update to v0.13: run it with the system PATH

The CLI that runs `--update` is the one already installed, and before v0.13 it did not pin Node. An nvm Node first on
the interactive shell's PATH (the 2026-10-03 failure: nvm Node 22) would then run dbtool and the build. Run this one
update with the system PATH:

```bash
env PATH=/usr/local/bin:/usr/bin:/bin ~/.local/bin/rosgrader --update
```

It installs the v0.13 CLI, which pins the PATH itself, so later updates are plain `rosgrader --update` again.

### What the first update to an S13 release changes on newpc

Read this before the first `rosgrader --update` to a release that contains S13. The update itself works as above;
in addition:

- It installs `rosgrader-tailscaled.service` into `~/.config/systemd/user/` and reloads systemd, but does **not**
  enable or start it. The app keeps running behind the `:8443` Funnel until you do the steps in
  [move-server.md](move-server.md#stable-address-the-rosgrader-tailscale-node).
- It installs `~/.local/bin/rosgrader-move` next to `~/.local/bin/rosgrader` (for `rosgrader export`, `import` and
  `tailscale`).
- After the switch, `prune_backups` runs for the first time. It keeps the newest 14 `daily-*`, the newest **5** of
  `pre-update-*` / `pre-rollback-*` / `failed-update-*` together (a `.sqlite` and its `.sqlite.files` count as one),
  every `manual-*` and always the backup named in `shared/restore-point`. Older update copies, which were kept
  forever until now, are **deleted**. To keep one, rename it before updating, e.g.
  `mv ~/Projects/rosgrader/shared/backups/pre-update-v0.9.0-to-v0.9.1-….sqlite ~/Projects/rosgrader/shared/backups/keep-pre-update-v0.9.0-to-v0.9.1-….sqlite`
  (names that do not match the patterns are never touched).
- The cleanup interlock is active: `--update`, `--rollback`, `backup` (and the timer's `backup --daily`), `export`
  and `import` refuse while the web app's daily cleanup holds `shared/cleanup.lock` with a live pid ("try again in
  a minute"). A lock with a dead pid, or a pid reused by another process (its start time in the lock differs from
  `/proc/<pid>/stat`), is ignored and left for the app to clear.

## 3. Roll back

```bash
rosgrader --rollback
```

> **v0.9.3 → S14 (migration 0017) is one-way for Moodle access:** run `rosgrader backup` before `--update`. A rollback
> to v0.9.3 restores the pre-update backup (Moodle connections made since are lost); plan on admins reconnecting Moodle
> by signing in with Uni-ID again ([moodle-connection.md](moodle-connection.md)).

Switches to the previous release. If that release expects an **older database schema** than the current database,
the command reads `shared/restore-point` (and refuses if it is missing or belongs to other releases), prints
"grades saved after *<time of the backup>* will be lost" and asks `y/N`. It keeps the current database first as
`pre-rollback-*.sqlite` (taken after the services stop) and restores the recorded backup. Without a schema difference
nothing is restored and no data is lost; going forward again migrates the database for the newer release. Each
switch records a new restore point, so rolling back and forward repeatedly never restores a stale backup.

## 4. When something is stuck

| Symptom | Fix |
|---|---|
| "a previous update did not finish" | The machine or the session died mid-update (SIGKILL, power loss). Run `rosgrader recover`: it reads target, previous and phase from the lock, saves the live database as `failed-update-*`, restores the restore point if migrations ran, returns to the previous release and clears the lock. If the interruption happened before anything was stopped it just clears the lock (`recover` or `unlock`). `rosgrader unlock` alone never undoes anything; use it only after checking by hand. Both refuse while the update's process is alive. |
| "RESTORE FAILED" / "RESTORE ABORTED" | The live database was not touched (or could not be saved first). The services stay stopped and the lock stays. Fix the cause (disk space, permissions on `shared/backups`), then `rosgrader recover`. |
| "cannot fetch tags … would clobber existing tag" | A release tag was moved on GitHub after newpc saw it. Do not deploy it. Find out who moved it; tags are immutable, so publish a new patch release instead. |
| "the daily cleanup is running (pid N)" | The web app's 04:00 cleanup is deleting caches. Wait a minute and run the command again. |
| "a previous update (target ) was interrupted while started" | A `rosgrader export` or `import` died (they take the same lock with an empty target). Nothing was migrated: check `systemctl --user start rosgrader-web` (an export stops web briefly), then `rosgrader unlock`. |
| "build failed" | Nothing changed. The log's last lines are printed; the full output is in `shared/update.log`. Fix, tag a new patch release, update again. |
| Rolled back, but health also fails | The lock stays. `rosgrader logs web`, `rosgrader status`; the env file or a unit may be wrong. |
| Update succeeded, app misbehaves | `rosgrader --rollback` (read the data-loss warning). |

## Writing migrations so rollback stays safe

Migrations are forward-only SQL in `apps/web/drizzle/`. Prefer additive changes (new tables or nullable columns):
the previous release then runs unchanged on the new schema, but `--rollback` still restores the pre-update backup
whenever the schema level differs, because the updater cannot tell which changes are compatible.
