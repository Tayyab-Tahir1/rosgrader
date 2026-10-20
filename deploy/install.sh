#!/usr/bin/env bash
# Bootstrap ROSGrader on newpc. Idempotent: safe to re-run; it never overwrites a secret or a value you edited.
#
#   deploy/install.sh [--admin-email you@taltech.ee] [--no-update] [vX.Y.Z]
#
# Creates ~/Projects/rosgrader/{releases,shared} (or ROSGRADER_ROOT, which is recorded for later runs), ~/.config/rosgrader/env (0600, generated secrets), the user units
# and timer, ~/.local/bin/rosgrader and a read-only GitHub deploy key + ssh alias, then runs
# `rosgrader --update [vX.Y.Z]` unless --no-update is given. Secrets are generated here, on the server, and are
# never printed. Safe mode stays forced: ROSGRADER_SAFE_MODE is deliberately not set.
set -euo pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
CONF_DIR=${RG_CONF_DIR:-$HOME/.config/rosgrader}
# Install root: ROSGRADER_ROOT, else the one install.sh recorded in $CONF_DIR/root, else ~/Projects/rosgrader.
# rosgrader-feature: install-root-file (sync_cli keeps a CLI without this line off a machine with a custom root)
ROOT=${ROSGRADER_ROOT:-}
if [ -z "$ROOT" ] && [ -f "$CONF_DIR/root" ]; then
  IFS= read -r ROOT <"$CONF_DIR/root" || true
  # install.sh only records plain paths; anything else (a stray CR, a hand edit) is refused before it is used.
  [[ $ROOT =~ ^/[A-Za-z0-9._/@+-]+$ ]] || { echo "install.sh: $CONF_DIR/root does not hold a plain absolute path" >&2; exit 2; }
