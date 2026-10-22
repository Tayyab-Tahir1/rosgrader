# Moving ROSGrader to another machine, and its stable address

ROSGrader moves with two commands: `rosgrader --server-transfer` on the machine that runs it now, and
`rosgrader --server-host` on the new one. In between, the app travels as one encrypted archive: the database, the files
in `shared/data`, the env file, the Google key and the state of the app's own Tailscale node `rosgrader`. The node
moves with it, so the address `https://rosgrader.tail7ead09.ts.net` (and the short link `https://rosgrader.s.gy/ee`
that points at it) stays the same.

**Every step below is for you (Tayyab) to run.** Agents never run these on lab or newpc. Steps marked *sudo* or
*admin console* can only be done by you.

Related: [deploy-newpc.md](deploy-newpc.md) (layout, first install), [updates.md](updates.md) (update, rollback,
locks), [`link-page/README.md`](../../link-page/README.md) (short link).

## Quick move (two commands)

### One time first: give the app its own address (`rosgrader --server-adopt`)

Until this is done, the app answers on the machine's own name (lab: `https://lab.tail7ead09.ts.net`), which cannot
move. Run this once on the machine that runs ROSGrader now. The app keeps running.

1. *Admin console*: do steps 1–3 of [Admin console](#1-admin-console-you-at-httpslogintailscalecomadmin) below (tag,
   Funnel for the tag, a one-time auth key, no old `rosgrader` machine).
2. On the machine: `rosgrader --server-adopt`. It asks you to type `READY`, starts `rosgrader-tailscaled`, asks for the
   auth key (hidden), turns Funnel on, checks `https://rosgrader.tail7ead09.ts.net/healthz` **from the internet**, then
   switches `ROSGRADER_BASE_URL` to it and restarts the app. **Everyone signs in again once** (cookies belong to an
   address).
3. *Short.io*: edit `rosgrader.s.gy/ee` and set its destination to `https://rosgrader.tail7ead09.ts.net/`. The command
   waits up to 15 minutes until the link points there.
4. If Sign in with Microsoft is set up, it prints the new redirect URI to add to the app registration.

