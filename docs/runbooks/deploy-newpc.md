# Deploying ROSGrader on newpc

ROSGrader runs on **newpc** (Ubuntu 24.04) as three systemd **user** services behind **Tailscale Funnel**, in safe
mode, at `https://newpc.tail7ead09.ts.net:8443`. No Docker. Updates and rollback: [updates.md](updates.md).

```
Internet ──HTTPS──▶ Funnel :8443 ──▶ web 127.0.0.1:7810 ──▶ relay 127.0.0.1:7790 ──▶ headless Chrome ──▶ Moodle
                                          └────────────────▶ checker 127.0.0.1:7791 ──▶ bwrap + colcon
```

Port 443 of the same Funnel (`/` → `http://127.0.0.1:7788`) belongs to another project. Never change it.

## Layout

| Path | What |
|---|---|
| `~/Projects/rosgrader/releases/<vX.Y.Z>/` | One full checkout per release, each with its own `node_modules`, `.next` and checker `.venv`. The last 3 are kept. |
| `~/Projects/rosgrader/current`, `previous` | Symlinks to the active and the previous release. The updater switches them atomically. |
| `~/Projects/rosgrader/repo.git` | Bare mirror of the GitHub repo, fetched through the deploy key. |
| `~/Projects/rosgrader/shared/data/` | `DATA_DIR`: `rosgrader.sqlite`, submissions, media. **Real student data. Never leaves newpc**, never goes in git or chat. Mode 0700. |
| `~/Projects/rosgrader/shared/backups/` | `daily-*.sqlite` (newest 14 kept), `pre-update-*` / `pre-rollback-*` / `failed-update-*` (newest 5 kept, plus the restore point's) and `manual-*` (kept). |
| `~/Projects/rosgrader/shared/tailscale/` | State and socket of the app's own Tailscale node `rosgrader` (`rosgrader-tailscaled`). Holds the node key: never copy it except through `rosgrader export`. |
| `~/Projects/rosgrader/shared/exports/` | Default place for `rosgrader export` archives (encrypted; delete them after the import, [move-server.md](move-server.md)). |
| `~/Projects/rosgrader/shared/update.log` | Every `rosgrader` run, and the build output of updates. No secrets. |
| `~/.config/rosgrader/env` | Secrets and settings. **Mode 0600.** Never `cat` it into a terminal you share, a log or a chat. |
| `~/.config/systemd/user/rosgrader*` | The units, the target and the backup timer (copied from `deploy/systemd/`). |
| `~/.local/bin/rosgrader`, `rosgrader-move` | The CLI (`deploy/bin/rosgrader`); `export`, `import` and `tailscale` run its sibling `rosgrader-move`. |

## Ports and units

| Unit | Listens on | Runs |
|---|---|---|
| `rosgrader-web` | `127.0.0.1:7810` (Funnel `:8443` → here) | `next start -p 7810 -H 127.0.0.1` in `current/apps/web`; health `GET /healthz` |
| `rosgrader-relay` | `127.0.0.1:7790` | `tsx src/main.ts` with system Google Chrome, headless; health `GET /healthz` |
| `rosgrader-checker` | `127.0.0.1:7791` (`CHECKER_PORT`; its default 7790 is the relay's) | venv `python -m checker`; health `GET /health` |
| `rosgrader.target` | — | Groups the three; `systemctl --user restart rosgrader.target` restarts all. |
| `rosgrader-backup.timer` | 03:00 daily | `rosgrader backup --daily` |
| `rosgrader-tailscaled` | — (userspace, no TUN) | A second `tailscaled` for the node `rosgrader`; `:443` → `127.0.0.1:7810` inside the tailnet, public only after `rosgrader tailscale serve --funnel`. Installed (by the next `rosgrader --update`) but **not enabled or started** by anything; not part of `rosgrader.target`. Set up in [move-server.md](move-server.md#stable-address-the-rosgrader-tailscale-node). |

Nothing binds beyond loopback; the only way in from outside is the Funnel.

## Environment variables (`~/.config/rosgrader/env`)

`deploy/install.sh` creates the file with generated secrets and never overwrites a value you changed.

| Variable | Set by | Notes |
|---|---|---|
| `DATA_DIR`, `CHECKER_DATA_ROOT` | install | `~/Projects/rosgrader/shared/data` (absolute; systemd does not expand `~`). |
| `ROSGRADER_SECRET_KEY` | install (`openssl rand -base64 32`) | Encrypts Moodle tokens and AI keys. **Losing or changing it makes stored tokens unreadable. It is covered by no backup — keep your own copy somewhere safe.** |
| `RELAY_SHARED_SECRET` | install (`openssl rand -hex 32`) | Web ↔ relay. |
| `ROSGRADER_BOOTSTRAP_ADMIN_EMAIL` | you (`--admin-email`, or edit the file) | Your TalTech email; signing in with it while no admin exists creates the first admin. |
| `ROSGRADER_BASE_URL` | install | `https://newpc.tail7ead09.ts.net:8443` |
| `ROSGRADER_TRUSTED_PROXY_HOPS` | install | `1` (Funnel is one proxy hop). |
| `CHECKER_SANDBOX_NPROC` | install | `4096`. `RLIMIT_NPROC` counts every task of the user, so the checker's default 64 makes bwrap fail on a host that also runs a desktop session; the sandbox scope's `TasksMax=128` is the real cap. |
| `ROSGRADER_LOGIN_MODE` | install | `relay` (real Uni-ID sign-in). |
| `ROSGRADER_RELAY_URL`, `CHECKER_URL`, `CHECKER_PORT`, `MOODLE_URL` | install | See [relay-ops.md](relay-ops.md). |
| `SMTP_USER`, `SMTP_APP_PASSWORD` | you, later | [gmail-noreply.md](gmail-noreply.md). |
| `GOOGLE_SA_JSON` | you, later | Absolute path to the service-account key: [google-service-account.md](google-service-account.md). |
| `ROSGRADER_SAFE_MODE` | **never set** | Unset = safe mode forced. Turning it off is [go-live.md](go-live.md), your decision. |

After editing the file: `systemctl --user restart rosgrader.target`.

## First install

Run these on newpc (`ssh newpc`) from a checkout of the repo (any branch or tag; the updater builds its own copy).

1. **Prerequisites** (once, needs sudo — run by the person at the keyboard):
   ```bash
   sudo apt install python3.12-venv                                   # the checker venv
   sudo apt install libarchive-tools                                  # bsdtar: opens .rar / .7z submissions (S18)
   sudo apt install ffmpeg                                            # converts videos browsers can't play (S47)
   sudo cp deploy/apparmor/rosgrader-bwrap /etc/apparmor.d/rosgrader-bwrap
   sudo apparmor_parser -r /etc/apparmor.d/rosgrader-bwrap            # lets bwrap use user namespaces
   loginctl enable-linger "$USER"                                     # user services survive logout and start at boot
   ```
   Chrome (`google-chrome --version`), Node ≥ 20.9 on the services' PATH (`/usr/bin/env node`), git, curl and
   openssl must already be installed.
2. **Bootstrap**: `deploy/install.sh --admin-email you@taltech.ee --no-update` creates the layout, the env file, the
   units, the timer, the CLI and the **deploy key** (`~/.ssh/rosgrader_deploy`, ssh alias `github-rosgrader`) and
   prints the public key.
3. **Authorise the key** read-only on the repo (from a machine where `gh` is logged in):
   `gh repo deploy-key add key.pub --repo Tayyab-Tahir1/rosgrader --title newpc-readonly` (no `--allow-write`).
4. **First release**: `rosgrader --update v0.9.0`. It clones the tag, runs `npm ci` and the build for web and relay,
   creates the checker venv and installs `requirements.txt` into it, migrates a new database, starts the target and
   waits for all three health checks.
5. **Funnel** (adds `:8443`; leaves `/` alone):
   ```bash
   tailscale funnel --bg --https=8443 http://127.0.0.1:7810
   tailscale funnel status          # must show both: / -> 7788 (unchanged) and :8443 -> 7810
   ```
   Remove it again with `tailscale funnel --https=8443 off`.
6. **Check**: `rosgrader status` (all active, health ok), `curl -sI https://newpc.tail7ead09.ts.net:8443/login`
   returns 200, and the app shows the amber **Safe mode — forced by server config** banner.

## The checker's build sandbox

`colcon build` of student code runs inside bubblewrap. Ubuntu 24.04 blocks unprivileged user namespaces
(`kernel.apparmor_restrict_unprivileged_userns = 1`), so without the AppArmor profile above the checker reports the
build as `skipped` with a reason. Verify after installing the profile: `GET http://127.0.0.1:7791/health` shows
`build_available: true`, and an analysis with `build: true` on a fixture returns `build.status: "ok"`. Remove the
profile with `sudo apparmor_parser -R /etc/apparmor.d/rosgrader-bwrap && sudo rm /etc/apparmor.d/rosgrader-bwrap`.

## .rar and .7z submissions (bsdtar)

The review page downloads a student's files as soon as the student is opened. A `.rar` or `.7z` is opened with
`bsdtar` from **libarchive-tools** (`sudo apt install libarchive-tools`, approved for newpc on 2026-10-03): the web
app lists it first and refuses unsafe archives (more than 5000 entries or 200 MB, `..` or absolute paths, symlinks,
hard links or devices, password protection), then extracts it into a fresh `DATA_DIR/tmp/archive-*` dir and repacks it
as `.rosgrader/<file>.view.zip` in the submission's version dir (students cannot name a file there: cached names never
start with a dot). A refusal that depends only on the file is remembered as `.rosgrader/<file>.view-refused`.

What the checker gets: a single `.rar` / `.7z` submission is analysed through its view zip. A submission of several
files goes to the checker as a fresh `DATA_DIR/tmp/checker-*` dir holding only the student's own files (an archive among
them as `<file>.zip`, its view), removed after the run. The checker analyses that dir in place and does **not** open
archives inside it, so an archive among several files is shown in the viewer but its contents are not checked.

A failure that may pass later — the sandbox did not start, a timeout under load, a read error — is **not** remembered:
the page shows "Couldn't open this archive right now — download the original instead", the web log gets one line
`archive view: bsdtar failed { archive, stage, reason, stderr }` (`journalctl --user -u rosgrader-web`), and the archive
is tried again after 5 minutes. Every .rar / .7z showing that note usually means bwrap cannot start: check the AppArmor
profile above.

Disk use while extracting is a **soft** cap: `prlimit --fsize` stops each file at 200 MB, and the total under the temp
dir is measured every 250 ms; past 200 MB the run is killed and the archive refused as too large. A run can therefore
overshoot by what bsdtar writes in one interval. Temp dirs left by a crash are swept after an hour.

bsdtar runs inside the same bwrap as the checker's builds (`--unshare-all --clearenv --die-with-parent`, the archive
bound read-only, only the temp dir writable) under `prlimit --fsize`; the AppArmor profile above covers it. In
production it is never run without bwrap and prlimit. `deploy/install.sh` only **warns** when bsdtar is missing; it
never installs anything. Without bsdtar an archive appears as one file with **Download original**, and admins see
"Install libarchive-tools to open .rar/.7z".

