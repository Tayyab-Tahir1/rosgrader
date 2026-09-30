from __future__ import annotations

import json

import pytest

from checker.cli import main

from .conftest import FIXTURES


def test_cli_prints_summary(capsys: pytest.CaptureFixture[str]) -> None:
    assert main(["analyse", "--task", "task-2", str(FIXTURES / "task-2" / "wrong-topic.zip")]) == 0
    out = capsys.readouterr().out
    assert out.startswith("## Task 2 — auto-analysis") and "No publisher on /velocity" in out


def test_cli_json(capsys: pytest.CaptureFixture[str]) -> None:
    main(["analyse", "--task", "task-3.1", str(FIXTURES / "task-3.1" / "good.zip"), "--json"])
    assert json.loads(capsys.readouterr().out)["task_id"] == "task-3.1"


def test_cli_unknown_task() -> None:
    with pytest.raises(SystemExit):
        main(["analyse", "--task", "nope", str(FIXTURES / "task-2" / "good.zip")])