`rosgrader --server-adopt --undo` goes back to the previous address. If Funnel does not work on the node, see
[Fallback](#fallback-if-funnel-does-not-work-on-the-userspace-node). Leave the machine's own old Funnel for the app in
place for a few days; remove it later with `tailscale funnel --https=443 off` (never touch `:8443`).

### What you need

- **A GitHub token**: a fine-grained personal access token at
  <https://github.com/settings/personal-access-tokens/new>, *Repository access: only* `Tayyab-Tahir1/rosgrader`,
  *Contents: Read and write*, expiry 7 days. Optional: *Administration: Read and write*, so the new machine can add
  its own read-only deploy key (without it, the command prints the key and you paste it on GitHub). The same token
  works on both machines; it is typed at a hidden prompt and never stored, except as described below. Revoke it after
  the move.
- **The new machine**: Ubuntu 22.04 or 24.04, the user account that will run ROSGrader, and `sudo` for installing
  what is missing (the command offers it).

### 1. On the old machine: `rosgrader --server-transfer`

1. It checks this machine: release, services, locks, disk, that the app serves from its own node with Funnel, that
   `ROSGRADER_BASE_URL` is the node's address, and that the short link points there.
2. It asks for the token, then for `TRANSFER`. **From here ROSGrader is down** until the new machine has taken over
   (typically 10–20 minutes: upload, build, download, checks).
3. It stops the node first, then the app, and disables both, so a reboot cannot start them again.
4. It counts the rows of every table, packs and encrypts everything with a random **transfer code**, and uploads it
   in parts (progress bars) to a **draft release** `rosgrader-transfer-<id>`. Drafts are visible only to people with
   write access, create no git tag, and deleting a draft really deletes its files.
5. It prints the transfer code **once** (6 groups of 5 characters) and the commands for the new machine. Write the
   code down.
6. It starts a background watcher (`rosgrader-transfer-watch`, up to 72 h) and shows its status. You may close the
   terminal or press Ctrl-C: the watcher keeps waiting. `rosgrader --server-status` shows where it is, and
   `rosgrader --server-transfer` shows it again. While it waits, the token sits in a 0600 file in
   `shared/transfer/`, deleted when the watcher ends.

`--detach` skips the status display. `--replace` deletes an older transfer that is still on GitHub.

### 2. On the new machine: `rosgrader --server-host`

A fresh machine (the repository is private, so git asks for your GitHub username and the token as the password):

```bash
git clone --branch vX.Y.Z https://github.com/Tayyab-Tahir1/rosgrader.git ~/rosgrader-src
~/rosgrader-src/deploy/bin/rosgrader --server-host
```

A machine the app was transferred **away** from (it kept the command and its deploy key) only needs
`rosgrader --server-host`.

1. It asks for the token, finds the transfer and asks for the **transfer code**. A wrong code is refused before
   anything changes (3 tries).
2. It checks this machine and shows a table: Ubuntu, Node ≥ 20.9 (system-wide), Python ≥ 3.10 with venv, git/curl/
   openssl, Tailscale ≥ 1.60, Chrome, bubblewrap + AppArmor profile, ROS 2 Jazzy, ffmpeg/bsdtar, linger, disk, ports.
   Chrome, the sandbox and ROS are required only if they worked on the old machine. For what is missing it offers
   `sudo deploy/prereqs.sh install …` (apt, NodeSource, Google, Tailscale and ROS repositories), then checks again.
3. After the install folder (asked before the table; default `~/ROSGrader`) it asks for `HOST`, runs `install.sh --no-update`, adds the
   read-only deploy key, downloads the parts (each one checked against its sha256) and imports them: the database,
   files, settings and node state are restored, the release is built, migrated and started.
4. **Checks before anyone can reach it** (the node is still off). Every table must have exactly the old machine's row
   count, every file must match its sha256, and the services must be healthy on the right version. Also: data dir,
   address, the secret key (stored Moodle tokens can be decrypted), Moodle, SMTP login, Google key, relay, checker and
   builds. Something that worked on the old machine must work here; something that was already broken there is only
   a warning.
5. It starts the node and checks `https://rosgrader.tail7ead09.ts.net` from the internet (`/healthz` with the right
   version, `/login`) and the short link.
6. It takes a backup, deletes the encrypted parts from GitHub, posts `verified.json` and waits for the old machine.
   The old machine's watcher removes its copy only after checking again that nothing runs there and that the public
   address answers with the transferred release. Then it deletes the draft release, and both machines print a summary.

If a check fails, nothing is handed over and the old machine keeps everything. Fix the cause, then run
`rosgrader --server-host --verify`. To give up instead, run `rosgrader --server-host --abort` (it tells the old machine
and offers to remove what was imported here; type `REMOVE`), then `rosgrader --server-resume` on the old machine.

### What the old machine keeps, and moving back

After the move, the old machine has **no data, settings, backups, releases or node state** left. It keeps the
`rosgrader` commands, the (disabled) unit files, `repo.git`, the deploy key and its ssh alias, and the install root
record. So the same two commands move the app back: `rosgrader --server-transfer` on the new machine, then
`rosgrader --server-host` on the old one. `shared/transfer-last` records when it left and for which machine.

### Cancel, status, and what each failure leaves behind

| Situation | What to do |
|---|---|
| Changed your mind before the new machine started | `rosgrader --server-resume` on the old machine: deletes the release and starts the app again. |
| The new machine started but failed | `rosgrader --server-host --abort` there, then `rosgrader --server-resume` on the old one. (`--server-resume` alone asks you to type `CANCEL`.) |
| The upload was interrupted | Run `rosgrader --server-transfer` again: the app stays stopped and the upload starts over with a new code. |
| The download or import was interrupted | Run `rosgrader --server-host` again on the new machine: it continues where it stopped. |
| Nobody took over within 72 h | The app stays stopped on the old machine. `rosgrader --server-transfer` waits again; `rosgrader --server-resume` cancels. |
| After the new machine verified | `--server-resume` is refused: the app lives on the new machine. Move it back with a new transfer. |
| The new machine verified, then died for good | `rosgrader --server-resume --force` on the old machine (only while the address does not answer; type `RESUME`). Grades saved on the new machine after the move are not on the old one. |

`rosgrader --update` is refused on the old machine while a transfer is in progress, and `rosgrader status` says so.

## What moves

| In the archive | Not in the archive |
|---|---|
| `db/rosgrader.sqlite`: an online backup taken while web is stopped | `releases/`: rebuilt from the git tag on the new machine |
| `data/`: submissions, media, everything in `shared/data` except the live DB files and `tmp/` | `shared/backups/`: take the ones you need by hand |
| `env`: `~/.config/rosgrader/env` (secrets, settings) | the deploy key: the new machine gets its own |
| `tailscale/`: the `rosgrader` node's state (its identity), without the socket | the machine's own Tailscale node and the old `:8443` Funnel |
| `conf/google-sa.json`: the Google key, if `~/.config/rosgrader/google-sa.json` exists; import puts it in the new config dir and points `GOOGLE_SA_JSON` at it | |
| `INVENTORY` (server transfer only): the row count of every table, compared on the new machine | |

An archive made by v1.10.0 or newer may hold `conf/google-sa.json` (and `INVENTORY`); a `rosgrader-move` from before
v1.10.0 refuses such members, so import with a checkout at the archive's release or newer.
| `VERSION`: release tag + git sha; `MANIFEST`: sha256 of every file | |

On import, the env's **instance keys** (`DATA_DIR`, `CHECKER_DATA_ROOT`, `CHECKER_PORT`, `CHECKER_URL`,
`ROSGRADER_RELAY_URL`, `CHECKER_WORK_ROOT`, `CHECKER_TASKS_DIR`, `CHECKER_FORMS_DIR`) come from the new machine's env,
the one `install.sh` created; one the new env does not set is dropped, not copied from the archive. The rest (secrets, mail,
Moodle, `ROSGRADER_BASE_URL`, safe-mode settings) comes from the archive, but only keys the apps actually read:
`ROSGRADER_*`, `RELAY_*`, `CHECKER_*`, `MOODLE_*`, `SMTP_*`, `MAIL_*`, `MS_TENANT_ID`, `MS_CLIENT_ID`,
`MS_CLIENT_SECRET`, `MS_AUTHORITY` and `GOOGLE_SA_JSON`. Any other key is dropped, and the import prints
`not imported: KEY` for it (never the value). Set such a key again by hand if you really need it.