Check after installing: `bsdtar --version`, then open a student whose submission is a `.rar`: the tree lists its
files and `ls -a ~/Projects/rosgrader/shared/data/submissions/<task>/<moodle-id>/<version>/.rosgrader/` shows
`<file>.view.zip`. To make the app retry an archive it refused (for example after a bsdtar upgrade), delete its
`.rosgrader/<file>.view-refused`.

### Trust and hardening notes

- The AppArmor profile grants `userns` to **every** caller of `/usr/bin/bwrap` on newpc (the documented Ubuntu
  pattern), which lifts the host-wide user-namespace restriction for that one binary. Acceptable on this
  single-user box; check `aa-status | grep -i bwrap` first, because a profile that ships with a later Ubuntu release
  attaches to the same path and the two would conflict.
- The relay and checker load the same env file as the web app, but their units `UnsetEnvironment=` the web-only
  secrets (`ROSGRADER_SECRET_KEY`, SMTP, Google key path, bootstrap email). Code running as the same user can still
  read the file itself; a stricter split (separate `relay.env` / `checker.env`) is a possible follow-up.
- GitHub's ssh host key is **pinned** by `install.sh` (`StrictHostKeyChecking yes`); there is no trust-on-first-use.
- Tags are fetched without `--force`: if a release tag is moved on GitHub, `rosgrader --check/--update` refuses it
  ("cannot fetch tags"). Releases are not GPG-signed.
