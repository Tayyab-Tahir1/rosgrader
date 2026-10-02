from __future__ import annotations

from pathlib import Path

import pytest

from checker import sandbox
from checker.sandbox import RunResult, SandboxConfig, availability, build_command, interpret, run_build


@pytest.fixture(autouse=True)
def not_root(monkeypatch: pytest.MonkeyPatch) -> None:
    """The sandbox refuses to run as root; this cloud container runs tests as root."""
    monkeypatch.setattr(sandbox.os, "geteuid", lambda: 1000)


def fake_cfg(tmp_path: Path, **kw) -> SandboxConfig:
    ros = tmp_path / "ros"
    ros.mkdir(exist_ok=True)
    (ros / "setup.bash").write_text("# fake\n")
    kw.setdefault("systemd_run", None)
    return SandboxConfig(ros_dir=ros, bwrap="/usr/bin/bwrap", **kw)


def test_command_is_isolated(tmp_path: Path) -> None:
    cfg = fake_cfg(tmp_path)
    argv = build_command(cfg, tmp_path / "pkg", "ias0220_912345")
    joined = " ".join(argv)
    assert argv[0] == "/usr/bin/bwrap"
    for flag in ("--unshare-all", "--die-with-parent", "--new-session", "--clearenv"):
        assert flag in argv
    assert f"--ro-bind {tmp_path / 'pkg'} /submission" in joined
    assert f"--ro-bind {cfg.ros_dir} {cfg.ros_dir}" in joined
    assert "--tmpfs /ws" in joined and "--ro-bind /usr /usr" in joined
    assert "--share-net" not in argv and "--bind" not in argv  # nothing writable from the host
    assert "colcon build" in argv[-1] and f"source {cfg.ros_setup}" in argv[-1]


def test_package_name_is_shell_quoted(tmp_path: Path) -> None:
    argv = build_command(fake_cfg(tmp_path), tmp_path, "x; rm -rf /")
    assert "'x; rm -rf /'" in argv[-1]


def test_skips_without_bwrap_or_ros(tmp_path: Path) -> None:
    assert availability(SandboxConfig(bwrap=None))[0] is False
    assert run_build(tmp_path, "p", SandboxConfig(bwrap=None)).status == "skipped"
    missing_ros = run_build(tmp_path, "p", SandboxConfig(bwrap="/usr/bin/bwrap", ros_dir=tmp_path / "none"))
    assert missing_ros.status == "skipped" and "ROS 2 not found" in missing_ros.reason


def test_skips_without_package(tmp_path: Path) -> None:
    assert run_build(None, None, fake_cfg(tmp_path), runner=lambda *a: RunResult(0, "")).status == "skipped"


@pytest.mark.parametrize("result, status", [
    (RunResult(0, "Summary: 1 package finished"), "ok"),
    (RunResult(1, "--- stderr: pkg\nSyntaxError\nSummary: 0 packages finished, 1 failed"), "failed"),
    (RunResult(-9, "Starting >>> pkg", timed_out=True), "timeout"),
    (RunResult(1, "bwrap: setting up uid map: Permission denied"), "skipped"),
    (RunResult(1, "bwrap: No permissions to creating new namespace, likely because the kernel does not allow"),
     "skipped"),
])
def test_result_interpretation(tmp_path: Path, result: RunResult, status: str) -> None:
    cfg = fake_cfg(tmp_path)
    seen: dict[str, object] = {}

    def runner(argv, timeout, preexec):
        seen.update(argv=argv, timeout=timeout, preexec=preexec)
        return result

    out = run_build(tmp_path, "ias0220_912345", cfg, runner)
    assert out.status == status
    assert seen["timeout"] == cfg.timeout_s and callable(seen["preexec"])


def test_log_tail_is_truncated(tmp_path: Path) -> None:
    cfg = fake_cfg(tmp_path, log_lines=5)
    out = interpret(RunResult(1, "\n".join(f"line {i}" for i in range(50))), 1.0, cfg)
    assert out.log_tail.splitlines() == [f"line {i}" for i in range(45, 50)]


def test_runner_oserror_is_skipped(tmp_path: Path) -> None:
    def runner(*_a):
        raise OSError("exec format error")

    assert run_build(tmp_path, "p", fake_cfg(tmp_path), runner).status == "skipped"


