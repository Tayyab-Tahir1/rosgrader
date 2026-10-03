"""S13: the checker's own temp folders never outlive an analysis — not after an error, not after a timeout kill."""

from __future__ import annotations

import os
import time
from pathlib import Path

import pytest

from checker.analyse import STALE_WORK_S, sweep_stale_work, work_root


@pytest.fixture
def root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    r = tmp_path / "work"
    monkeypatch.setenv("CHECKER_WORK_ROOT", str(r))
    return r


def _age(p: Path, seconds: float) -> None:
    t = time.time() - seconds
    os.utime(p, (t, t))


def test_work_root_is_private_and_never_the_shared_data_tmp(root: Path, tmp_path: Path,
                                                             monkeypatch: pytest.MonkeyPatch) -> None:
    assert work_root() == root and root.is_dir() and (root.stat().st_mode & 0o777) == 0o700
    data = tmp_path / "data"
    monkeypatch.setenv("CHECKER_DATA_ROOT", str(data))
    monkeypatch.setenv("CHECKER_WORK_ROOT", str(data / "tmp"))
    with pytest.raises(ValueError, match="inside CHECKER_DATA_ROOT"):
        work_root()


def test_work_root_refuses_a_planted_symlink(root: Path, tmp_path: Path) -> None:
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    root.symlink_to(elsewhere)
    with pytest.raises(ValueError, match="not a directory owned by this user"):
        work_root()


def test_sweep_removes_only_stale_checker_dirs(root: Path, tmp_path: Path) -> None:
    work_root()
    stale, fresh, other = root / "checker-old", root / "checker-new", root / "keep-old"
    for d in (stale, fresh, other):
        (d / "sub").mkdir(parents=True)
        (d / "sub" / "f").write_text("x")
    (stale / "sub").chmod(0o000)  # unreadable leftovers are still removed
    victim = tmp_path / "victim"
    victim.mkdir()
    (victim / "keep").write_text("keep")
    link = root / "checker-link"
    link.symlink_to(victim)
    for p in (stale, other):
        _age(p, STALE_WORK_S + 60)
    os.utime(link, (time.time() - STALE_WORK_S - 60,) * 2, follow_symlinks=False)
    assert sweep_stale_work() == 1
    assert not stale.exists() and fresh.exists() and other.exists()
    assert (victim / "keep").exists() and link.is_symlink()


def test_a_successful_or_failing_analysis_leaves_no_temp_dir(root: Path, tmp_path: Path) -> None:
    from checker.app import analyse_isolated

    report = analyse_isolated("task-2", tmp_path / "does-not-exist.zip", [], False, timeout=60)
    assert report.status == "error"
    assert list(root.iterdir()) == []


def test_a_timed_out_child_is_killed_and_its_temp_dir_removed(root: Path, tmp_path: Path) -> None:
    from checker.app import analyse_isolated

    report = analyse_isolated("task-2", tmp_path / "does-not-exist.zip", [], False, timeout=0.01)
    assert report.status == "error"
    assert list(root.iterdir()) == []


def test_startup_sweeps_stale_dirs(root: Path) -> None:
    from fastapi.testclient import TestClient

    from checker.app import app

    work_root()
    stale = root / "checker-crashed"
    stale.mkdir()
    _age(stale, STALE_WORK_S + 60)
    with TestClient(app) as client:
        assert client.get("/health").status_code == 200
    assert not stale.exists()


def test_an_old_symlink_to_an_old_dir_is_never_followed(root: Path, tmp_path: Path) -> None:
    work_root()
    victim = tmp_path / "checker-victim"
    (victim / "inner").mkdir(parents=True)
    (victim / "inner" / "keep").write_text("keep")
    _age(victim, STALE_WORK_S + 600)
    link = root / "checker-old-link"
    link.symlink_to(victim)
    os.utime(link, (time.time() - STALE_WORK_S - 600,) * 2, follow_symlinks=False)
    assert sweep_stale_work() == 0
    assert (victim / "inner" / "keep").exists() and link.is_symlink()


def test_a_bad_work_root_does_not_stop_the_service(root: Path, tmp_path: Path) -> None:
    from fastapi.testclient import TestClient

    from checker.app import app

    elsewhere = tmp_path / "foreign"
    elsewhere.mkdir()
    root.symlink_to(elsewhere)
    with TestClient(app) as client:
        assert client.get("/health").status_code == 200
