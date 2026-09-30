from __future__ import annotations

import json

import jsonschema
import pytest

from checker.analyse import analyse
from checker.schema import SCHEMA_PATH, render

from .conftest import FIXTURES, PEERS

SCHEMA = json.loads(SCHEMA_PATH.read_text())


def _strict(node: object) -> object:
    """The published schema is open (consumers ignore unknown fields); tests validate strictly."""
    if isinstance(node, dict):
        out = {k: _strict(v) for k, v in node.items()}
        if "properties" in out:
            out["additionalProperties"] = False
        return out
    if isinstance(node, list):
        return [_strict(v) for v in node]
    return node


STRICT = _strict(SCHEMA)


def test_committed_schema_is_current() -> None:
    assert SCHEMA_PATH.read_text() == render(), "run `python -m checker.schema` and commit the result"


@pytest.mark.parametrize("path", sorted(FIXTURES.glob("*/*.zip")) + sorted(FIXTURES.glob("*/*.tar")),
                         ids=lambda p: f"{p.parent.name}/{p.name}")
def test_every_fixture_report_validates(path) -> None:
    task = path.parent.name if path.parent.name.startswith("task-") else "task-2"
    report = analyse(task, path, sorted(PEERS.glob("*.zip")))
    jsonschema.validate(json.loads(report.model_dump_json()), STRICT)


def test_rejected_submission_still_returns_a_full_report() -> None:
    report = analyse("task-2", FIXTURES / "hostile" / "zip-slip.zip")
    assert report.checks[0].id == "submission.unpack" and report.checks[0].status == "error"
    assert report.status == "error" and "path traversal" in report.reason
    assert "path traversal" in report.checks[0].summary
    assert len(report.rubric) == 30 and all(r.basis == "needs_human" and r.answer is None for r in report.rubric)
    assert report.build.status == "skipped"


def test_report_fields() -> None:
    report = analyse("task-2", FIXTURES / "task-2" / "good.zip", sorted(PEERS.glob("*.zip")))
    assert report.checker_version == "0.1.0" and report.task_id == "task-2"
    sub = report.submission
    assert (sub.package_name, sub.detected_student_code, sub.archive_name) == ("ias0220_912345", "912345", "good.zip")
    assert sub.files_count == len(sub.tree) == 9
    row = next(r for r in report.rubric if r.row == 'Publishes to the topic "/velocity"')
    assert row.row_key == 'Criterion 2. The script  "random_walker.py" [Publishes to the topic "/velocity"]'
    assert row.answer == "Yes" and row.check_ids == ["task2.walker.topic_velocity"]
    choice = next(r for r in report.rubric if r.row is None)
    assert choice.row_key == choice.item_title == "Criterion 5. terminals_screenshot_task3_part1.png"
    assert report.similarity[0].peer_id == "peer-01"
    md = report.summary_markdown
    assert md.startswith("## Task 2 — auto-analysis\n") and "28/30 rubric rows answered automatically" in md
    assert "Optional/bonus not met" in md and "Problems found" not in md


def test_9_schema_version_and_open_published_schema() -> None:
    assert "additionalProperties" not in json.dumps(SCHEMA)
    assert SCHEMA["properties"]["schema_version"]["default"] == "1"
    report = analyse("task-2", FIXTURES / "task-2" / "good.zip")
    assert (report.schema_version, report.status, report.reason) == ("1", "ok", "")
    extra = json.loads(report.model_dump_json()) | {"future_field": 1}
    jsonschema.validate(extra, SCHEMA)  # consumers must ignore unknown fields
    with pytest.raises(jsonschema.ValidationError):
        jsonschema.validate(extra, STRICT)