def test_cgroup_scope_wraps_bwrap_with_caps_dropped(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("CHECKER_SANDBOX_NPROC", raising=False)
    cfg = fake_cfg(tmp_path, systemd_run="/usr/bin/systemd-run")
    argv = build_command(cfg, tmp_path / "pkg", "ias0220_912345", cgroup=True)
    assert argv[:10] == ["/usr/bin/systemd-run", "--user", "--scope", "--quiet", "-p", "MemoryMax=2G",
                         "-p", "TasksMax=128", "-p", "CPUQuota=200%"]
    bwrap_at = argv.index("/usr/bin/bwrap")
    assert argv[bwrap_at - 1] == "--"
    assert argv[argv.index("--cap-drop") + 1] == "ALL"
    assert cfg.nproc == 64 and SandboxConfig().nproc == 64


def test_scope_used_and_reported(tmp_path: Path) -> None:
    calls: list[list[str]] = []

    def runner(argv, timeout, preexec):
        calls.append(argv)
        return RunResult(0, "Starting >>> p\nSummary: 1 package finished")

    out = run_build(tmp_path, "p", fake_cfg(tmp_path, systemd_run="/usr/bin/systemd-run"), runner)
    assert out.status == "ok" and out.details == {"cgroup": True} and calls[0][0] == "/usr/bin/systemd-run"


def test_scope_failure_falls_back_to_rlimits(tmp_path: Path) -> None:
    outputs = iter([RunResult(1, "Failed to connect to bus: No medium found"), RunResult(0, "Summary: ok")])
    calls: list[list[str]] = []

    def runner(argv, timeout, preexec):
        calls.append(argv)
        return next(outputs)

    out = run_build(tmp_path, "p", fake_cfg(tmp_path, systemd_run="/usr/bin/systemd-run"), runner)
    assert out.status == "ok" and out.details["cgroup"] is False and "bus" in out.details["cgroup_note"]
    assert calls[1][0] == "/usr/bin/bwrap"


def test_no_systemd_run_notes_rlimits_only(tmp_path: Path) -> None:
    out = run_build(tmp_path, "p", fake_cfg(tmp_path), lambda *a: RunResult(0, "Summary: ok"))
    assert out.details == {"cgroup": False, "cgroup_note": "systemd-run not available; rlimits only"}


def test_refuses_to_run_as_root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sandbox.os, "geteuid", lambda: 0)
    called: list[bool] = []
    out = run_build(tmp_path, "p", fake_cfg(tmp_path), lambda *a: called.append(True) or RunResult(0, ""))
    assert out.status == "skipped" and "root" in out.reason and not called


def test_sandbox_forbids_nested_user_namespaces(tmp_path: Path) -> None:
    argv = build_command(fake_cfg(tmp_path), tmp_path / "pkg", "ias0220_912345")
    assert "--unshare-user" in argv and "--disable-userns" in argv
    assert argv.index("--unshare-user") < argv.index("--disable-userns")  # bwrap requires the former first


def test_nproc_defaults_to_64_and_reads_the_environment(monkeypatch) -> None:
    monkeypatch.delenv("CHECKER_SANDBOX_NPROC", raising=False)
    assert SandboxConfig().nproc == 64
    monkeypatch.setenv("CHECKER_SANDBOX_NPROC", "4096")
    assert SandboxConfig().nproc == 4096


@pytest.mark.parametrize("raw", ["abc", "0", "-5", "", "12.5", " "])
def test_invalid_nproc_falls_back_to_64_with_a_warning(monkeypatch, caplog, raw: str) -> None:
    monkeypatch.setenv("CHECKER_SANDBOX_NPROC", raw)
    with caplog.at_level("WARNING"):
        assert SandboxConfig().nproc == 64
    assert "CHECKER_SANDBOX_NPROC" in caplog.text


def test_an_explicit_nproc_wins_over_the_environment(monkeypatch) -> None:
    monkeypatch.setenv("CHECKER_SANDBOX_NPROC", "4096")
    assert SandboxConfig(nproc=10).nproc == 10


def test_nproc_is_clamped_to_a_sane_upper_bound(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("CHECKER_SANDBOX_NPROC", "1000000")
    assert SandboxConfig().nproc == 65536


def test_rlimit_nproc_never_exceeds_the_hard_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    applied: dict[int, tuple[int, int]] = {}
    real_get = sandbox.resource.getrlimit
    monkeypatch.setattr(sandbox.resource, "getrlimit",
                        lambda r: (10, 500) if r == sandbox.resource.RLIMIT_NPROC else real_get(r))
    monkeypatch.setattr(sandbox.resource, "setrlimit", lambda r, v: applied.__setitem__(r, v))
    sandbox.rlimits(SandboxConfig(nproc=4096))()
    assert applied[sandbox.resource.RLIMIT_NPROC] == (500, 500)


def test_rlimit_nproc_is_used_as_is_when_the_hard_limit_is_unlimited(monkeypatch: pytest.MonkeyPatch) -> None:
    applied: dict[int, tuple[int, int]] = {}
    real_get = sandbox.resource.getrlimit
    inf = sandbox.resource.RLIM_INFINITY
    monkeypatch.setattr(sandbox.resource, "getrlimit",
                        lambda r: (inf, inf) if r == sandbox.resource.RLIMIT_NPROC else real_get(r))
    monkeypatch.setattr(sandbox.resource, "setrlimit", lambda r, v: applied.__setitem__(r, v))
    sandbox.rlimits(SandboxConfig(nproc=4096))()
    assert applied[sandbox.resource.RLIMIT_NPROC] == (4096, 4096)


def test_a_sandbox_setup_failure_is_a_build_error_not_a_crash(tmp_path: Path) -> None:
    def runner(argv, timeout, preexec):
        raise sandbox.subprocess.SubprocessError("Exception occurred in preexec_fn.")

    result = run_build(tmp_path, "p", fake_cfg(tmp_path), runner)
    assert result.status == "error"
    assert "preexec_fn" in result.reason