## Stable address: the `rosgrader` Tailscale node

`rosgrader-tailscaled.service` runs a second `tailscaled` in userspace mode (no TUN device, no root), with its
state and socket in `~/Projects/rosgrader/shared/tailscale/`. It is installed with the units of the release that
ships it, but nothing enables it. The node serves `:443` → `127.0.0.1:7810` inside the tailnet; Funnel (public
internet) is a separate, explicit step. The machine's own
node and its Funnel mappings (`/` → 7788 for the other project, `:8443` → 7810) are not touched.

### 1. Admin console (you, at https://login.tailscale.com/admin)

1. **Access controls** (tailnet policy file). Add the tag and allow Funnel for it. Merge these into the existing
   sections; do not remove anything that is already there:
   ```jsonc
   "tagOwners": {
     "tag:rosgrader": ["autogroup:admin"]
   },
   "nodeAttrs": [
     { "target": ["tag:rosgrader"], "attr": ["funnel"] }
   ]
   ```
   HTTPS certificates and MagicDNS are already on (newpc's `:8443` Funnel uses them).
2. **Settings → Keys → Generate auth key**:
   - **Reusable: off**;
   - **Ephemeral: off** (the node must survive restarts);
   - **Pre-approved: on** (only shown if device approval is enabled);
   - **Tags: `tag:rosgrader`**;
   - expiry: the shortest that fits, since it is used once, right away.

   Copy the key (`tskey-auth-…`). Do not paste it into a file, a chat or a shell command. `rosgrader tailscale up`
   asks for it.
3. **Machines**: if an old machine called `rosgrader` exists, remove it first, or the new one becomes
   `rosgrader-1`. After step 2 below, open the new `rosgrader` machine and check that **key expiry is disabled**.
   Tagged nodes normally have it disabled; if not, use **… → Disable key expiry**.

### 2. On newpc (you)

The release with this unit must be deployed first (`rosgrader --update`). Its unit file is then in
`~/.config/systemd/user/`.

```bash
tailscale version                                        # 1.60 or newer (for --auth-key=file:)
systemctl --user enable --now rosgrader-tailscaled       # starts the second tailscaled; not part of rosgrader.target
rosgrader tailscale up                                   # paste the auth key at the prompt (not echoed); tailnet only
```

`up` writes the key to a 0600 file in a private temp dir, runs
`tailscale --socket=… up --hostname=rosgrader --auth-key=file:<that file>` and deletes the file. The key never
appears in argv, the environment or a log. Then it runs `serve --bg --https=443 http://127.0.0.1:7810` on that
node. **Funnel is opt-in**: by default the app is reachable only from devices in the tailnet. Check it from a tailnet
device first (`curl -sI https://rosgrader.tail7ead09.ts.net/login`), then **go public** (needs the supervisor's
approval):

```bash
rosgrader tailscale serve --funnel      # prints a notice, then: tailscale --socket=… funnel --bg --https=443 http://127.0.0.1:7810
```

Before the funnel step it prints: **Funnel makes ROSGrader reachable from the public internet** at
`https://rosgrader.<tailnet>.ts.net`. `rosgrader tailscale up --funnel` does both in one go. `rosgrader tailscale
serve` without `--funnel` re-applies only the tailnet serve (`--no-funnel` is accepted and does the same); `status`
and `down` do what they say. To take the app off the internet again:
`tailscale --socket=~/Projects/rosgrader/shared/tailscale/tailscaled.sock funnel --https=443 off`.

**Verify:**

```bash
S=~/Projects/rosgrader/shared/tailscale/tailscaled.sock
tailscale --socket="$S" status                           # shows rosgrader (tagged) online
tailscale --socket="$S" funnel status                    # after serve --funnel: https://rosgrader.tail7ead09.ts.net (Funnel on) → 127.0.0.1:7810
curl -sI https://rosgrader.tail7ead09.ts.net/login       # HTTP/2 200 (or 307 to /login); from outside the tailnet only after --funnel
tailscale funnel status                                  # the machine's own node: / -> 7788 and :8443 -> 7810, unchanged
```

### 3. Switch the app to the new address (you)

Cookies and origin checks follow `ROSGRADER_BASE_URL`. Edit it without printing the file:

```bash
sed -i 's|^ROSGRADER_BASE_URL=.*|ROSGRADER_BASE_URL=https://rosgrader.tail7ead09.ts.net|' ~/.config/rosgrader/env
systemctl --user restart rosgrader.target && rosgrader status
```

Sign in at `https://rosgrader.tail7ead09.ts.net` (Uni-ID). Everyone has to sign in again, because cookies belong to
an origin. If **Sign in with Microsoft** is set up, first add
`https://rosgrader.tail7ead09.ts.net/login/microsoft/callback` as a redirect URI in the app registration
([microsoft-app-registration.md](microsoft-app-registration.md)). Keep the old URI until `:8443` is gone.

**Keep the `:8443` mapping** until you have confirmed the new address works for a few days. Then, and only then,
remove that one mapping on the machine's own node (it may need `sudo` or operator rights):

```bash
tailscale funnel --https=8443 off       # only :8443; never touch "/" (another project)
tailscale funnel status
```

### Fallback if Funnel does not work on the userspace node

Symptoms: `funnel --bg --https=443 …` fails, `funnel status` shows `proxy http://127.0.0.1:443` (a bare `funnel --bg 443`
on Tailscale 1.52+ points Funnel at port 443: rerun `rosgrader tailscale serve --funnel`), `funnel status` shows no Funnel, or `curl` from outside times out while
`tailscale --socket=… status` is fine. Common causes: the `nodeAttrs` funnel rule is missing or does not match the
tag, or the Tailscale version is too old. Fix those first. If Funnel still fails on the userspace node:

- keep `ROSGRADER_BASE_URL=https://newpc.tail7ead09.ts.net:8443` and the `:8443` mapping;
- optionally keep the node for tailnet-only access (`rosgrader tailscale serve`, the default);
- `rosgrader tailscale down` and `systemctl --user disable --now rosgrader-tailscaled`;
- use the short link ([`link-page/README.md`](../../link-page/README.md)) as the address people remember. Point
  it at the `:8443` URL.

A move then also changes the address: update the short link after the import.

## Manual move (fallback)

The step-by-step flow the two commands automate. Use it when GitHub is not an option (the archive is then copied
with `scp`).

### Prerequisites on the new machine (you, sudo)

- Ubuntu **22.04 or 24.04**, a user account that will run ROSGrader, and `loginctl enable-linger "$USER"`.
- **Node ≥ 20.9** installed system-wide (on `/usr/local/bin:/usr/bin:/bin`), and git, curl, openssl.
- **Python ≥ 3.10** with venv: `sudo apt install python3-venv` (or `python3.12-venv` on 24.04).
- **Google Chrome** stable (`google-chrome --version`), for the Uni-ID relay.
- **bubblewrap** and the AppArmor profile, for the checker's sandbox:
  ```bash
  sudo apt install bubblewrap libarchive-tools ffmpeg
  sudo cp deploy/apparmor/rosgrader-bwrap /etc/apparmor.d/rosgrader-bwrap
  sudo apparmor_parser -r /etc/apparmor.d/rosgrader-bwrap
  ```
- **ROS 2 Jazzy** at `/opt/ros/jazzy` (Ubuntu 24.04 only; `ros-jazzy-ros-base` plus `python3-colcon-common-extensions`),
  for the checker's sandboxed `colcon build`. The sandbox looks only at `/opt/ros/jazzy`. Without it everything else works
  (static checks, files, similarity, grading), but every build check reports `skipped`. Check with
  `curl -s http://127.0.0.1:7791/health`: it should show `"ros":true,"build_available":true`.
- **Tailscale** installed (`tailscale version` ≥ 1.60). The machine does not need to join the tailnet itself. The
  `rosgrader` node brings its own identity.
- Optional: `age` (`sudo apt install age`), for archives exported with age.

`rosgrader-move` checks Node, Python and bwrap before an export or an import, and refuses with a clear message if one
is missing.

### 1. Export on the old machine

```bash
rosgrader export                     # or: rosgrader export --out /path/new-file.rgx
```

- It refuses while an update, rollback, other export or the daily cleanup is running. It takes the update lock for
  its whole run.
- It asks for a passphrase twice (at least 12 characters; see "Crypto" below). The passphrase is never shown or logged.
- **Web is stopped for a few seconds** while the database is backed up and the files are copied. It restarts before
  the encryption starts, and it always restarts, even if the export fails.
- Output: `shared/exports/rosgrader-<version>-<stamp>.rgx`, mode 0600, plus its size. The command does not overwrite
  an existing file or follow a symlink.

### 2. Copy the file

`scp` it straight to the new machine (for example `scp old:…/rosgrader-v0.10.0-….rgx new:~/`). Do not put it in
cloud storage, chat or e-mail. It is encrypted, but it holds every secret and all student data.

### 3. Bootstrap the new machine

From a checkout of the repo **at the same or a newer release than the archive**:

```bash
deploy/install.sh --no-update        # layout, env (with this machine's paths and ports), units, CLI, deploy key
```

On a shared machine, keep the app in its own folder instead of `~/Projects/rosgrader`:
`ROSGRADER_ROOT=$HOME/ROSGrader ROSGRADER_BASE_URL=https://<host>.<tailnet>.ts.net deploy/install.sh --no-update`.
The root may hold only letters, digits and `. _ / @ + -` (it is written into the units). install.sh records it in
`~/.config/rosgrader/root`, so `rosgrader`, `rosgrader-move` and the backup timer find it without the variable.

Add the printed **deploy key** read-only on GitHub:
`gh repo deploy-key add key.pub --repo Tayyab-Tahir1/rosgrader --title <new-host>-readonly` (no `--allow-write`).
The import fetches the release through that key.

### 4. **Stop the old node first**

**On the old machine, stop the `rosgrader` node before you import:**

```bash
systemctl --user disable --now rosgrader-tailscaled
systemctl --user stop rosgrader.target          # stop the app too, so no one keeps grading on the old copy
```

**Two machines with the same node state fight over one identity.** Connections flap, and the old one may keep
answering on the address. The import asks you to type `MOVED` to confirm this step. `--force` does not skip that
question.

### 5. Import on the new machine

`install.sh` installs only `rosgrader`, so run the import from the checkout. After the import the update installs
both CLIs into `~/.local/bin`.

```bash
deploy/bin/rosgrader-move import ~/rosgrader-v0.10.0-….rgx
```

It does, in this order:

1. Refuses if this machine already has a deployment, a database or files in `shared/data`. With `--force` you must
   type `REPLACE`; the old data is then moved to `shared/replaced-<stamp>/`, not deleted.
2. Asks for the passphrase and **checks the archive's MAC before decrypting anything**. A wrong passphrase or a
   changed byte stops here, and nothing is restored.
3. Lists the archive and refuses links, devices, absolute paths, `..` and any unexpected member. It extracts into a
   private staging dir (no owners, no permissions from the archive), checks again for links, verifies every file
   against `MANIFEST`, checks that `VERSION` names a release tag, and parses the archived env strictly (only
   `KEY=value` lines, `#` comments and blank lines; one value per key; never sourced or printed). The archive is
   refused if a value ends in a backslash (systemd would join it with the next line) or if it sets a key that
   changes what the services or the CLI run or trust, or turns on development/test behaviour: `PATH`, `HOME`,
   `SHELL`, `ENV`, `BASH_ENV`, `BROWSER`, `NODE_OPTIONS`, `NODE_PATH`, `NODE_ENV`, `NODE_EXTRA_CA_CERTS`,
   `NODE_TLS_REJECT_UNAUTHORIZED`, `LD_*`, `DYLD_*`, `GCONV_PATH`, `PYTHONPATH`, `PYTHONHOME`, `PYTHONSTARTUP`,
   `PYTHONUSERBASE`, `PYTHONWARNINGS`, `OPENSSL_CONF`, `OPENSSL_MODULES`, `SSL_CERT_FILE`, `ROSGRADER_ROOT`,
   `ROSGRADER_DEV_LOGIN`, `TEST_NOW`, any `E2E_*` or any `RG_*` (the full list is `DENY_KEY_RE` in
   `deploy/bin/rosgrader-move`). Keys that are neither refused nor on the allowlist above are dropped, not refused.
4. Asks you to type `MOVED` (step 4 above), unless you pass `--no-tailscale`. It refuses, before changing anything,
   while `rosgrader-tailscaled` is running on this machine, and (without `--force`) when `shared/tailscale` already
   holds a node state.
5. Only now changes the machine: with `--force` it stops the services and moves the old data, env and node state
   aside. Then it writes the merged env (0600), restores the node state, the files and the database, then runs
   `rosgrader --update <archive's version>`: it builds, backs up, migrates if needed, starts the services and runs the
   health checks. Its exit code is the import's exit code, and `rosgrader status` is printed at the end.

### 6. Start the node and check

```bash
systemctl --user enable --now rosgrader-tailscaled
rosgrader tailscale status                        # rosgrader online; :443 → 127.0.0.1:7810 (Funnel too, if it was on before)
rosgrader status                                  # all units active, health ok
curl -sI https://rosgrader.tail7ead09.ts.net/login
```

Sign in, open a task and a student you graded recently, and check that the grade and the files are there. Then:

- **delete the archive** on both machines (`rm ~/rosgrader-*.rgx`, and `shared/exports/` on the old one);
- take a fresh backup on the new machine: `rosgrader backup`;
- once you are sure, remove the old machine's data (`~/Projects/rosgrader`, `~/.config/rosgrader`), or keep it
  stopped as the rollback for a while.

### Rollback

The old machine still has everything. To go back:

```bash
# on the new machine
systemctl --user disable --now rosgrader-tailscaled
systemctl --user stop rosgrader.target
# on the old machine
systemctl --user enable --now rosgrader-tailscaled
systemctl --user start rosgrader.target && rosgrader status
```

Grades saved on the new machine after the import are not on the old one. Export again from the new machine and
import with `--force` on the old one if you need them.

### What breaks if a step is skipped

| Skipped | What happens |
|---|---|
| `install.sh --no-update` on the new machine | Import refuses: there is no env with this machine's paths and ports. |
| The deploy key on GitHub | The data is restored, but `--update` cannot fetch the release. Add the key, then run `rosgrader --update <version>`. |
| Stopping the old node | Both machines claim `rosgrader`: the address flips between them, and the old one may serve stale grades. |
| Stopping the old app | Grades saved on the old machine after the export are lost on the new one. |
| A prerequisite (Chrome, bwrap, AppArmor) | Health is ok, but Uni-ID sign-in (Chrome) or builds (bwrap / AppArmor) fail. `rosgrader status`, `GET :7791/health` `build_available`. |
| `enable-linger` | The services stop when you log out, and do not start at boot. |
| Deleting the archive | A copy of every secret and all student data stays on disk, protected only by the passphrase. |

## Security and crypto notes

- The archive holds **secrets** (session key, relay secret, mail and Google credentials), **student data** and the
  **node identity**. Treat it like the env file and the database together: keep it encrypted, move it directly, and
  delete it after the import.
- **age** (`age -p`, scrypt + ChaCha20-Poly1305) is used when `age` is installed; it asks for the passphrase itself.
- Otherwise **openssl** with **encrypt-then-MAC**:
  - `openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt` encrypts the tar (PBKDF2-SHA256, openssl's random salt);
  - an HMAC-SHA256 over the whole ciphertext, keyed by PBKDF2-SHA256 (600 000 rounds) of the same passphrase with a
    second, independent random salt, is stored in the header line;
  - import checks the HMAC (in constant time) before anything is decrypted or unpacked, so a wrong passphrase or a
    changed byte is rejected up front. A header asking for more than 2,000,000 PBKDF2 rounds is refused before any
    key derivation, so a crafted file cannot make the import hang. The MANIFEST's sha256 list then checks every file after unpacking.
- **Passphrase:** at least 12 characters; use 5+ random words or a password-manager value. It is read from the
  terminal, never from argv or the environment, and never logged. Tests pass it on a file descriptor
  (`RG_PASSPHRASE_FD`), which also selects openssl.
- The Tailscale auth key is used once. If it leaks before use, revoke it in the admin console.

## Rehearsal on newpc (a second, throwaway copy)

This checks a real export/import without touching the live units, CLI, env or ports. It uses a throwaway tree
`~/rosgrader-move-test` and runs the services as transient units `rgmove-web`, `rgmove-relay` and `rgmove-checker`
on ports **7910 / 7890 / 7891**. `deploy/rehearsal/systemctl-rgmove` stands in for `systemctl`: it maps the CLI's
`rosgrader-*` calls onto those transient units, refuses the live root and the live ports, and never names a
`rosgrader-*` unit. It gives the units the rehearsal env **without `SMTP_*` keys**, so the restored outbox cannot
send real mail.

The export stops the live web for a few seconds, so do this outside teaching hours. Building the release copy needs
a few minutes and about 2 GB of disk.

```bash
# 1. Export from the live deployment, in a clean shell (no RG_* / ROSGRADER_ROOT variables set)
T=~/rosgrader-move-test
mkdir -p "$T" && chmod 700 "$T"
rosgrader export --out "$T/live.rgx"

# 2. In a NEW shell: point every rosgrader tool at the throwaway tree
T=~/rosgrader-move-test
LIVE=~/Projects/rosgrader/current
cp "$LIVE/deploy/rehearsal/systemctl-rgmove" "$T/"
export ROSGRADER_ROOT=$T/root RG_CONF_DIR=$T/config RG_BIN_DIR=$T/bin RG_UNIT_DIR=$T/units
export RG_SYSTEMCTL=$T/systemctl-rgmove
export RG_WEB_HEALTH=http://127.0.0.1:7910/healthz RG_RELAY_HEALTH=http://127.0.0.1:7890/healthz RG_CHECKER_HEALTH=http://127.0.0.1:7891/health

# 3. Bootstrap the throwaway tree, then give it its own ports
"$LIVE/deploy/install.sh" --no-update
sed -i -e 's|^CHECKER_PORT=.*|CHECKER_PORT=7891|' \
       -e 's|^CHECKER_URL=.*|CHECKER_URL=http://127.0.0.1:7891|' \
       -e 's|^ROSGRADER_RELAY_URL=.*|ROSGRADER_RELAY_URL=http://127.0.0.1:7890|' "$RG_CONF_DIR/env"
grep -E '^(DATA_DIR|CHECKER_DATA_ROOT)=' "$RG_CONF_DIR/env"      # both must point into ~/rosgrader-move-test

# 4. Import without the node state (the live node keeps running)
"$LIVE/deploy/bin/rosgrader-move" import "$T/live.rgx" --no-tailscale

# 5. Checks: both copies healthy
curl -fsS http://127.0.0.1:7910/healthz && curl -fsS http://127.0.0.1:7890/healthz && curl -fsS http://127.0.0.1:7891/health
"$LIVE/deploy/bin/rosgrader" status       # the rehearsal copy (via the wrapper)
env -u ROSGRADER_ROOT -u RG_SYSTEMCTL -u RG_WEB_HEALTH -u RG_RELAY_HEALTH -u RG_CHECKER_HEALTH rosgrader status   # live
```

`install.sh` reuses the existing deploy key and ssh alias (it only adds what is missing). With `RG_UNIT_DIR` and
`RG_BIN_DIR` set, it writes units and the CLI only into the throwaway tree, and the wrapper turns its `enable` calls
into no-ops.

**Clean up** (the throwaway tree holds a full copy of student data and secrets):

```bash
systemctl --user stop rgmove-web rgmove-relay rgmove-checker
systemctl --user reset-failed 'rgmove-*' 2>/dev/null || true
rm -rf ~/rosgrader-move-test
```

Then close the rehearsal shell, so no `RG_*` variable leaks into later commands.

## Troubleshooting

| Message | Meaning |
|---|---|
| "wrong passphrase, or the file was changed; nothing was restored" | The MAC did not match. Retype the passphrase. If it still fails, copy the file again (`sha256sum` on both ends). |
| "the files do not match the archive's MANIFEST" | The archive decrypted but its contents changed. Export again. |
| "this machine already has data" | Use a fresh machine, or `--force` and type `REPLACE` (the old data moves to `shared/replaced-*`). |
| "the old node was not confirmed stopped" | Stop `rosgrader-tailscaled` on the old machine, then import again and type `MOVED`. |
| "the daily cleanup is running (pid N)" | The web app's 04:00 cleanup is busy. Try again in a minute. |
| "tailscale … is too old" | Upgrade Tailscale to 1.60 or newer. |
| Import restored, but "deploying vX failed" | The data is in place. Check `rosgrader logs`, fix the cause (deploy key, Node, Chrome), then run `rosgrader --update vX`. |