fi
ROOT=${ROOT:-$HOME/Projects/rosgrader}
ROOT=${ROOT%/}
case $ROOT in /*) ;; *) echo "install.sh: the install root must be an absolute path" >&2; exit 2 ;; esac
ENV_FILE=$CONF_DIR/env
UNIT_DIR=${RG_UNIT_DIR:-$HOME/.config/systemd/user}
BIN_DIR=${RG_BIN_DIR:-$HOME/.local/bin}
SYSTEMCTL=${RG_SYSTEMCTL:-systemctl}
KEY=$HOME/.ssh/rosgrader_deploy
SSH_ALIAS=github-rosgrader
BASE_URL=${ROSGRADER_BASE_URL:-https://newpc.tail7ead09.ts.net:8443}

ADMIN_EMAIL=""
RUN_UPDATE=1
VERSION=""
while [ $# -gt 0 ]; do
  case $1 in
    --admin-email) ADMIN_EMAIL=${2:?--admin-email needs a value}; shift 2 ;;
    --no-update) RUN_UPDATE=0; shift ;;
    -h | --help) sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) echo "install.sh: unknown option $1" >&2; exit 2 ;;
    *) VERSION=$1; shift ;;
  esac
done

if [ -n "$ADMIN_EMAIL" ] && ! [[ $ADMIN_EMAIL =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$ ]]; then
  echo "install.sh: --admin-email must be a plain email address" >&2
  exit 2
fi
# The units carry the root unquoted, so a root other than the default may hold only plain path characters.
if [ "$ROOT" != "$HOME/Projects/rosgrader" ] && ! [[ $ROOT =~ ^/[A-Za-z0-9._/@+-]+$ ]]; then
  echo "install.sh: ROSGRADER_ROOT may contain only letters, digits and . _ / @ + - (no spaces): $ROOT" >&2
  exit 2
fi

say() { printf '%s\n' "$*"; }
need() { command -v "$1" >/dev/null 2>&1 || { echo "install.sh: '$1' is required but not installed" >&2; exit 1; }; }

preflight() {
  local cmd
  for cmd in node npm git curl openssl python3 ssh-keygen; do need "$cmd"; done
  node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>20||(a===20&&b>=9)?0:1)' \
    || { echo "install.sh: Node >= 20.9 is required" >&2; exit 1; }
  python3 -c 'import ensurepip, venv' 2>/dev/null \
    || { echo "install.sh: python3 venv/ensurepip is missing (sudo apt install python3.12-venv)" >&2; exit 1; }
  # .rar / .7z submissions are opened with bsdtar (S18). Optional: without it they stay "Download original".
  # This only warns; it never installs anything (docs/runbooks/deploy-newpc.md has the apt line).
  command -v "${RG_BSDTAR:-bsdtar}" >/dev/null 2>&1 \
    || echo "install.sh: WARNING: bsdtar is not installed, so .rar/.7z submissions cannot be opened (sudo apt install libarchive-tools)" >&2
  # Videos no browser plays (AVI, WMV, HEVC…) get an MP4 copy with ffmpeg (S47). Optional: without it they download.
  command -v "${RG_FFMPEG:-ffmpeg}" >/dev/null 2>&1 \
    || echo "install.sh: WARNING: ffmpeg is not installed, so videos browsers can't play are not converted (sudo apt install ffmpeg)" >&2
  # The units run `/usr/bin/env node` with PATH=/usr/local/bin:/usr/bin:/bin.
  env -i PATH=/usr/local/bin:/usr/bin:/bin node -v >/dev/null 2>&1 \
    || { echo "install.sh: node is not on the services' PATH (/usr/local/bin:/usr/bin:/bin); install it system-wide" >&2; exit 1; }
}

ensure_dirs() {
  mkdir -p "$ROOT/releases" "$ROOT/shared/data" "$ROOT/shared/backups" "$BIN_DIR" "$UNIT_DIR"
  chmod 700 "$ROOT/shared" "$ROOT/shared/data"
  mkdir -p "$CONF_DIR"
  chmod 700 "$CONF_DIR"
  # Later runs of the CLIs (and the backup timer) find a non-default root here.
  if [ "$ROOT" != "$HOME/Projects/rosgrader" ]; then (umask 077 && printf '%s\n' "$ROOT" >"$CONF_DIR/root"); fi
}

# ensure_key KEY VALUE — append KEY=VALUE only if the file has no KEY= line yet. Never prints VALUE.
ensure_key() {
  grep -q "^$1=" "$ENV_FILE" 2>/dev/null || printf '%s=%s\n' "$1" "$2" >>"$ENV_FILE"
}

ensure_env() {
  local created=0
  if [ ! -f "$ENV_FILE" ]; then
    (umask 077 && : >"$ENV_FILE")
    printf '%s\n' \
      '# ROSGrader server environment. Mode 0600; never commit or paste this file.' \
      '# ROSGRADER_SAFE_MODE is deliberately NOT set: safe mode is forced until you go live (docs/runbooks/go-live.md).' \
      >"$ENV_FILE"
    created=1
  fi
  chmod 600 "$ENV_FILE"
  ensure_key DATA_DIR "$ROOT/shared/data"
  grep -q '^ROSGRADER_SECRET_KEY=' "$ENV_FILE" || ensure_key ROSGRADER_SECRET_KEY "$(openssl rand -base64 32)"
  grep -q '^RELAY_SHARED_SECRET=' "$ENV_FILE" || ensure_key RELAY_SHARED_SECRET "$(openssl rand -hex 32)"
  ensure_key ROSGRADER_BOOTSTRAP_ADMIN_EMAIL "$ADMIN_EMAIL"
  if [ -n "$ADMIN_EMAIL" ] && ! grep -q '^ROSGRADER_BOOTSTRAP_ADMIN_EMAIL=.' "$ENV_FILE"; then
    sed -i.bak "s|^ROSGRADER_BOOTSTRAP_ADMIN_EMAIL=.*|ROSGRADER_BOOTSTRAP_ADMIN_EMAIL=$ADMIN_EMAIL|" "$ENV_FILE" && rm -f "$ENV_FILE.bak"
  fi
  ensure_key ROSGRADER_BASE_URL "$BASE_URL"
  ensure_key ROSGRADER_TRUSTED_PROXY_HOPS 1
  ensure_key ROSGRADER_LOGIN_MODE relay
  ensure_key ROSGRADER_RELAY_URL http://127.0.0.1:7790
  ensure_key MOODLE_URL https://moodle.taltech.ee
  # Where the relay may type credentials and follow navigations (Microsoft hops through login.microsoft.com).
  ensure_key RELAY_IDP_ORIGINS https://login.microsoftonline.com,https://login.microsoft.com
  ensure_key CHECKER_URL http://127.0.0.1:7791
  ensure_key CHECKER_PORT 7791
  # RLIMIT_NPROC counts every task of this uid (a desktop session included); the sandbox scope's TasksMax is the cap.
  ensure_key CHECKER_SANDBOX_NPROC 4096
  ensure_key CHECKER_DATA_ROOT "$ROOT/shared/data"
  # Sign in with Microsoft: the values come from the app registration (docs/runbooks/microsoft-app-registration.md).
  # Listed commented out, once, so the feature stays off until all three are filled in.
  if ! grep -Eq '^#? *MS_TENANT_ID=' "$ENV_FILE"; then
    printf '%s
' \
      '# Sign in with Microsoft (docs/runbooks/microsoft-app-registration.md): remove the "# " and fill in all three.' \
      '# MS_TENANT_ID=' \
      '# MS_CLIENT_ID=' \
      '# MS_CLIENT_SECRET=' \
      >>"$ENV_FILE"
  fi
  if ! grep -Eq '^#? *ROSGRADER_MOODLE_USERNAME_LOCALPART=' "$ENV_FILE"; then
    printf '%s\n' \
      '# 1 only if this Moodle'"'"'s usernames drop the domain (first.last instead of the UPN); confirm in the live test.' \
      '# ROSGRADER_MOODLE_USERNAME_LOCALPART=1' \
      >>"$ENV_FILE"
  fi
  chmod 600 "$ENV_FILE"
  if [ "$created" = 1 ]; then say "created $ENV_FILE (0600) with generated secrets"; else say "kept existing $ENV_FILE (added only missing keys)"; fi
  if ! grep -q '^ROSGRADER_BOOTSTRAP_ADMIN_EMAIL=.' "$ENV_FILE"; then
    say "NOTE: set ROSGRADER_BOOTSTRAP_ADMIN_EMAIL in $ENV_FILE (your TalTech email) before the first sign-in."
  fi
}

# GitHub's published ed25519 host key (https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/githubs-ssh-key-fingerprints).
# Pinned instead of trust-on-first-use, because the first clone builds code that runs with our secrets in reach.
GITHUB_HOST_KEY='github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl'
GITHUB_FINGERPRINT='SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU'

pin_github_host_key() {
  local known=$HOME/.ssh/known_hosts
  printf '%s\n' "$GITHUB_HOST_KEY" | ssh-keygen -lf - | grep -qF "$GITHUB_FINGERPRINT" \
    || { echo "install.sh: the pinned GitHub host key does not match its published fingerprint" >&2; exit 1; }
  touch "$known"
  chmod 600 "$known"
  grep -qF "$GITHUB_HOST_KEY" "$known" || printf '%s\n' "$GITHUB_HOST_KEY" >>"$known"
}

ensure_deploy_key() {
  mkdir -p "$HOME/.ssh"
  chmod 700 "$HOME/.ssh"
  pin_github_host_key
  if [ ! -f "$KEY" ]; then ssh-keygen -q -t ed25519 -N "" -C "rosgrader-deploy@$(hostname)" -f "$KEY"; fi
  chmod 600 "$KEY"
  touch "$HOME/.ssh/config"
  chmod 600 "$HOME/.ssh/config"
  if ! grep -q "^Host $SSH_ALIAS\$" "$HOME/.ssh/config"; then
    printf '\nHost %s\n  HostName github.com\n  User git\n  IdentityFile %s\n  IdentitiesOnly yes\n  StrictHostKeyChecking yes\n' \
      "$SSH_ALIAS" "$KEY" >>"$HOME/.ssh/config"
  fi
  say "deploy key (public half; add it read-only to the repo):"
  cat "$KEY.pub"
}

# A unit file as installed here. The units name the default root (%h/Projects/rosgrader); any other root is written
# in as an absolute path, which a unit line holds only with plain path characters (see install.sh).
render_unit() {
  if [ "$ROOT" = "$HOME/Projects/rosgrader" ] || ! grep -qF '%h/Projects/rosgrader' "$1"; then cat "$1"; return; fi
  [[ $ROOT =~ ^/[A-Za-z0-9._/@+-]+$ ]] || { echo "install.sh: the root $ROOT cannot be written into a unit file" >&2; return 1; }
  sed "s#%h/Projects/rosgrader#$ROOT#g" "$1"
}

install_files() {
  local f
  for f in "$HERE"/systemd/*; do
    render_unit "$f" >"$UNIT_DIR/$(basename "$f").new"
    chmod 644 "$UNIT_DIR/$(basename "$f").new"
    mv -f -- "$UNIT_DIR/$(basename "$f").new" "$UNIT_DIR/$(basename "$f")"
  done
  install -m 755 "$HERE/bin/rosgrader" "$BIN_DIR/rosgrader.new" && mv -f -- "$BIN_DIR/rosgrader.new" "$BIN_DIR/rosgrader"
  "$SYSTEMCTL" --user daemon-reload
  "$SYSTEMCTL" --user enable rosgrader.target
  "$SYSTEMCTL" --user enable --now rosgrader-backup.timer
}

preflight
ensure_dirs
ensure_env

# Already deployed: only the env keys above were (re)checked. The release itself owns the units and the CLI (the
# updater installs them), so running an older bootstrap checkout must never overwrite those.
if [ -L "$ROOT/current" ]; then
  say "already installed, $(basename "$(readlink "$ROOT/current")") running; update with: rosgrader --update"
  exit 0
fi

ensure_deploy_key
install_files
case ":$PATH:" in *":$BIN_DIR:"*) ;; *) say "NOTE: add $BIN_DIR to your PATH to use the 'rosgrader' command." ;; esac

if [ "$RUN_UPDATE" = 1 ]; then
  "$BIN_DIR/rosgrader" --update ${VERSION:+"$VERSION"}
else
  say "skipped the first update (--no-update). Next: rosgrader --update ${VERSION:-<vX.Y.Z>}"
fi
