from __future__ import annotations

import os
import shutil
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from checker.app import app

from .conftest import FIXTURES, PEERS


@pytest.fixture
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    root = tmp_path / "data"
    (root / "task-2").mkdir(parents=True)
    shutil.copy(FIXTURES / "task-2" / "wrong-topic.zip", root / "task-2" / "s1.zip")
    shutil.copytree(PEERS, root / "peers")
    (tmp_path / "outside.zip").write_bytes((FIXTURES / "task-2" / "good.zip").read_bytes())
    os.symlink(tmp_path / "outside.zip", root / "escape.zip")
    monkeypatch.setenv("CHECKER_DATA_ROOT", str(root))
    return TestClient(app)


def test_health(client: TestClient) -> None:
    body = client.get("/health").json()
    assert body["version"] == "0.2.0" and set(body) >= {"bwrap", "ros", "build_available"}


def test_tasks(client: TestClient) -> None:
    body = {t["task_id"]: t for t in client.get("/tasks").json()}
    assert set(body) == {"task-1", "task-2", "task-3.1", "task-3.2"}
    assert body["task-2"]["rubric_rows"] == body["task-2"]["rows_with_checks"] == 30


def test_analyse_inside_root(client: TestClient) -> None:
    resp = client.post("/analyse", json={"task_id": "task-2", "submission_path": "task-2/s1.zip",
                                         "peer_paths": ["peers/peer-01.zip", "peers/_template.zip"]})
    assert resp.status_code == 200
    report = resp.json()
    velocity = next(r for r in report["rubric"] if r["row"] == 'Publishes to the topic "/velocity"')
    assert velocity["answer"] == "No" and report["build"]["status"] == "skipped"


@pytest.mark.parametrize("path", ["../outside.zip", "/etc/passwd", "escape.zip", "task-2/../../outside.zip"])
def test_paths_outside_root_are_rejected(client: TestClient, path: str) -> None:
    resp = client.post("/analyse", json={"task_id": "task-2", "submission_path": path})
    assert resp.status_code == 400 and "outside data root" in resp.json()["detail"]


def test_peer_outside_root_rejected(client: TestClient) -> None:
    resp = client.post("/analyse", json={"task_id": "task-2", "submission_path": "task-2/s1.zip",
                                         "peer_paths": ["../outside.zip"]})
    assert resp.status_code == 400


def test_missing_path_and_unknown_task(client: TestClient) -> None:
    assert client.post("/analyse", json={"task_id": "task-2", "submission_path": "nope.zip"}).status_code == 404
    resp = client.post("/analyse", json={"task_id": "task-99", "submission_path": "task-2/s1.zip"})
    assert resp.status_code == 404 and "unknown task" in resp.json()["detail"]


def test_unconfigured_root(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("CHECKER_DATA_ROOT", raising=False)
    resp = TestClient(app).post("/analyse", json={"task_id": "task-2", "submission_path": "x.zip"})
    assert resp.status_code == 500


@pytest.mark.parametrize("path", ["", ".", "./", "task-2/.."])
def test_7_data_root_itself_is_rejected(client: TestClient, path: str) -> None:
    resp = client.post("/analyse", json={"task_id": "task-2", "submission_path": path})
    assert resp.status_code == 400 and "outside data root" in resp.json()["detail"]


def test_7_nul_byte_is_a_400(client: TestClient) -> None:
    resp = client.post("/analyse", json={"task_id": "task-2", "submission_path": "task-2/s1.zip\u0000x"})
    assert resp.status_code == 400 and "invalid path" in resp.json()["detail"]


def test_q3_timeout_returns_a_valid_error_report(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("CHECKER_ANALYSE_TIMEOUT_S", "0.01")
    resp = client.post("/analyse", json={"task_id": "task-2", "submission_path": "task-2/s1.zip"})
    assert resp.status_code == 200
    body = resp.json()
    assert (body["status"], body["reason"]) == ("error", "timeout")
    assert body["checks"][0]["id"] == "analysis.timeout" and body["schema_version"] == "1"
    assert all(r["answer"] is None and r["basis"] == "needs_human" for r in body["rubric"])


def test_q3_child_crash_becomes_error_report(tmp_path: Path) -> None:
    from checker.app import analyse_isolated

    report = analyse_isolated("task-2", tmp_path / "does-not-exist.zip", [], False, timeout=60)
    assert report.status == "error" and report.checks[0].id in ("submission.unpack", "analysis.crash")
