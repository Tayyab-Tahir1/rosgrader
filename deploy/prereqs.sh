#!/usr/bin/env bash
# prereqs.sh — what a machine needs to run ROSGrader, checked (as the user) or installed (as root, by you).
# Used by `rosgrader --server-host`; see docs/runbooks/move-server.md "Prerequisites on the new machine".
#
#   prereqs.sh check                     one line per item: name<TAB>ok|missing<TAB>found<TAB>needed<TAB>install-item
#   sudo prereqs.sh install ITEM... [--node-major N]
#                                        install the named items (apt, NodeSource, Google, Tailscale, ROS repos)
# Items: base node python chrome sandbox tools tailscale ros linger. Idempotent: an item already there is skipped.
set -euo pipefail
export LC_ALL=C

HERE=$(cd "$(dirname "$0")" && pwd -P)
SYS_PATH=${RG_SYS_PATH:-/usr/local/bin:/usr/bin:/bin}
OS_RELEASE=${RG_OS_RELEASE:-/etc/os-release}
ROS_DIR=${RG_ROS_DIR:-/opt/ros/jazzy}
APPARMOR_DIR=${RG_APPARMOR_DIR:-/etc/apparmor.d}
LOGINCTL=${RG_LOGINCTL:-loginctl}

ver_ge() { [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | head -n 1)" = "$2" ]; }
have() { PATH=$SYS_PATH command -v "$1" >/dev/null 2>&1; }
line() { printf '%s\t%s\t%s\t%s\t%s\n' "$@"; }
os_field() { sed -n "s/^$1=//p" "$OS_RELEASE" 2>/dev/null | tr -d '"' | head -n 1; }

check() {
  local v id
  id=$(os_field ID)
  v=$(os_field VERSION_ID)
  if [ "$id" = ubuntu ] && { [ "$v" = 22.04 ] || [ "$v" = 24.04 ]; }; then line os ok "Ubuntu $v" "Ubuntu 22.04 or 24.04" -; else line os missing "${id:-?} ${v:-?}" "Ubuntu 22.04 or 24.04" -; fi
  v=$(PATH=$SYS_PATH node -p 'process.versions.node' 2>/dev/null || true)
  if [ -n "$v" ] && ver_ge "$v" 20.9.0 && have npm; then line node ok "$v" ">= 20.9 system-wide" node; else line node missing "${v:-none}" ">= 20.9 system-wide" node; fi
  v=$(PATH=$SYS_PATH python3 -c 'import sys; print("%d.%d.%d" % sys.version_info[:3])' 2>/dev/null || true)
  if [ -n "$v" ] && ver_ge "$v" 3.10.0 && PATH=$SYS_PATH python3 -c 'import ensurepip, venv' 2>/dev/null; then line python ok "$v" ">= 3.10 with venv" python
  else line python missing "${v:-none}" ">= 3.10 with venv" python; fi
  local miss=""
  for v in git curl openssl ssh-keygen; do have "$v" || miss="$miss $v"; done
  if [ -z "$miss" ]; then line base ok "git curl openssl ssh" "git curl openssl ssh" base; else line base missing "missing:$miss" "git curl openssl ssh" base; fi
  v=$(PATH=$SYS_PATH tailscale version 2>/dev/null | head -n 1 | tr -d ' ' || true)
  if [[ $v =~ ^[0-9]+\.[0-9]+(\.[0-9]+)?$ ]] && ver_ge "$v" 1.60.0; then line tailscale ok "$v" ">= 1.60" tailscale; else line tailscale missing "${v:-none}" ">= 1.60" tailscale; fi
  v=$(PATH=$SYS_PATH google-chrome --version 2>/dev/null | head -n 1 || true)
  if [ -n "$v" ]; then line chrome ok "$v" "Google Chrome (Uni-ID relay)" chrome; else line chrome missing none "Google Chrome (Uni-ID relay)" chrome; fi
  if have bwrap && cmp -s "$HERE/apparmor/rosgrader-bwrap" "$APPARMOR_DIR/rosgrader-bwrap"; then line sandbox ok "bwrap + AppArmor profile" "bwrap + AppArmor profile" sandbox
  elif have bwrap; then line sandbox missing "bwrap, no current AppArmor profile" "bwrap + AppArmor profile" sandbox
  else line sandbox missing none "bwrap + AppArmor profile" sandbox; fi
  if [ -f "$ROS_DIR/setup.bash" ]; then line ros ok "$ROS_DIR" "ROS 2 Jazzy (builds)" ros; else line ros missing none "ROS 2 Jazzy (builds)" ros; fi
  miss=""
  for v in ffmpeg bsdtar; do have "$v" || miss="$miss $v"; done
  if [ -z "$miss" ]; then line tools ok "ffmpeg bsdtar" "ffmpeg bsdtar (videos, archives)" tools; else line tools missing "missing:$miss" "ffmpeg bsdtar (videos, archives)" tools; fi
  v=$("$LOGINCTL" show-user "$(id -un)" -p Linger --value 2>/dev/null || true)
  if [ "$v" = yes ]; then line linger ok yes "linger on (runs without a login)" linger; else line linger missing "${v:-no}" "linger on (runs without a login)" linger; fi
}

apt_install() { DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "$@"; }

# Downloads that root runs or installs go to a private directory (never a fixed name in /tmp, where another local
# user could plant or swap the file); a script runs only once it is downloaded completely.
DL=""
dl() { # dl URL NAME — prints the local path
  [ -d "$DL" ] || { echo "prereqs.sh: no download dir" >&2; return 1; }
  curl -fsSL --proto '=https' "$1" -o "$DL/$2" && [ -s "$DL/$2" ] || { echo "prereqs.sh: downloading $1 failed" >&2; return 1; }
  printf '%s' "$DL/$2"
}

install_item() {
  local codename
  codename=$(os_field VERSION_CODENAME)
  case $1 in
    base) apt_install git curl openssl openssh-client ca-certificates ;;
    node)
      have node && ver_ge "$(PATH=$SYS_PATH node -p 'process.versions.node')" 20.9.0 && return 0
      local f
      f=$(dl "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" nodesource_setup.sh) && bash "$f"
      apt_install nodejs ;;
    python) apt_install python3 python3-venv ;;
    chrome)
      have google-chrome && return 0
      local f
      f=$(dl https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb google-chrome.deb) && apt_install "$f" ;;
    sandbox)
      apt_install bubblewrap apparmor-utils
      install -m 644 "$HERE/apparmor/rosgrader-bwrap" "$APPARMOR_DIR/rosgrader-bwrap"
      apparmor_parser -r "$APPARMOR_DIR/rosgrader-bwrap" ;;
    tools) apt_install ffmpeg libarchive-tools ;;
    tailscale) local f; f=$(dl https://tailscale.com/install.sh tailscale-install.sh) && sh "$f" ;;
    ros)
      [ -f "$ROS_DIR/setup.bash" ] && return 0
      [ "$codename" = noble ] || { echo "prereqs.sh: ROS 2 Jazzy needs Ubuntu 24.04 (noble); skipping (builds report 'skipped')" >&2; return 0; }
      apt_install software-properties-common && add-apt-repository -y universe
      local v f
      v=$(curl -fsSL --proto '=https' https://api.github.com/repos/ros-infrastructure/ros-apt-source/releases/latest | sed -n 's/.*"tag_name": *"\([^"]*\)".*/\1/p' | head -n 1)
      [[ $v =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "prereqs.sh: cannot find the ros-apt-source release" >&2; return 1; }
      f=$(dl "https://github.com/ros-infrastructure/ros-apt-source/releases/download/$v/ros2-apt-source_$v.${codename}_all.deb" ros2-apt-source.deb)
      apt_install "$f"
      apt-get update && apt_install ros-jazzy-ros-base python3-colcon-common-extensions ;;
    linger) "$LOGINCTL" enable-linger "${SUDO_USER:?run this with sudo from the account that runs ROSGrader}" ;;
    *) echo "prereqs.sh: unknown item '$1'" >&2; return 2 ;;
  esac
}

NODE_MAJOR=22
case ${1:-} in
  check) check ;;
  install)
    shift
    [ "$(id -u)" = 0 ] || { echo "prereqs.sh: install must run as root (sudo $0 install ...)" >&2; exit 1; }
    items=()
    while [ $# -gt 0 ]; do
      case $1 in
        --node-major) NODE_MAJOR=${2:?}; [[ $NODE_MAJOR =~ ^[0-9]{2}$ ]] || { echo "prereqs.sh: bad --node-major" >&2; exit 2; }; shift 2 ;;
        *) items+=("$1"); shift ;;
      esac
    done
    [ "${#items[@]}" -gt 0 ] || { echo "usage: sudo $0 install ITEM..." >&2; exit 2; }
    DL=$(mktemp -d)   # root's own 0700 dir, made in this shell (dl runs in $(...) subshells)
    trap 'rm -rf -- "$DL"' EXIT
    apt-get update
    for item in "${items[@]}"; do
      echo "== installing $item"
      install_item "$item"
    done ;;
  *) sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2 ;;
esac
