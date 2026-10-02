"""`colcon build` of an untrusted package inside bubblewrap (no network, tmpfs workspace, rlimits, timeout).

Where bwrap or ROS 2 Jazzy is missing, or unprivileged user namespaces are blocked, the result is
`status="skipped"` with a reason — never an exception.
"""

from __future__ import annotations

import logging
import os
import resource
import shlex
import shutil
import signal
import subprocess
import threading
import time
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path
from typing import IO, Callable

from .models import BuildResult

log = logging.getLogger(__name__)

GIB = 1024 ** 3
DEFAULT_NPROC = 64
NPROC_ENV = "CHECKER_SANDBOX_NPROC"
MAX_NPROC = 65536
OUTPUT_CAP = 1024 * 1024  # bytes of build output kept (the tail); the rest is discarded while streaming
RO_BINDS = ("/etc/alternatives", "/etc/ld.so.cache", "/etc/ld.so.conf", "/etc/ld.so.conf.d",
            "/etc/passwd", "/etc/group", "/etc/nsswitch.conf", "/etc/localtime", "/etc/ssl", "/etc/ros")
USR_LINKS = ("/bin", "/sbin", "/lib", "/lib32", "/lib64", "/libx32")


def nproc_from_env() -> int:
    """RLIMIT_NPROC for the build. It counts every task of the uid, so a host that runs other things as the same user
    (newpc: a desktop session, ~600 tasks) needs a higher value than the default; the scope's TasksMax is the real cap."""
    raw = os.environ.get(NPROC_ENV)
    if raw is None:
        return DEFAULT_NPROC
    try:
        value = int(raw.strip())
    except ValueError:
        value = 0
    if value <= 0:
        log.warning("%s must be a positive integer, got %r; using %d", NPROC_ENV, raw, DEFAULT_NPROC)
        return DEFAULT_NPROC
    if value > MAX_NPROC:
        log.warning("%s=%d is above the maximum; using %d", NPROC_ENV, value, MAX_NPROC)
        return MAX_NPROC
    return value


@dataclass(frozen=True)
class SandboxConfig:
    ros_dir: Path = Path("/opt/ros/jazzy")
    bwrap: str | None = shutil.which("bwrap")
    timeout_s: float = 120.0
    cpu_s: int = 300
    address_space: int = 4 * GIB
    nproc: int = field(default_factory=nproc_from_env)
    file_size: int = 512 * 1024 * 1024
    tmpfs_bytes: int = 1024 * 1024 * 1024
    log_lines: int = 200
    systemd_run: str | None = shutil.which("systemd-run")
    memory_max: str = "2G"
    tasks_max: int = 128
    cpu_quota: str = "200%"

    @property
    def ros_setup(self) -> Path:
        return self.ros_dir / "setup.bash"


@dataclass
class RunResult:
    returncode: int
    output: str
    timed_out: bool = False


Runner = Callable[[list[str], float, Callable[[], None] | None], RunResult]


def availability(cfg: SandboxConfig) -> tuple[bool, str]:
    if not cfg.bwrap:
        return False, "bwrap is not installed on this host"
    if not cfg.ros_setup.exists():
        return False, f"ROS 2 not found ({cfg.ros_setup} missing)"
    return True, ""


def _root_binds() -> list[str]:
    args: list[str] = ["--ro-bind", "/usr", "/usr"]
    for path in USR_LINKS:
        if os.path.islink(path):
            args += ["--symlink", os.readlink(path), path]
        elif os.path.isdir(path):
            args += ["--ro-bind", path, path]
    for path in RO_BINDS:
        args += ["--ro-bind-try", path, path]
    return args


def scope_prefix(cfg: SandboxConfig) -> list[str]:
    """Transient cgroup scope bounding memory / tasks / CPU of the whole sandbox (tmpfs pages included)."""
    return [str(cfg.systemd_run), "--user", "--scope", "--quiet", "-p", f"MemoryMax={cfg.memory_max}",
            "-p", f"TasksMax={cfg.tasks_max}", "-p", f"CPUQuota={cfg.cpu_quota}", "--"]


def build_command(cfg: SandboxConfig, package_dir: Path, package_name: str, cgroup: bool = False) -> list[str]:
    """bwrap argv (optionally inside a cgroup scope): read-only system + ROS, tmpfs workspace, no network."""
    script = (
        "set -o pipefail; mkdir -p /ws/src && cp -r /submission /ws/src/{pkg} && cd /ws && "
        "source {setup} && colcon build --event-handlers console_direct+ 2>&1"
    ).format(pkg=shlex.quote(package_name), setup=shlex.quote(str(cfg.ros_setup)))
    return (scope_prefix(cfg) if cgroup else []) + [
        str(cfg.bwrap), "--unshare-all", "--unshare-user", "--disable-userns", "--die-with-parent", "--new-session", "--clearenv", "--cap-drop", "ALL",
        *_root_binds(),
        "--ro-bind", str(cfg.ros_dir), str(cfg.ros_dir),
        "--ro-bind", str(package_dir), "/submission",
        "--proc", "/proc", "--dev", "/dev",
        "--size", str(cfg.tmpfs_bytes), "--tmpfs", "/tmp", "--size", str(cfg.tmpfs_bytes), "--tmpfs", "/ws",
        "--setenv", "HOME", "/ws", "--setenv", "PATH", "/usr/local/bin:/usr/bin:/bin",
        "--setenv", "LANG", "C.UTF-8", "--setenv", "PYTHONDONTWRITEBYTECODE", "1",
        "--chdir", "/ws",
        "/bin/bash", "-c", script,
    ]


