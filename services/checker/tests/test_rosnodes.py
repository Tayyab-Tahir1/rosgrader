from __future__ import annotations

import pytest

from checker.checks import REGISTRY, load_all

load_all()
W = {"file": "random_walker.py", "node": "walker"}
P = {"file": "position_calculator.py", "node": "position_calculator"}
PKG = "ias0220_912345"


def run(sub, check_kind: str, **params):
    return REGISTRY[check_kind](sub, params)


def walker_pkg(make_pkg, body: str, name: str = "random_walker.py"):
    return make_pkg({f"{PKG}/package.xml": f"<package><name>{PKG}</name></package>", f"{PKG}/{PKG}/{name}": body})


def test_good_walker(load_sub) -> None:
    sub = load_sub("task-2", "good")
    assert run(sub, "ros.node_name", **W).status == "pass"
    out = run(sub, "ros.endpoint", kind="publisher", topic="/velocity", msg_type="geometry_msgs/Vector3", **W)
    assert out.status == "pass" and out.evidence[0].line == 18
    assert "create_publisher(Vector3, '/velocity', 10)" in out.evidence[0].excerpt
    rate = run(sub, "ros.publish_rate", topic="/velocity", hz=2, **W)
    assert rate.status == "pass" and rate.details["hz"] == 2
    assert run(sub, "ros.random_values", **W).status == "pass"
    assert run(sub, "ros.logs_for_topic", topic="/velocity", **W).status == "pass"
    assert run(sub, "ros.name_and_time_format", topic="/name_and_time", **W).status == "pass"


def test_wrong_topic_and_rate(load_sub) -> None:
    wrong_topic = load_sub("task-2", "wrong-topic")
    out = run(wrong_topic, "ros.endpoint", kind="publisher", topic="/velocity", **W)
    assert out.status == "fail" and "/speed" in out.summary
    wrong_rate = load_sub("task-2", "wrong-rate")
    rate = run(wrong_rate, "ros.publish_rate", topic="/velocity", hz=2, **W)
    assert rate.status == "fail" and rate.details["hz"] == 1


def test_good_calculator(load_sub) -> None:
    sub = load_sub("task-2", "good")
    for check_kind, extra in [("ros.node_name", {}), ("ros.split_and_display", {}), ("ros.displacement", {}),
                        ("ros.position_update", {}), ("ros.uses_msg", {"msg_type": "geometry_msgs/Pose"}),
                        ("ros.logs_for_topic", {"topic": "/velocity", "role": "subscription"}),
                        ("ros.endpoint", {"kind": "subscription", "topic": "/name_and_time"})]:
        assert run(sub, check_kind, **P, **extra).status == "pass", check_kind


def test_missing_file(load_sub) -> None:
    out = run(load_sub("task-2", "missing-position-calculator"), "ros.node_name", **P)
    assert out.status == "fail" and "not found" in out.summary


def test_bonus_marker(load_sub) -> None:
    sub = load_sub("task-2", "bonus")
    out = run(sub, "ros.endpoint", kind="publisher", topic="/walker_path", msg_type="visualization_msgs/Marker", **P)
    assert out.status == "pass"


@pytest.mark.parametrize("expr, status", [
    ("random.choice([-1, 0, 1])", "pass"),
    ("random.randint(-1, 1)", "pass"),
    ("np.random.randint(-1, 2)", "pass"),
    ("random.randrange(-1, 2)", "pass"),
    ("random.choice(VALUES)", "pass"),
    ("random.uniform(-1, 1)", "fail"),
    ("random.randint(0, 5)", "fail"),
])
def test_random_forms(make_pkg, expr: str, status: str) -> None:
    body = f"import random\nimport numpy as np\nVALUES = (-1, 0, 1)\nx = {expr}\ny = {expr}\n"
    assert run(walker_pkg(make_pkg, body), "ros.random_values", **W).status == status


def test_random_single_draw_warns(make_pkg) -> None:
    body = "import random\nv = random.choice([-1, 0, 1])\nx = v\ny = v\n"
    assert run(walker_pkg(make_pkg, body), "ros.random_values", **W).status == "warn"


def test_relative_topic_and_tolerant_filename(make_pkg) -> None:
    body = ("import rclpy\nfrom geometry_msgs.msg import Vector3\n"
            "node = rclpy.create_node('walker')\npub = node.create_publisher(Vector3, 'velocity', 10)\n")
    sub = walker_pkg(make_pkg, body, name="Random-Walker.py")
    out = run(sub, "ros.endpoint", kind="publisher", topic="/velocity", **W)
    assert out.status == "pass" and "relative" in out.summary


def test_script_found_by_node_name(make_pkg) -> None:
    body = "from rclpy.node import Node\nclass A(Node):\n    def __init__(self):\n        super().__init__('walker')\n"
    sub = walker_pkg(make_pkg, body, name="walk.py")
    assert run(sub, "ros.node_name", **W).status == "pass"


def test_name_and_time_wrong_code_warns(make_pkg) -> None:
    body = ("import time\nfrom std_msgs.msg import String\nclass A:\n    def __init__(self):\n"
            "        self.p = self.create_publisher(String, '/name_and_time', 10)\n"
            "        self.create_timer(0.5, self.cb)\n"
            "    def cb(self):\n        self.p.publish(String(data='189900' + ',' + str(time.time())))\n")
    out = run(walker_pkg(make_pkg, body), "ros.name_and_time_format", topic="/name_and_time", **W)
    assert out.status == "warn" and "189900" in out.details["codes"]


def test_displacement_fixed_dt_warns(make_pkg) -> None:
    body = ("from geometry_msgs.msg import Vector3\nclass A:\n    def __init__(self):\n"
            "        self.create_subscription(Vector3, '/velocity', self.cb, 10)\n"
            "    def cb(self, msg):\n        self.x += msg.x * 0.5\n")
    sub = make_pkg({f"{PKG}/{PKG}/position_calculator.py": body})
    assert run(sub, "ros.displacement", **P).status == "warn"


def test_publish_rate_unresolvable_period_warns(make_pkg) -> None:
    body = ("from geometry_msgs.msg import Vector3\nclass A:\n    def __init__(self):\n"
            "        self.p = self.create_publisher(Vector3, '/velocity', 10)\n"
            "        self.create_timer(self.get_period(), self.cb)\n"
            "    def cb(self):\n        self.p.publish(Vector3())\n")
    assert run(walker_pkg(make_pkg, body), "ros.publish_rate", topic="/velocity", hz=2, **W).status == "warn"


def test_syntax_error_file_fails_cleanly(make_pkg) -> None:
    out = run(walker_pkg(make_pkg, "def broken(:\n"), "ros.node_name", **W)
    assert out.status == "fail" and "cannot be parsed" in out.summary
