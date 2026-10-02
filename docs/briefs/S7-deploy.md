# S7 brief — worker `rosgrader-s7-deploy` (Sonnet high, local session on the Mac, works on newpc over SSH)

**Goal (one line):** run ROSGrader on newpc as background services behind Tailscale Funnel
(`https://newpc.tail7ead09.ts.net:8443`), in **safe mode**, with a `rosgrader` command for versioned updates and
rollback, daily backups, and runbooks, so the user can do the live login test on the real deployment.

Read first: `docs/PROGRESS.md` → `docs/PLAN.md` §3 rows "Updates & versions", "Safe mode", "Domain", "Stack",
"Admin review before publish" → `apps/web/.env.example` → `docs/runbooks/*.md` (relay-ops, safe-mode,
gmail-noreply, moodle-publish, uniid-live-test) → `services/checker/README.md` → `services/relay/README.md`
(if present) and `services/relay/src` config.

## Facts about newpc (supervisor survey 2026-10-02, read-only)
- Ubuntu 24.04.3, x86_64, 14 cores, 30 GiB RAM, 324 GB free. SSH alias `newpc` (tailnet) / `newpc-lan`.
- Node 20.20.2 / npm 10.8.2, Python 3.12.3 (**`python3.12-venv` NOT installed**), Google Chrome 143,
  bubblewrap 0.9.0, ROS 2 Jazzy in `/opt/ros/jazzy`, git 2.43, `~/.ssh/id_ed25519` present.
- `kernel.apparmor_restrict_unprivileged_userns = 1`, and no bwrap AppArmor profile, so the checker's sandbox build
  currently reports `skipped`.
- **Tailscale Funnel is already on:** `https://newpc.tail7ead09.ts.net` (port 443) `/` → `http://127.0.0.1:7788`.
  **Do not change or remove it.** Nothing listens on 7788 now, but it isn't ours. ROSGrader uses **port 8443**.
- `loginctl … Linger=no`: user services stop at logout until linger is enabled.
- Ports in use: 22, 9510, 9512, 5345, 631, 53, tailscale 443. Existing projects in `~/Projects`: claude_server,
  facefusion, facefusion-gpu-router, smart-tv. **Never touch them or their services.**

## Ports and layout (fixed)
- web `127.0.0.1:7810` (Funnel `:8443` → it) · relay `127.0.0.1:7790` · checker `127.0.0.1:7791` (`CHECKER_PORT`;
  its default 7790 collides with the relay, so set it explicitly; web `CHECKER_URL=http://127.0.0.1:7791`).
- `~/Projects/rosgrader/`:
  - `releases/<version>/` holds full checkouts, each with its own `node_modules`, `.next` and checker venv;
  - `current` is a symlink to the active release;
  - `shared/` holds data that lives across releases.
- `shared/data/` is `DATA_DIR`: SQLite, submissions and media. `shared/backups/` keeps the daily and pre-update DB
  backups.
- Secrets live in `~/.config/rosgrader/env` (mode 0600, outside the repo): `ROSGRADER_SECRET_KEY`,
  `RELAY_SHARED_SECRET`, `ROSGRADER_BOOTSTRAP_ADMIN_EMAIL` and later `SMTP_*` and `GOOGLE_SA_JSON`. The Google
  key file goes in `~/.config/rosgrader/` (0600).

## Rules
- Branch **`s7-deploy`** from `main` in your worktree (`/Volumes/PortableSSD/Projects/IAS0220_grading-s7`).
  Draft PR `S7: deploy, updater, runbooks`. Conventional commits, no AI trailers, never push to main.
- Allowed repo paths: `deploy/**` (new), `scripts/**` (new; release tooling), `docs/runbooks/**`, `CHANGELOG.md`
  (new), root `package.json` (new, release script only), `apps/web/src/components/shell/**` and
  `apps/web/src/app/(app)/about/**` (show the version), `apps/web/next.config.*` (only to expose the version),
  `apps/web/e2e/**` (version test).
- **On newpc you may, without asking:** read anything; create and edit files under `~/Projects/rosgrader`,
  `~/.config/rosgrader` (env file: generated secrets only), `~/.config/systemd/user/rosgrader-*` and
  `~/.local/bin/rosgrader`; run `npm ci`, builds, tests, and `systemctl --user` for **rosgrader-* units only**.