def rlimits(cfg: SandboxConfig) -> Callable[[], None]:
    """preexec_fn applying CPU / address-space / process / file-size limits (inherited by the sandbox)."""
    def apply() -> None:
        resource.setrlimit(resource.RLIMIT_CPU, (cfg.cpu_s, cfg.cpu_s))
        resource.setrlimit(resource.RLIMIT_AS, (cfg.address_space, cfg.address_space))
        # A soft limit above the hard one makes setrlimit fail in the child, which would abort the whole build.
        hard = resource.getrlimit(resource.RLIMIT_NPROC)[1]
        nproc = cfg.nproc if hard == resource.RLIM_INFINITY else min(cfg.nproc, hard)
        resource.setrlimit(resource.RLIMIT_NPROC, (nproc, nproc))
        resource.setrlimit(resource.RLIMIT_FSIZE, (cfg.file_size, cfg.file_size))
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))

    return apply


def _drain(stream: IO[bytes], keep: deque[bytes]) -> None:
    """Read until EOF keeping only the last OUTPUT_CAP bytes (student code can print without limit)."""
    kept = 0
    for chunk in iter(lambda: stream.read(65536), b""):
        keep.append(chunk)
        kept += len(chunk)
        while kept > OUTPUT_CAP and len(keep) > 1:
            kept -= len(keep.popleft())


def subprocess_runner(argv: list[str], timeout: float, preexec: Callable[[], None] | None) -> RunResult:
    proc = subprocess.Popen(argv, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                            start_new_session=True, preexec_fn=preexec)  # noqa: PLW1509 - rlimits only
    keep: deque[bytes] = deque()
    reader = threading.Thread(target=_drain, args=(proc.stdout, keep), daemon=True)
    reader.start()
    timed_out = False
    try:
        proc.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        timed_out = True
        os.killpg(proc.pid, signal.SIGKILL)
        proc.wait()
    reader.join(timeout=5)
    out = b"".join(keep).decode("utf-8", errors="replace")
    return RunResult(-9 if timed_out else proc.returncode, out, timed_out=timed_out)


def sandbox_setup_failed(result: RunResult) -> bool:
    """bwrap itself failed before colcon started (student code cannot fake this: colcon prints first)."""
    lines = result.output.strip().splitlines()
    return bool(lines) and lines[0].startswith("bwrap:") and "Starting >>>" not in result.output


def tail(text: str, lines: int) -> str:
    return "\n".join(text.splitlines()[-lines:])


def interpret(result: RunResult, duration: float, cfg: SandboxConfig) -> BuildResult:
    log = tail(result.output, cfg.log_lines)
    common = {"duration_s": round(duration, 2), "log_tail": log}
    if result.timed_out:
        return BuildResult(status="timeout", reason=f"exceeded {cfg.timeout_s:.0f} s", **common)
    if result.returncode == 0:
        return BuildResult(status="ok", **common)
    if sandbox_setup_failed(result):
        first = result.output.strip().splitlines()[0]
        return BuildResult(status="skipped", reason=f"sandbox unavailable (user namespaces restricted?): {first[:200]}",
                           **common)
    return BuildResult(status="failed", reason=f"colcon exited with {result.returncode}", **common)


def scope_failed(result: RunResult) -> bool:
    """systemd-run could not create the scope (no user bus / no delegation) before anything ran."""
    lines = result.output.strip().splitlines()
    return result.returncode != 0 and bool(lines) and lines[0].startswith("Failed to") \
        and "Starting >>>" not in result.output


def run_build(package_dir: Path | None, package_name: str | None, cfg: SandboxConfig | None = None,
              runner: Runner | None = None) -> BuildResult:
    cfg = cfg or SandboxConfig()
    ok, reason = availability(cfg)
    if not ok:
        return BuildResult(status="skipped", reason=reason)
    if os.geteuid() == 0:
        return BuildResult(status="skipped", reason="refusing to run the build sandbox as root")
    if package_dir is None or not package_name:
        return BuildResult(status="skipped", reason="no ROS package (package.xml) in the submission")
    run = runner or subprocess_runner
    cgroup = bool(cfg.systemd_run)
    note = "" if cgroup else "systemd-run not available; rlimits only"
    start = time.monotonic()
    try:
        result = run(build_command(cfg, package_dir, package_name, cgroup), cfg.timeout_s, rlimits(cfg))
        if cgroup and scope_failed(result):
            cgroup, note = False, f"cgroup scope unavailable ({result.output.strip().splitlines()[0][:120]})"
            result = run(build_command(cfg, package_dir, package_name, False), cfg.timeout_s, rlimits(cfg))
    except OSError as exc:
        return BuildResult(status="skipped", reason=f"could not start sandbox: {exc}")
    except subprocess.SubprocessError as exc:  # e.g. an rlimit could not be applied in the child (preexec_fn)
        return BuildResult(status="error", reason=f"sandbox setup failed: {exc}")
    out = interpret(result, time.monotonic() - start, cfg)
    out.details = {"cgroup": cgroup, **({"cgroup_note": note} if note else {})}
    return out
