"""Real sandboxed colcon build — runs only on a host with ROS 2 Jazzy and a working bwrap."""

from __future__ import annotations

import shutil
from pathlib import Path

import pytest

from checker.analyse import analyse

from .conftest import fixture

pytestmark = pytest.mark.ros
ROS = Path("/opt/ros/jazzy/setup.bash")


@pytest.mark.skipif(not ROS.exists() or shutil.which("bwrap") is None, reason="needs /opt/ros/jazzy and bwrap")
def test_good_task2_builds_in_sandbox() -> None:
    report = analyse("task-2", fixture("task-2", "good"), build=True)
    if report.build.status == "skipped":
        pytest.skip(f"sandbox unavailable here: {report.build.reason}")
    assert report.build.status == "ok", report.build.log_tail