- **Ask the supervisor first** (send a message to `rosgrader-grading-hub` and wait; the user decides) before each of:
  - (a) any `sudo` command; **the user runs those themselves**, so give the exact command;
  - (b) `pip install` into the checker venv;
  - (c) adding the Funnel `:8443` mapping;
  - (d) enabling linger;
  - (e) adding the GitHub deploy key;
  - (f) creating a git tag or GitHub release;
  - (g) anything touching other projects, other services, system config or the existing Funnel `/` mapping.
  The user has pre-approved (a)–(f) in principle (see "Approved by the user" below), but announce each one before
  doing it.
- **Never** print, log or commit secrets (`.env*`, the env file, keys, app passwords). Generate secrets on newpc
  (`openssl rand`), never on the Mac. The user types the bootstrap admin email into the env file, or tells it to
  the supervisor.
- **Safe mode stays forced:** `ROSGRADER_SAFE_MODE` is unset in the env file. Going live is the user's own later
  step.
- Real student data never leaves newpc; nothing from newpc's DB goes into the repo or chat.

## Deliverables
1. **Services** (`deploy/systemd/*.service`, installed as user units):
   - `rosgrader-web` runs `next start -p 7810 -H 127.0.0.1` from `current/apps/web`.
   - `rosgrader-relay` (system Chrome, headless) and `rosgrader-checker` (venv python `-m checker`, with
     `CHECKER_DATA_ROOT` etc.).
   - All load `EnvironmentFile=%h/.config/rosgrader/env`, use `Restart=on-failure` and
     `WorkingDirectory=%h/Projects/rosgrader/current/...`, with sensible `MemoryMax` limits.
   - `rosgrader.target` groups them.
   - Health endpoints: web `/healthz` (add it if missing, as a tiny route), checker `/health`, relay health.
2. **Checker venv and sandbox:**
   - The venv is created with `python3 -m venv` after the user installs `python3.12-venv`. Fallback:
     `--without-pip --system-site-packages` with `python -m pip`, as on the S3 verification.
   - Checker deps come from `requirements.txt`, after approval (b).
   - bwrap: write `deploy/apparmor/rosgrader-bwrap` (a profile allowing userns for `/usr/bin/bwrap`, the standard
     Ubuntu 24.04 `bwrap-userns-restrict` pattern). The user installs it with sudo.
   - Verify that the checker's sandbox `colcon build` on a synthetic fixture now reports `ok` instead of `skipped`
     (ROS Jazzy sourced inside the sandbox per the checker README).
