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

1. takes the lock `shared/update.lock` (refuses if a previous update is half-done);
2. checks out the tag into `releases/<v>/`;
3. `npm ci` for web and relay, the web build, the checker venv and its `requirements.txt` — **old version still
   serving**;
4. backs up the database to `pre-update-<old>-to-<new>-*.sqlite` (still serving);
5. stops web, runs the migrations, switches `current`, installs the release's unit files and CLI, restarts
   `rosgrader.target`;
6. waits (up to 90 s) for web `/healthz`, relay `/healthz` and checker `/health`;
7. **if anything fails after step 5 starts** (including a failed `systemctl` call, or Ctrl-C / a dropped ssh session): switches `current` back, restores the pre-update backup *only if
   migrations ran*, restarts, and prints what happened. A build or backup failure changes nothing at all.

Then it prunes to the last 3 releases (always keeping `current` and `previous`).

## 3. Roll back

```bash
rosgrader --rollback
```

Switches to the previous release. If that release expects an **older database schema** than the current database,
the command says so, states that **grades saved since the update are lost** (the pre-update backup is restored; the
current database is kept first as `pre-rollback-*.sqlite`) and asks `y/N`. Without a schema difference nothing is
restored and no data is lost. Rolling back twice rolls forward again.

## 4. When something is stuck

| Symptom | Fix |
|---|---|
| "a previous update did not finish" | The machine or the session died mid-update. Read `shared/update.log`, run `rosgrader status`, decide which release should be live (`--rollback` or `--update`), then `rosgrader unlock` (it refuses while the process is alive). |
| "cannot fetch tags … would clobber existing tag" | A release tag was moved on GitHub after newpc saw it. Do not deploy it. Find out who moved it; tags are immutable, so publish a new patch release instead. |
| "build failed" | Nothing changed. The log's last lines are printed; the full output is in `shared/update.log`. Fix, tag a new patch release, update again. |
| Rolled back, but health also fails | The lock stays. `rosgrader logs web`, `rosgrader status`; the env file or a unit may be wrong. |
| Update succeeded, app misbehaves | `rosgrader --rollback` (read the data-loss warning). |

## Writing migrations so rollback stays safe

Migrations are forward-only SQL in `apps/web/drizzle/`. Prefer additive changes (new tables or nullable columns):
the previous release then runs unchanged on the new schema, but `--rollback` still restores the pre-update backup
whenever the schema level differs, because the updater cannot tell which changes are compatible.
