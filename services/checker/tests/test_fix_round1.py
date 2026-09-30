"""Fix round 1 (docs/briefs/S3-fixes.md): one regression per item, using the exact inputs described there.

Guiding rule: when something cannot be resolved statically the result is `warn` (rubric: needs_human),
never a confident "No"; only a resolved contradiction is `fail`.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from checker.analyse import analyse
from checker.checks import REGISTRY, load_all
from checker.mjcf import parse_mjcf
from checker.pyast import analyse_source

from .conftest import FIXTURES, write_zip

load_all()
PKG = "ias0220_912345"
W = {"file": "random_walker.py", "node": "walker"}
HEAD = ("import random\nimport time\nimport rclpy\nfrom rclpy.node import Node\n"
        "from geometry_msgs.msg import Vector3\nfrom std_msgs.msg import String\n")


def run(sub, check_kind: str, **params):
    return REGISTRY[check_kind](sub, params)


def walker(make_pkg, body: str):
    return make_pkg({f"{PKG}/package.xml": f"<package><name>{PKG}</name></package>",
                     f"{PKG}/{PKG}/random_walker.py": body})


def row(report, text: str):
    return next(r for r in report.rubric if (r.row or r.item_title).strip() == text.strip())


# ---------------------------------------------------------------- 1. archive name launders package name

def test_1_archive_name_does_not_launder_package_name(tmp_path: Path) -> None:
    archive = write_zip(tmp_path / "ias0220_123456.zip", {
        "my_package/package.xml": b"<package format='3'><name>my_package</name></package>",
        "my_package/xml/robot.xml": b"<mujoco><worldbody><body name='base_body'/></worldbody></mujoco>"})
    report = analyse("task-3.1", archive)
    name_row = row(report, "The package name is ias0220_<uni_number>")
    assert name_row.answer == "Incorrect" and name_row.basis == "auto"
    assert report.submission.detected_student_code == "123456"  # identification only
    check = next(c for c in report.checks if c.id == "task31.package.name")
    assert check.status == "fail" and check.details["archive_code"] == "123456"


def test_1_archive_code_mismatch_is_at_most_warn(tmp_path: Path) -> None:
    archive = write_zip(tmp_path / "ias0220_123456.zip",
                        {f"{PKG}/package.xml": f"<package><name>{PKG}</name></package>".encode()})
    report = analyse("task-3.1", archive)
    assert next(c for c in report.checks if c.id == "task31.package.name").status == "warn"


def test_1_nodes_location_ignores_archive_code(tmp_path: Path) -> None:
    archive = write_zip(tmp_path / "ias0220_123456.zip", {
        "my_package/package.xml": b"<package><name>my_package</name></package>",
        "my_package/my_package/random_walker.py": b"", "my_package/my_package/position_calculator.py": b""})
    report = analyse("task-2", archive)
    assert next(c for c in report.checks if c.id == "task2.files.nodes_location").status == "warn"


# ---------------------------------------------------------------- 2. unreadable rclpy code -> warn

def test_2a_topic_from_parameter_is_warn_and_does_not_sink_criterion_4() -> None:
    report = analyse("task-2", FIXTURES / "task-2" / "param-topic.zip")
    assert next(c for c in report.checks if c.id == "task2.walker.topic_velocity").status == "warn"
    crit4 = row(report, "The Odometer node subscribes to both topics published by wlker node.")
    assert crit4.answer != "No" and crit4.basis == "needs_human"


@pytest.mark.parametrize("topic_expr", ["f'/{self.prefix}'", "TOPICS[0]", "self.topic_name"])
def test_2a_unresolved_topic_expressions(make_pkg, topic_expr: str) -> None:
    body = HEAD + ("class A(Node):\n    def __init__(self):\n        super().__init__('walker')\n"
                   f"        self.pub = self.create_publisher(Vector3, {topic_expr}, 10)\n"
                   "        self.create_timer(0.5, self.cb)\n    def cb(self):\n        self.pub.publish(Vector3())\n")
    sub = walker(make_pkg, body)
    for check_kind, extra in [("ros.endpoint", {"kind": "publisher", "topic": "/velocity"}),
                              ("ros.publish_rate", {"topic": "/velocity", "hz": 2}),
                              ("ros.logs_for_topic", {"topic": "/velocity"})]:
        assert run(sub, check_kind, **W, **extra).status == "warn", check_kind


def test_2a_constant_fstring_topic_resolves(make_pkg) -> None:
    body = HEAD + "n = rclpy.create_node('walker')\np = n.create_publisher(Vector3, f'/velocity', 10)\n"
    assert run(walker(make_pkg, body), "ros.endpoint", kind="publisher", topic="/velocity", **W).status == "pass"


def test_2b_star_import_resolves_known_messages() -> None:
    report = analyse("task-2", FIXTURES / "task-2" / "star-import.zip")
    by_id = {c.id: c.status for c in report.checks}
    assert by_id["task2.walker.type_velocity"] == "pass" and by_id["task2.walker.type_name_and_time"] == "pass"
    assert by_id["task2.calc.pose_msg"] == "pass"


def test_2b_unknown_star_import_is_warn(make_pkg) -> None:
    body = ("from my_msgs.msg import *\nimport rclpy\nn = rclpy.create_node('walker')\n"
            "p = n.create_publisher(Vector3, '/velocity', 10)\n")
    sub = walker(make_pkg, body)
    assert run(sub, "ros.endpoint", kind="publisher", topic="/velocity", msg_type="geometry_msgs/Vector3",
               **W).status == "warn"
    assert run(sub, "ros.uses_msg", msg_type="geometry_msgs/Pose", **W).status == "warn"


def test_2c_node_name_from_default_argument(make_pkg) -> None:
    body = HEAD + "class A(Node):\n    def __init__(self, name='walker'):\n        super().__init__(name)\n"
    assert run(walker(make_pkg, body), "ros.node_name", **W).status == "pass"
    unresolved = HEAD + "class A(Node):\n    def __init__(self, name):\n        super().__init__(name)\n"
    assert run(walker(make_pkg, unresolved), "ros.node_name", **W).status == "warn"


def test_2d_sleep_loop_without_timer() -> None:
    report = analyse("task-2", FIXTURES / "task-2" / "sleep-loop.zip")
    rate = next(c for c in report.checks if c.id == "task2.walker.rate_velocity")
    assert rate.status == "pass" and rate.details["hz"] == 2


@pytest.mark.parametrize("loop, status", [
    ("rate = n.create_rate(2)\nwhile rclpy.ok():\n    p.publish(Vector3())\n    rate.sleep()\n", "pass"),
    ("while rclpy.ok():\n    p.publish(Vector3())\n    time.sleep(1.0)\n", "fail"),
    ("while rclpy.ok():\n    p.publish(Vector3())\n    time.sleep(n.period)\n", "warn"),
    ("while rclpy.ok():\n    p.publish(Vector3())\n", "warn"),
])
def test_2d_rate_loops(make_pkg, loop: str, status: str) -> None:
    body = HEAD + "n = rclpy.create_node('walker')\np = n.create_publisher(Vector3, '/velocity', 10)\n" + loop
    assert run(walker(make_pkg, body), "ros.publish_rate", topic="/velocity", hz=2, **W).status == status


def test_2e_logger_alias(make_pkg) -> None:
    body = HEAD + ("class A(Node):\n    def __init__(self):\n        super().__init__('walker')\n"
                   "        self.log = self.get_logger()\n"
                   "        self.pub = self.create_publisher(Vector3, '/velocity', 10)\n"
                   "        self.create_timer(0.5, self.cb)\n"
                   "    def cb(self):\n        self.pub.publish(Vector3())\n        self.log.info('sent')\n")
    assert run(walker(make_pkg, body), "ros.logs_for_topic", topic="/velocity", **W).status == "pass"


@pytest.mark.parametrize("expr, status", [
    ("random.choice(self.values)", "pass"),
    ("random.randint(0, 2) - 1", "pass"),
    ("float(random.randint(0, 2)) - 1", "pass"),
    ("random.randint(0, 2) - self.offset()", "warn"),
    ("random.randint(0, 2)", "fail"),
])
def test_2f_random_attr_and_offsets(make_pkg, expr: str, status: str) -> None:
    body = HEAD + ("class A(Node):\n    def __init__(self):\n        super().__init__('walker')\n"
                   "        self.values = [-1, 0, 1]\n"
                   f"    def cb(self):\n        x = {expr}\n        y = {expr}\n")
    assert run(walker(make_pkg, body), "ros.random_values", **W).status == status


# ---------------------------------------------------------------- 3. reassigned constants

def test_3_reassigned_period_is_unresolved(make_pkg) -> None:
    body = HEAD + ("class A(Node):\n    def __init__(self, fast=False):\n        super().__init__('walker')\n"
                   "        period = 1.0\n        if fast:\n            period = 0.5\n"
                   "        self.pub = self.create_publisher(Vector3, '/velocity', 10)\n"
                   "        self.create_timer(period, self.cb)\n    def cb(self):\n        self.pub.publish(Vector3())\n")
    out = run(walker(make_pkg, body), "ros.publish_rate", topic="/velocity", hz=2, **W)
    assert out.status == "warn" and "1 Hz" not in out.summary
    facts = analyse_source("a.py", body)
    assert "period" not in facts.constants and "period" in facts.ambiguous


def test_3_same_value_twice_still_resolves() -> None:
    facts = analyse_source("a.py", "P = 0.5\nif x:\n    P = 0.5\n")
    assert facts.constants["P"] == 0.5


# ---------------------------------------------------------------- 4. MJCF frame / include

def test_4_frame_and_include_match_the_flat_model(load_sub) -> None:
    flat = load_sub("task-3.1", "good")
    split = load_sub("task-3.1", "frame-include")
    _rel, model = split.main_mjcf()
    assert model is not None and not model.warnings
    for check_kind, params in [("mujoco.wheel_spacing", {"expected": 0.35}), ("mujoco.head_size", {}),
                               ("mujoco.support_height", {}), ("mujoco.wheel_axis_base_y", {})]:
        a, b = run(flat, check_kind, **params), run(split, check_kind, **params)
        assert a.status == b.status == "pass", check_kind


def test_4_frame_pose_composes_into_bodies_and_geoms() -> None:
    model = parse_mjcf("r.xml", '<mujoco><worldbody><body name="base"><frame pos="1 0 0" euler="0 0 90">'
                                '<body name="b" pos="1 0 0"/><geom name="g" size="0.1" pos="0 1 0"/></frame>'
                                '</body></worldbody></mujoco>')
    assert model is not None
    assert model.bodies["b"].pos == pytest.approx((1.0, 1.0, 0.0))
    assert model.bodies["base"].geoms[0].pos == pytest.approx((0.0, 0.0, 0.0), abs=1e-9)


def test_4_include_outside_submission_is_not_followed(make_pkg) -> None:
    xml = ('<mujoco><worldbody><body name="base_body"><include file="../../../etc/passwd"/>'
           '</body></worldbody></mujoco>')
    sub = make_pkg({"p/xml/r.xml": xml})
    _rel, model = sub.main_mjcf()
    assert model is not None and any("not followed" in w for w in model.warnings)


def test_4_remaining_warnings_downgrade_fails(make_pkg) -> None:
    xml = ('<mujoco><worldbody><body name="base_body"><include file="missing.xml"/>'
           '<body name="left_wheel" pos="0 0.1 0"/><body name="right_wheel" pos="0 -0.1 0"/>'
           '</body></worldbody></mujoco>')
    out = run(make_pkg({"p/xml/r.xml": xml}), "mujoco.wheel_spacing", expected=0.35)
    assert out.status == "warn" and "uncertain" in out.summary


# ---------------------------------------------------------------- 5. wheel body z axis

def test_5_unrotated_wheel_bodies_with_y_joint_do_not_pass_coaxial_row() -> None:
    report = analyse("task-3.1", FIXTURES / "task-3.1" / "wheel-axis-on-joint.zip")
    coaxial = row(report, "The z axis of the left and right wheels is coaxial with the y axis of the base_body")
    assert coaxial.answer == "No"


# ---------------------------------------------------------------- 7. API root / NUL (see also test_api.py)
# ---------------------------------------------------------------- 8. row_key_norm

def test_8_row_key_exact_and_normalised() -> None:
    report = analyse("task-3.1", FIXTURES / "task-3.1" / "good.zip")
    first = report.rubric[0]
    assert first.row_key.startswith("Criterion 1. Everything is named correctly. Do not mark down if the Class "
                                    "code is also used or ias_0220.  \n [")
    assert first.row_key_norm == ("Criterion 1. Everything is named correctly. Do not mark down if the Class code "
                                  "is also used or ias_0220. [The package name is ias0220_<uni_number>]")


def test_8_spec_titles_match_forms_whitespace_insensitively(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import shutil

    from checker.spec import load_spec
    tasks = tmp_path / "tasks"
    tasks.mkdir()
    text = (Path(__file__).resolve().parents[3] / "tasks" / "task-3.1.yaml").read_text()
    text = text.replace("ias_0220.  \\n'", "ias_0220.'").replace('ias_0220.  \\n"', 'ias_0220."')
    (tasks / "task-3.1.yaml").write_text(text)
    shutil.copy(Path(__file__).resolve().parents[3] / "tasks" / "task-2.yaml", tasks)
    monkeypatch.setenv("CHECKER_TASKS_DIR", str(tasks))
    load_spec.cache_clear()
    try:
        report = analyse("task-3.1", FIXTURES / "task-3.1" / "good.zip")
    finally:
        load_spec.cache_clear()
    assert report.rubric[0].row_key.startswith("Criterion 1. Everything is named correctly. Do not mark down if "
                                               "the Class code is also used or ias_0220.  \n [")


# ---------------------------------------------------------------- Q2. build dirs severity

def test_q2_build_dirs_default_almost_and_configurable(load_sub) -> None:
    sub = load_sub("task-2", "extra-build-dir")
    assert run(sub, "files.only_desired").status == "warn"
    assert run(sub, "files.only_desired", build_dirs="no").status == "fail"
    assert run(sub, "files.only_desired", fail_at=2).status == "fail"
