from __future__ import annotations

from pathlib import Path

import pytest

from checker.sandbox import RunResult, SandboxConfig, availability, build_command, interpret, run_build


def fake_cfg(tmp_path: Path, **kw) -> SandboxConfig:
    ros = tmp_path / "ros"
    ros.mkdir(exist_ok=True)
    (ros / "setup.bash").write_text("# fake\n")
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