3. **`rosgrader` CLI** (`deploy/bin/rosgrader`, bash, `set -euo pipefail`, installed to `~/.local/bin`). Commands:
   - `--version`: active version, git sha, data dir.
   - `--check`: `git fetch --tags` via the deploy key; lists newer `v*` tags and prints their `CHANGELOG.md` sections.
   - `--update [vX.Y.Z]` (default: latest tag), in order:
     1. refuse if a previous update is half-done (lock file);
     2. check out the tag into `releases/<v>`;
     3. `npm ci` (web and relay), web build, checker venv and deps;
     4. **while the old version keeps serving**, back up the DB (`sqlite3 .backup`, or better-sqlite3 backup via
        node);
     5. stop web, run migrations (the app's migrate step), switch `current`, start the target;
     6. health checks with a timeout;
     7. on failure, switch back automatically, restore the DB backup only if migrations ran, restart, and print
        what happened.
   - `--rollback`: switch to the previous release. If its migration level is lower than the current DB, warn that
     the pre-update backup will be restored and that grades saved since then are lost; ask `y/N`.
   - `status`: units, health, version, disk use.
   - `logs [web|relay|checker]`: journalctl for the rosgrader units.
   - `backup`: an immediate DB backup.
   - `--help`.
   - Keep the last 3 releases and 14 daily plus all pre-update backups (prune older).
   - Every run logs to `shared/update.log`.
   - Tests: `deploy/test/` with bats-style plain bash tests, or a node test that runs the script against a fake
     `releases/` tree and a fake health URL. No network. Cover lock, rollback-on-failed-health, prune and version
     parsing.
4. **Daily backup**: a `rosgrader-backup.timer` user timer at 03:00 that runs `rosgrader backup`.
5. **Release tooling (Mac side)**:
   - `scripts/release.mjs` (no new deps), run as `npm run release -- patch|minor|major` from the repo root:
     1. require a clean tree on `main`;
     2. bump `version` in the root and `apps/web` `package.json`;
     3. generate the new `CHANGELOG.md` section from conventional commits since the last tag (feat / fix / perf /
        refactor grouped; docs / test / chore omitted);
     4. commit `chore(release): vX.Y.Z` and create an annotated tag `vX.Y.Z`;
     5. print the push command. **Never push by itself.**
   - Tests for the changelog grouping.
   - The app shows the version (from `package.json` at build time) in the footer for everyone and on About with
     the git sha.
6. **Deploy key**: on newpc, `ssh-keygen -t ed25519 -f ~/.ssh/rosgrader_deploy -N ""` plus an ssh config `Host`
   alias `github-rosgrader`. Add it read-only to the repo after approval (e), using `gh repo deploy-key add` from
   the Mac (gh is logged in). The `origin` of the releases is `git@github-rosgrader:Tayyab-Tahir1/rosgrader.git`.
7. **First deploy**:
   - Tag **`v0.9.0`** after approval (f); `v1.0.0` is reserved for go-live.
   - Bootstrap with `deploy/install.sh`, which is idempotent: creates the layout, the env file with generated
     secrets and placeholders, the units, the CLI and the timer, then `rosgrader --update v0.9.0`.
   - Funnel: `tailscale funnel --bg --https=8443 http://127.0.0.1:7810` after approval (c), then confirm the
     existing `/` → 7788 mapping is unchanged.
   - Set `ROSGRADER_BASE_URL=https://newpc.tail7ead09.ts.net:8443` and `ROSGRADER_TRUSTED_PROXY_HOPS=1`.
   - Verify `curl -sI https://newpc.tail7ead09.ts.net:8443/login` returns 200 from the Mac.
   - The supervisor confirms from a phone-like viewport.
8. **Runbooks** (`docs/runbooks/`):
   - `deploy-newpc.md`: install, layout, ports, units, Funnel, env vars, backups and restore.
   - `updates.md`: the release flow on the Mac, then `rosgrader --check` / `--update` / `--rollback` on newpc.
   - `google-service-account.md`: a step-by-step guide for creating the GCP service account on
     e.tayyab1024@gmail.com, enabling the Sheets and Forms APIs, downloading the JSON key to newpc
     `~/.config/rosgrader/`, sharing `2026_grading_scripts` with the SA email, and setting `GOOGLE_SA_JSON`.
   - Link the existing `gmail-noreply.md`.
   - `go-live.md`: the checklist before turning safe mode off: login test passed, reviewer chosen, Gmail and SA
     configured, `ROSGRADER_SAFE_MODE=0`, then Admin → Settings → Go live, then `npm run release -- major` →
     `v1.0.0`.
9. **Security pass**: run the `security-reviewer` agent on `deploy/**` and `scripts/**` (env file perms, units
   don't expose ports beyond 127.0.0.1, Funnel only on 8443 → 7810, no secrets in logs, the CLI is safe with
   spaces in paths, the lock file). Fix what it finds.

## Approved by the user (2026-10-02)
All approved:
- (a) `sudo apt install python3.12-venv` and the bwrap AppArmor profile. **The user runs both sudo commands**; give
  the exact commands.
- (b) `pip install` of the checker's `requirements.txt` into the release's own venv.
- (c) Funnel `:8443` → `127.0.0.1:7810` (the existing `/` → 7788 mapping stays untouched).
- (d) Linger for the user.
- (e) A read-only GitHub deploy key on the rosgrader repo.
- (f) Tag `v0.9.0` and push that tag.

Announce each one before doing it. Anything outside this list (g) still needs the supervisor.

## Definition of Done (paste in the PR and the reply)
- Repo:
  - `apps/web`: `npm run lint` (0 warnings) · `npm run typecheck` · `npm test` · `npm run build`;
  - deploy tests;
  - `node scripts/release.mjs --dry-run minor` output.
- newpc:
  - `rosgrader --version`, `rosgrader status` (all three units active, health ok);
  - `rosgrader --check`;
  - a forced-failure rehearsal (temporarily break the health check in a throwaway tag or env) showing the
    automatic rollback;
  - `rosgrader --rollback` rehearsal;
  - `systemctl --user list-timers | grep rosgrader`;
  - `tailscale funnel status` showing both mappings;
  - `curl -sI https://newpc.tail7ead09.ts.net:8443/login` from the Mac;
  - the checker sandbox build on a synthetic fixture, `ok` or the exact reason it is skipped;
  - `ls -l ~/.config/rosgrader/env` (0600).

## Reply
To `rosgrader-grading-hub`: DoD outputs, PR number, what the user still has to do (sudo commands run or pending,
Gmail and SA setup), deviations and why.
