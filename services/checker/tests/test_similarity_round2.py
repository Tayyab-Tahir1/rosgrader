"""Fix round 2: starter code between copied blocks (both sides), and the cost of many files per student."""
from __future__ import annotations

import random
import tempfile
import time
from pathlib import Path

from checker.analyse import _fingerprint_peers
from checker.similarity import compare, fingerprint_tree
from checker.unpack import Limits, unpack

from .conftest import FIXTURES, PEERS
from .test_similarity_regions import tree

BLOCK_ONE = ("def drive(speed, turn):\n    cmd = Twist()\n    cmd.linear.x = speed * 0.5\n"
             "    cmd.angular.z = turn * 1.25\n    return cmd\n")
BLOCK_TWO = ("def sweep(scan, limit):\n    near = [r for r in scan if r < limit]\n"
             "    ratio = len(near) / len(scan)\n    return ratio > 0.3\n")
HELPER = "def h():\n    u()\n    w()\n"  # starter code: three short lines


def test_starter_code_between_short_copied_blocks_is_not_highlighted(tmp_path: Path) -> None:
    """The reviewer's repro: block 1 (lines 2-6), starter helper (7-9), block 2 (10-13) used to be one (2, 13)."""
    text = BLOCK_ONE + HELPER + BLOCK_TWO
    subject = tree(tmp_path, "subject", {"node.py": "import os\n" + text})
    peer = tree(tmp_path, "peer", {"node.py": "import sys\n" + text})
    template = tree(tmp_path, "_template", {"node.py": HELPER})
    (match,) = compare(subject, [peer], [template])
    assert [r.lines for r in match.regions] == [(2, 6), (10, 13)]
    assert [r.peer_lines for r in match.regions] == [(2, 6), (10, 13)]


def test_starter_code_is_clipped_on_the_peer_side_too(tmp_path: Path) -> None:
    """The subject deleted two starter lines the peer kept: the peer's range must not start inside them."""
    starter = "super().__init__('position_calculator')\nself.declare_parameter('rate', 10)\n"
    copied = BLOCK_ONE + BLOCK_TWO
    subject = tree(tmp_path, "subject", {"node.py": "import os\n" + copied})
    peer = tree(tmp_path, "peer", {"node.py": "import sys\n" + starter + copied})
    template = tree(tmp_path, "_template", {"node.py": starter})
    (match,) = compare(subject, [peer], [template])
    (region,) = match.regions
    assert region.lines == (2, 10)
    assert region.peer_lines == (4, 12)  # the two starter lines are lines 2-3 of the peer


def test_fixture_peer_range_starts_after_the_starter_lines() -> None:
    """good.zip vs peer-01 `position_calculator.py`: the template holds `super().__init__(...)` (peer line 11)."""
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        paths = [PEERS / "peer-01.zip", PEERS / "peer-02.zip", PEERS / "_template.zip"]
        peers, templates = _fingerprint_peers(paths, work / "p", Limits())
        up = unpack(FIXTURES / "task-2" / "good.zip", work / "s", Limits())
        match = compare(fingerprint_tree("submission", up.root, up.files), peers, templates)[0]
    spans = [(r.lines, r.peer_lines) for r in match.regions if r.file.endswith("position_calculator.py")]
    assert spans == [((13, 29), (12, 29))]


def _many_files(root: Path, count: int, seed: int) -> dict[str, str]:
    """`count` files, each made of the same 45 blocks repeated 8 times in its own order."""
    rng = random.Random(seed)
    out = {}
    for j in range(count):
        blocks = [f"def f{i}(a):\n    return a * {i} + w{i}(a, {i * 7}) - z{i}[{i}]\n" for i in range(45) for _ in range(8)]
        rng.shuffle(blocks)
        out[f"m{j}.py"] = "".join(blocks)
    return out


def test_many_files_per_student_stay_cheap(tmp_path: Path) -> None:
    """40 files per student, every pair of files sharing repeated blocks, took 171 s against the 180 s timeout."""
    subject = tree(tmp_path, "subject", _many_files(tmp_path, 40, 1))
    peer = tree(tmp_path, "peer", _many_files(tmp_path, 40, 2))
    started = time.monotonic()
    (match,) = compare(subject, [peer], [], threshold=0.0)
    elapsed = time.monotonic() - started
    assert elapsed < 5.0, elapsed
    assert 1 <= len(match.regions) <= 50
