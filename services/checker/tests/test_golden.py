"""Expected rubric answers per fixture variant.

Golden files hold the full answer map; `FLIPS` states — independently of the code — which rows a broken
variant must change relative to `good` (and to what). Both must hold.
"""

from __future__ import annotations

import json
import os

import pytest

from checker.analyse import analyse

from .conftest import FIXTURES, GOLDEN

VARIANTS = [(t.name, z.stem) for t in sorted(FIXTURES.iterdir()) if t.name.startswith("task-")
            for z in sorted(t.glob("*.zip"))]
YAN = "Almost, with slight error"
VIS_ERR = "Yes but with error (syntax, missing for 1 or 2 links)"

# (task, variant) -> {row text or item title prefix: (answer, basis)}
FLIPS: dict[tuple[str, str], dict[str, tuple[str | None, str]]] = {
    ("task-1", "no-screenshot"): {"Criterion 1. Screenshot": (None, "needs_human")},
    ("task-2", "wrong-topic"): {
        'Publishes to the topic "/velocity"': ("No", "auto"),
        'Messages on "/velocity" are published at a frequency of 2 Hz': ("No", "auto"),
        'Messages on the "/velocity" topic are of type "geometry_msgs/Vector3"': ("No", "auto"),
        'Messages of the topic "/velocity" are displayed on the terminal': ("Yes", "needs_human"),
        "The Odometer node subscribes to both topics published by wlker node.": ("No", "auto"),
    },
    ("task-2", "wrong-rate"): {
        'Messages on "/velocity" are published at a frequency of 2 Hz': ("No", "auto"),
        'Messages on "/name_and_time" get published at 2Hz': ("No", "auto"),
    },
    ("task-2", "missing-position-calculator"): {
        'One of the nodes is called "position_calculator.py"': ("No", "auto"),
        'Creates a node called "position_calculator"': ("No", "auto"),
        'Subscribes to the topic "/name_and_time"': ("No", "auto"),
        'Splits the messages from "/name_and_time" and  displays on the terminal "Student 189900 contacted me, '
        'and told me that current time is: 1658934904.86" with updated values': ("No", "auto"),
        'Subscribes to the topic "/velocity"': ("No", "auto"),
        "Computes the displacement between 2 messages (velocity * time)": ("No", "needs_human"),
        "Computes the new position of the walker (adds the displacement to the previously known position)":
            ("No", "needs_human"),
        'Stores the position in a "geometry_msgs/Pose" message': ("No", "auto"),
        "Displays the position on the terminal": ("No", "auto"),
        "The Odometer node subscribes to both topics published by wlker node.": ("No", "auto"),
    },
    ("task-2", "extra-build-dir"): {"There are only desired files": (YAN, "auto")},  # build dirs: almost (Q2)
    ("task-2", "param-topic"): {
        'Publishes to the topic "/velocity"': (None, "needs_human"),
        'Messages on "/velocity" are published at a frequency of 2 Hz': ("Yes", "needs_human"),
        'Messages on the "/velocity" topic are of type "geometry_msgs/Vector3"': (None, "needs_human"),
        'Messages of the topic "/velocity" are displayed on the terminal': ("Yes", "needs_human"),
        "The Odometer node subscribes to both topics published by wlker node.": (None, "needs_human"),
    },
    ("task-2", "sleep-loop"): {},
    ("task-2", "star-import"): {},
    ("task-2", "bad-package-name"): {
        "Nodes are in the ias02220_xxxxxx/ias0220_xxxxxx or ias02220_xxxxxx/src folder": (YAN, "auto")},
    ("task-2", "bonus"): {
        'Publishes to the topic "/walker_path"': ("Yes", "auto"),
        'The message type on /walker_path is "visualization_msgs/Marker"': ("Yes", "auto"),
        "There is a screenshot in /data named bonus_screenshot_task3_part1.png and showing the 4 correct windows "
        "(see picture above)": ("Yes", "needs_human"),
    },
    ("task-3.1", "wrong-spacing"): {"Wheel spacing is 0.35m": ("No", "auto")},
    ("task-3.1", "wrong-joint-names"): {"base_to_left_wheel": ("No", "auto"), "base_to_right_wheel": ("No", "auto")},
    ("task-3.1", "frame-include"): {},
    ("task-3.1", "wheel-axis-on-joint"): {
        "Left and right wheels are continuous around z (around the blue axis of the wheel, see the relevant lines "
        "below).": ("No", "auto"),
        "The z axis of the left and right wheels is coaxial with the y axis of the base_body": ("No", "auto")},
    ("task-3.1", "missing-visuals"): {"All links have a visual property": (VIS_ERR, "auto")},
    ("task-3.1", "missing-screenshot"): {
        "There is a screenshot called robot_mujoco_view_task3.png (or robot_mujoco_task3.png, also allow jpeg or "
        "other standard formats)": ("Incorrect", "auto")},
    ("task-3.2", "missing-inertia"): {
        "All links have a mass": (VIS_ERR, "auto"), "All links have inertia": (VIS_ERR, "auto"),
        "Mass": ("2-3 mistakes", "needs_human"), "Inertial matrix": ("2-3 mistakes", "needs_human")},
    ("task-3.2", "wrong-mass"): {"Mass": ("1 mistake", "needs_human"), "Inertial matrix": ("1 mistake", "needs_human")},
}


def answers(task: str, variant: str) -> dict[str, dict[str, object]]:
    report = analyse(task, FIXTURES / task / f"{variant}.zip")
    return {a.row_key: {"answer": a.answer, "basis": a.basis, "confidence": a.confidence} for a in report.rubric}


def _label(row_key: str, rubric_rows: dict[str, str | None]) -> str:
    row = rubric_rows[row_key]
    return row if row is not None else row_key


@pytest.mark.parametrize("task, variant", VARIANTS)
def test_matches_golden(task: str, variant: str) -> None:
    path = GOLDEN / f"{task}-{variant}.json"
    got = answers(task, variant)
    if os.environ.get("CHECKER_UPDATE_GOLDEN") == "1":
        path.write_text(json.dumps(got, indent=2, ensure_ascii=False) + "\n")
    assert got == json.loads(path.read_text())


@pytest.mark.parametrize("task, variant", [v for v in VARIANTS if v[1] != "good"])
def test_broken_variant_flips_exactly_the_expected_rows(task: str, variant: str) -> None:
    good = analyse(task, FIXTURES / task / "good.zip")
    broken = analyse(task, FIXTURES / task / f"{variant}.zip")
    rows = {a.row_key: a.row for a in good.rubric}
    before = {a.row_key: (a.answer, a.basis) for a in good.rubric}
    changed = {_label(a.row_key, rows): (a.answer, a.basis) for a in broken.rubric
               if (a.answer, a.basis) != before[a.row_key]}
    assert changed == FLIPS[(task, variant)]


def test_every_variant_has_expectations() -> None:
    assert {v for v in VARIANTS if v[1] != "good"} == set(FLIPS)
