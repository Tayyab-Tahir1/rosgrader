from __future__ import annotations

import zipfile
from pathlib import Path

import pytest

from checker.submission import Submission
from checker.unpack import unpack

REPO = Path(__file__).resolve().parents[3]
FIXTURES = REPO / "fixtures" / "submissions"
PEERS = REPO / "fixtures" / "peers" / "task-2"
GOLDEN = Path(__file__).resolve().parent / "golden"


def fixture(task: str, variant: str) -> Path:
    return FIXTURES / task / f"{variant}.zip"


@pytest.fixture
def load_sub(tmp_path: Path):
    """Unpack a fixture (task, variant) and return a Submission."""
    counter = iter(range(1000))

    def _load(task: str, variant: str) -> Submission:
        return Submission(unpack(fixture(task, variant), tmp_path / f"u{next(counter)}"))

    return _load


@pytest.fixture
def make_pkg(tmp_path: Path):
    """Build a directory package from {relative path: text} and return a Submission for it."""
    counter = iter(range(1000))

    def _make(files: dict[str, str]) -> Submission:
        root = tmp_path / f"pkg{next(counter)}"
        for rel, text in files.items():
            path = root / rel
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text)
        return Submission(unpack(root, tmp_path / "work"))

    return _make


def write_zip(path: Path, files: dict[str, bytes]) -> Path:
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as zf:
        for name, data in files.items():
            zf.writestr(name, data)
    return path