- `rosgrader` runs with `umask 077`: releases, backups and the log are private to the user.


## Videos in submissions (ffmpeg)

The review's **Media** tab (S47; it was "Screenshots") lists screenshots and videos (`.mp4 .m4v .mov .webm .mkv .ogv
.avi .wmv .flv .mpg .mpeg .3gp`). A video plays from the student's own file, streamed with byte ranges so seeking
works; one inside the zip is inflated once (one at a time on the server) to `.rosgrader/media/<key>.<ext>` in the
submission's version dir, at most 200 MB each and 1 GB per version in all, and removed with the rest of the version
by the daily cleanup.

What the browser can't play (AVI, WMV, FLV, HEVC, MKV / MOV in some browsers) gets a playable MP4 copy when **ffmpeg** is
installed (`sudo apt install ffmpeg`): ffprobe reads the container and codecs, and only real video containers are
read (MP4/MOV, Matroska/WebM, AVI, WMV, FLV, Ogg, MPEG), each with its own demuxer and local files only, so a playlist
renamed `.mp4` is refused. 8-bit 4:2:0 H.264 is copied as is (seconds); anything else is re-encoded to H.264 / AAC at
most 1920 px wide: one conversion at a time on the server (at most 8 waiting, then "busy, try again"), two threads,
`nice -n 10`, at most 20 minutes. The copy is `.rosgrader/media/<key>.play.mp4`; a file that can't be converted is
remembered as `<key>.failed`. ffmpeg and ffprobe run in the same bwrap + prlimit sandbox as bsdtar (the video bound
read-only, only a fresh `DATA_DIR/tmp/media-*` dir writable, an empty environment); in production never without it.
The sandbox is checked once (`ffprobe -version`); if it does not start, the web log gets `video conversion: the
sandboxed ffprobe did not start` and the video is tried again after 5 minutes. `deploy/install.sh` only **warns**
when ffmpeg is missing. Without it, a video the browser can't play shows "…the server has no video converter (an
admin can install ffmpeg)" and its **Download** link. ffmpeg is looked up again every minute, so installing it needs
no restart.

Check after installing: `ffmpeg -version`, then open a student who submitted an `.avi` or `.mkv`: the Media tab shows
"Preparing a playable copy…" for a moment, then the player.

## Backups and restore

- `rosgrader-backup.timer` runs `rosgrader backup --daily` at 03:00 (`systemctl --user list-timers | grep rosgrader`).
  Backups use SQLite's online backup, so they are consistent while the app runs. If one fails,
  `rosgrader-backup-failed.service` leaves `shared/backup-failed` and `rosgrader status` prints a **WARNING**; it
  also warns when the newest backup is older than 36 hours.
- File names in `shared/backups/`: `daily-*` (newest 14 kept), `manual-*` (`rosgrader backup`, never pruned),
  `pre-update-<old>-to-<new>-*` (the restore point of an update), `pre-rollback-*` and `failed-update-*` (the
  database as it was when an update failed or a rollback replaced it). After every successful update or rollback and
  every nightly backup, `prune_backups` keeps the newest 14 `daily-*`, the newest 5 of `pre-update-*` /
  `pre-rollback-*` / `failed-update-*` together (by the timestamp in the name), every `manual-*`, and always the backup
  named in `shared/restore-point`. Files with other names are never touched, so copy a backup you want to keep to a
  `keep-*` name. The nightly backup and updates wait while the web app's daily cleanup holds `shared/cleanup.lock`.
  The first update to an S13 release applies this pruning to the old copies, which were kept forever before; see
  [updates.md](updates.md#what-the-first-update-to-an-s13-release-changes-on-newpc) (it also installs, but does
  not enable, `rosgrader-tailscaled`, and installs `rosgrader-move`).
- Every update stops web first, then takes `pre-update-*`, so the restore point holds every grade the old release
  saved. `shared/restore-point` records which backup undoes the last switch; `rosgrader --rollback` uses that record,
  not a file name.
- Submissions and media in `shared/data/` are **not** in these backups (they are re-fetchable from Moodle). Copy
  `~/.config/rosgrader/env` somewhere safe yourself. `rosgrader export` packs all of it (database, data, env, node
  state) into one encrypted file; see [move-server.md](move-server.md).

Restore a database by hand (loses everything saved after the backup). Always keep what you are replacing with the
online backup tool, never by copying the live file (its newest writes sit in the `-wal` file):

```bash
systemctl --user stop rosgrader.target &&
cd ~/Projects/rosgrader &&
node current/deploy/dbtool.cjs current backup shared/data/rosgrader.sqlite shared/backups/before-manual-restore-$(date +%Y%m%d-%H%M%S).sqlite &&
rm -f shared/data/rosgrader.sqlite-wal shared/data/rosgrader.sqlite-shm &&
cp shared/backups/<the-file>.sqlite shared/data/rosgrader.sqlite &&
systemctl --user start rosgrader.target && rosgrader status
```

The `&&` chain matters: if saving the current database fails, nothing is deleted or overwritten.

## Everyday commands

`rosgrader status` (units, health, backups, the last daily cleanup, disk) · `rosgrader logs [web|relay|checker] [-f]` ·
`rosgrader backup` · `rosgrader --version` · `rosgrader --server-transfer` / `--server-host` / `export` / `import` / `tailscale` ([move-server.md](move-server.md)) ·
`rosgrader recover` / `unlock` (after a crashed update, see [updates.md](updates.md)).
Never run `playwright install`, never put secrets in unit files, never expose the service ports directly.
