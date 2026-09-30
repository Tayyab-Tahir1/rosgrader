from __future__ import annotations

import pytest

from checker.pyast import analyse_source, normalise_msg_type, safe_eval

WALKER = """
import rclpy
from rclpy.node import Node
from geometry_msgs.msg import Vector3
import std_msgs.msg as sm

RATE = 2.0
PERIOD = 1 / RATE

class W(Node):
    def __init__(self):
        super().__init__('walker')
        self.pub = self.create_publisher(Vector3, '/velocity', 10)
        self.name_pub = self.create_publisher(sm.String, TOPIC, 10)
        self.create_timer({period}, self.tick)

    def tick(self):
        self.pub.publish(Vector3())
        self.get_logger().info('hi')

TOPIC = '/name_and_time'
"""


@pytest.mark.parametrize("period, expected", [
    ("0.5", 0.5), ("1/2", 0.5), ("1.0/2.0", 0.5), ("PERIOD", 0.5), ("1.0 / RATE", 0.5), ("0.25 * 2", 0.5),
])
def test_timer_period_forms(period: str, expected: float) -> None:
    facts = analyse_source("w.py", WALKER.format(period=period))
    assert facts.timers[0].period == pytest.approx(expected)
    assert facts.timers[0].callback == "tick"


def test_timer_keyword_arguments() -> None:
    src = "class A:\n    def __init__(self):\n        self.create_timer(callback=self.cb, timer_period_sec=0.25)\n"
    timer = analyse_source("a.py", src).timers[0]
    assert (timer.period, timer.callback) == (0.25, "cb")


def test_publishers_types_and_names() -> None:
    facts = analyse_source("w.py", WALKER.format(period="0.5"))
    assert [(e.topic, e.msg_type, e.var) for e in facts.endpoints] == [
        ("/velocity", "geometry_msgs/Vector3", "pub"), ("/name_and_time", "std_msgs/String", "name_pub")]
    assert [n for n, _ in facts.node_names] == ["walker"]
    assert facts.publishes[0][0] == "pub" and facts.publishes[0][1].function == "tick"
    assert [log.function for log in facts.logs] == ["tick"]


def test_node_name_forms() -> None:
    src = "import rclpy\nn = rclpy.create_node('a')\nclass X(Node):\n    def __init__(self):\n        Node.__init__(self, 'b')\n"
    assert [n for n, _ in analyse_source("x.py", src).node_names] == ["a", "b"]


def test_syntax_error_is_reported_not_raised() -> None:
    facts = analyse_source("bad.py", "def (:\n")
    assert facts.tree is None and "syntax error" in (facts.error or "")


def test_safe_eval_rejects_calls_and_huge_powers() -> None:
    import ast
    with pytest.raises(ValueError):
        safe_eval(ast.parse("__import__('os')", mode="eval").body, {})
    with pytest.raises(ValueError):
        safe_eval(ast.parse("10 ** 100000", mode="eval").body, {})
    with pytest.raises(ValueError):
        safe_eval(ast.parse("1 / 0", mode="eval").body, {})


def test_normalise_msg_type() -> None:
    assert normalise_msg_type("geometry_msgs.msg.Vector3") == "geometry_msgs/Vector3"
    assert normalise_msg_type("geometry_msgs/msg/Pose") == "geometry_msgs/Pose"
    assert normalise_msg_type("Vector3") == "Vector3"


def test_pathological_nesting_is_reported_not_raised() -> None:
    facts = analyse_source("deep.py", "x = " + "-" * 200000 + "1\n")
    assert facts.tree is None and facts.error
