"""Matched line ranges (`SimilarityMatch.regions`): where in each file the copied code sits."""
from __future__ import annotations

from pathlib import Path

from checker.models import Report, SimilarityMatch
from checker.schema import generate
from checker.similarity import compare, fingerprint_tree

from .conftest import PEERS, fixture
from .test_similarity import fp

SHARED = '''\
def plan_route(waypoints, speed):
    total = 0.0
    legs = []
    for index in range(len(waypoints) - 1):
        start = waypoints[index]
        goal = waypoints[index + 1]
        dx = goal[0] - start[0]
        dy = goal[1] - start[1]
        length = (dx * dx + dy * dy) ** 0.5
        legs.append((index, length, length / speed))
        total += length
    if total > 100.0:
        raise ValueError("route too long")
    legs.sort(key=lambda leg: leg[1], reverse=True)
    return total, legs
'''


def tree(tmp_path: Path, name: str, files: dict[str, str]):
    root = tmp_path / name
    for rel, text in files.items():
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        (root / rel).write_text(text)
    return fingerprint_tree(name, root, sorted(files))


def unique(tag: str, n: int = 2) -> str:
    """Filler that never fingerprint-matches another tag's filler: every 5-gram holds a tag-specific number."""
    seed = sum(ord(c) * 131 ** i for i, c in enumerate(tag))
    return "".join(f"{tag}_row_{i} = [{', '.join(str(seed * 31 + i * 97 + j * 13) for j in range(5))}]\n"
                   for i in range(n))


def test_copied_function_reports_exact_line_range(tmp_path: Path) -> None:
    subject = tree(tmp_path, "subject", {"nav.py": unique("a", 3) + SHARED + unique("b", 1)})
    peer = tree(tmp_path, "peer", {"drive.py": unique("c", 1) + SHARED})
    (match,) = compare(subject, [peer], [])
    (region,) = match.regions
    assert region.file == "nav.py" and region.peer_file == "drive.py"
    # SHARED sits on lines 4-18 of nav.py and 2-16 of drive.py; fingerprints may trim a few edge tokens
    assert 4 <= region.lines[0] <= 6 and 16 <= region.lines[1] <= 18
    assert 2 <= region.peer_lines[0] <= 4 and 14 <= region.peer_lines[1] <= 16
    assert region.tokens >= 60


def test_renamed_variables_still_found(tmp_path: Path) -> None:
    renamed = (SHARED.replace("waypoints", "pts").replace("total", "dist").replace("legs", "parts")
               .replace("start", "p0").replace("goal", "p1").replace("length", "span"))
    subject = tree(tmp_path, "subject", {"nav.py": unique("a") + SHARED})
    peer = tree(tmp_path, "peer", {"nav.py": unique("c") + renamed})
    (match,) = compare(subject, [peer], [])
    assert match.regions and match.regions[0].tokens >= 60


def test_template_code_yields_no_regions(tmp_path: Path) -> None:
    subject = tree(tmp_path, "subject", {"nav.py": SHARED + unique("a")})
    peer = tree(tmp_path, "peer", {"nav.py": SHARED + unique("c")})
    template = tree(tmp_path, "_template", {"nav.py": SHARED})
    (without,) = compare(subject, [peer], [])
    assert without.regions
    # the shared block is starter code: it is neither a match nor a highlighted region
    assert compare(subject, [peer], [template]) == []


def test_three_students_each_list_the_other_two(tmp_path: Path) -> None:
    students = {s: tree(tmp_path, s, {"nav.py": unique(s) + SHARED}) for s in ("s1", "s2", "s3")}
    others = [tree(tmp_path, f"o{i}", {"nav.py": unique(f"o{i}", 30)}) for i in range(4)]
    for name, subject in students.items():
        peers = [p for n, p in students.items() if n != name] + others
        matches = compare(subject, peers, [])
        assert sorted(m.peer_id for m in matches) == sorted(n for n in students if n != name)
        assert all(m.regions for m in matches)


def test_regions_are_sorted_capped_and_per_peer(tmp_path: Path) -> None:
    blocks = [SHARED.replace("plan_route", f"plan_route_{i}").replace("100.0", f"{100 + i}.0") for i in range(3)]
    subject = tree(tmp_path, "subject", {"b.py": "".join(blocks), "a.py": SHARED})
    peer = tree(tmp_path, "peer", {"b.py": "".join(blocks), "a.py": SHARED})
    (match,) = compare(subject, [peer], [])
    keys = [(r.file, r.lines[0]) for r in match.regions]
    assert keys == sorted(keys)
    assert {r.file for r in match.regions} == {"a.py", "b.py"}
    assert all(r.lines[0] <= r.lines[1] and r.peer_lines[0] <= r.peer_lines[1] for r in match.regions)
    assert len(match.regions) <= 50


def test_xml_regions_use_source_lines(tmp_path: Path) -> None:
    body = "".join(f'  <link name="part_{i}"><mass value="{i + 3}.5"/><origin xyz="0 {i} 0"/></link>\n'
                   for i in range(12))
    subject = tree(tmp_path, "subject", {"robot.urdf": "<robot>\n<!-- mine -->\n" + body + "</robot>\n"})
    peer = tree(tmp_path, "peer", {"robot.urdf": "<robot>\n" + body + "</robot>\n"})
    (match,) = compare(subject, [peer], [])
    region = match.regions[0]
    assert region.lines[0] >= 3 and region.lines[1] <= 15  # comment line shifts subject by one
    assert region.peer_lines[0] >= 2 and region.peer_lines[1] <= 14


def test_regions_are_deterministic(tmp_path: Path) -> None:
    subject = fp(fixture("task-2", "good"), tmp_path / "s", "submission")
    peer = fp(PEERS / "peer-01.zip", tmp_path / "p", "peer-01")
    first = compare(subject, [peer], [])
    assert first and first[0].regions
    assert first == compare(subject, [peer], [])


def test_old_reports_without_regions_still_validate() -> None:
    assert SimilarityMatch.model_validate({"peer_id": "p", "score": 0.7, "shared_files": ["a.py"]}).regions == []
    region = generate()["$defs"]["SimilarityRegion"]
    assert set(region["required"]) >= {"file", "lines", "peer_file", "peer_lines", "tokens"}
    assert "regions" not in generate()["$defs"]["SimilarityMatch"].get("required", [])
    assert Report.model_fields["similarity"] is not None


def test_a_statement_repeated_elsewhere_does_not_fragment_the_region(tmp_path: Path) -> None:
    """The same line occurs several times in both files: pairing the n-th occurrences must not split one copy."""
    line = "    legs.append((index, length, length / speed))\n"
    body = "def plan(waypoints, speed):\n    legs = []\n" + line * 6 + SHARED.split("\n", 1)[1]
    early = "def other(waypoints, speed):\n    legs = []\n" + line * 2 + "    return legs\n"
    subject = tree(tmp_path, "subject", {"nav.py": unique("a", 2) + body})
    peer = tree(tmp_path, "peer", {"nav.py": unique("c", 1) + early + body})
    (match,) = compare(subject, [peer], [])
    (region,) = match.regions  # the early look-alike lies inside the big range and adds nothing
    assert region.lines[0] <= 5 and region.lines[1] >= 24
