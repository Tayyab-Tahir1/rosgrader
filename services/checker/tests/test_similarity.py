from __future__ import annotations

from pathlib import Path

from checker.similarity import compare, fingerprint_tree, python_tokens, winnow
from checker.unpack import unpack

from .conftest import PEERS, fixture


def fp(path: Path, workdir: Path, ident: str):
    up = unpack(path, workdir)
    return fingerprint_tree(ident, up.root, up.files)


def peers(tmp_path: Path):
    items = sorted(PEERS.glob("*.zip"))
    fps = [fp(p, tmp_path / p.stem, p.stem) for p in items]
    return [f for f in fps if not f.ident.startswith("_")], [f for f in fps if f.ident.startswith("_")]


def test_near_copy_ranks_first(tmp_path: Path) -> None:
    subject = fp(fixture("task-2", "good"), tmp_path / "s", "submission")
    peer_fps, templates = peers(tmp_path)
    matches = compare(subject, peer_fps, templates)
    assert matches and matches[0].peer_id == "peer-01"
    assert matches[0].score >= 0.7
    assert set(matches[0].shared_files) == {"random_walker.py", "position_calculator.py"}
    assert all(m.peer_id != "peer-01" for m in matches[1:])
    assert len(matches) <= 5 and all(m.score >= 0.5 for m in matches)


def test_deterministic(tmp_path: Path) -> None:
    subject = fp(fixture("task-2", "good"), tmp_path / "s", "submission")
    peer_fps, templates = peers(tmp_path)
    assert compare(subject, peer_fps, templates) == compare(subject, peer_fps, templates)


def test_identifier_renaming_and_comments_do_not_matter() -> None:
    a = "def f(x):\n    # add one\n    y = x + 1\n    return y\n"
    b = "def g(value):\n    result = value + 1  # another comment\n\n    return result\n"
    assert python_tokens(a) == python_tokens(b)
    assert winnow(python_tokens(a)) == winnow(python_tokens(b))


def test_template_code_is_excluded(tmp_path: Path) -> None:
    task1 = fp(fixture("task-1", "good"), tmp_path / "t1", "submission")
    template = fp(PEERS / "_template.zip", tmp_path / "tpl", "_template")
    same = fp(fixture("task-1", "good"), tmp_path / "t1b", "peer-x")
    assert compare(task1, [same], [])[0].score == 1.0
    assert compare(task1, [same], [template]) == []  # only boilerplate in common


def test_unrelated_peers_below_threshold(tmp_path: Path) -> None:
    subject = fp(fixture("task-3.1", "good"), tmp_path / "s", "submission")
    peer_fps, templates = peers(tmp_path)
    assert compare(subject, peer_fps, templates) == []


def test_pathological_python_does_not_crash() -> None:
    tokens = python_tokens("x = " + "-" * 200000 + "1\n")
    assert tokens  # falls back to text tokens instead of raising
