import { STUDENTS } from "./people";

export const REVIEW_STUDENT = STUDENTS[6];
export const PACKAGE = `ias0220_${REVIEW_STUDENT.code}`;

export interface FileNode {
  name: string;
  path: string;
  kind: "dir" | "file" | "image";
  children?: FileNode[];
  flag?: "fail" | "warn";
}

const f = (path: string, kind: FileNode["kind"] = "file", flag?: FileNode["flag"]): FileNode => ({
  name: path.split("/").pop() ?? path,
  path,
  kind,
  flag,
});

export const FILE_TREE: FileNode = {
  name: PACKAGE,
  path: PACKAGE,
  kind: "dir",
  children: [
    {
      name: PACKAGE,
      path: `${PACKAGE}/${PACKAGE}`,
      kind: "dir",
      children: [
        f(`${PACKAGE}/${PACKAGE}/__init__.py`),
        f(`${PACKAGE}/${PACKAGE}/random_walker.py`, "file", "fail"),
        f(`${PACKAGE}/${PACKAGE}/position_calculator.py`),
      ],
    },
    {
      name: "data",
      path: `${PACKAGE}/data`,
      kind: "dir",
      children: [
        f(`${PACKAGE}/data/rqt_graph_screenshot_task3_part1.png`, "image"),
        f(`${PACKAGE}/data/terminals_screenshot_task3_part1.png`, "image"),
      ],
    },
    { name: "resource", path: `${PACKAGE}/resource`, kind: "dir", children: [f(`${PACKAGE}/resource/${PACKAGE}`)] },
    { name: "test", path: `${PACKAGE}/test`, kind: "dir", children: [f(`${PACKAGE}/test/test_flake8.py`)] },
    f(`${PACKAGE}/package.xml`),
    f(`${PACKAGE}/setup.cfg`),
    f(`${PACKAGE}/setup.py`),
    f(`${PACKAGE}/notes.txt`, "file", "warn"),
  ],
};

export const RANDOM_WALKER = `import random
import time

import rclpy
from rclpy.node import Node
from geometry_msgs.msg import Vector3
from std_msgs.msg import String

STUDENT_CODE = "${REVIEW_STUDENT.code}"


class RandomWalker(Node):
    def __init__(self):
        super().__init__("walker")
        self.velocity_pub = self.create_publisher(Vector3, "/velocity", 10)
        self.name_pub = self.create_publisher(String, "/name_and_time", 10)
        # publish both topics from one timer
        self.timer = self.create_timer(1.0, self.tick)

    def tick(self):
        velocity = Vector3()
        velocity.x = float(random.choice([-1, 0, 1]))
        velocity.y = float(random.choice([-1, 0, 1]))
        self.velocity_pub.publish(velocity)
        self.get_logger().info(f"velocity: x={velocity.x} y={velocity.y}")

        stamp = String()
        stamp.data = f"{STUDENT_CODE},{time.time():.2f}"
        self.name_pub.publish(stamp)
        self.get_logger().info(f"name_and_time: {stamp.data}")


def main(args=None):
    rclpy.init(args=args)
    node = RandomWalker()
    rclpy.spin(node)
    node.destroy_node()
    rclpy.shutdown()


if __name__ == "__main__":
    main()
`;

export const BUILD_LOG = `$ colcon build --packages-select ${PACKAGE}
Starting >>> ${PACKAGE}
--- stderr: ${PACKAGE}
/usr/lib/python3/dist-packages/setuptools/command/develop.py:40: EasyInstallDeprecationWarning: easy_install command is deprecated.
---
Finished <<< ${PACKAGE} [1.84s]

Summary: 1 package finished [2.31s]
  1 package had stderr output: ${PACKAGE}

sandbox: bwrap · no network · 2 CPU · 2 GiB · 120 s limit · exit 0`;

export type CheckStatus = "pass" | "fail" | "needs-human" | "warn";

export interface Evidence {
  file: string;
  line?: number;
}

export interface AutoCheck {
  id: string;
  label: string;
  status: CheckStatus;
  explanation: string;
  evidence: Evidence[];
}

const RW = `${PACKAGE}/random_walker.py`;
const PC = `${PACKAGE}/position_calculator.py`;

export const AUTO_CHECKS: AutoCheck[] = [
  { id: "layout", label: "Package layout", status: "pass", explanation: `Nodes live in ${PACKAGE}/${PACKAGE}/, build succeeded in the sandbox.`, evidence: [{ file: "package.xml", line: 4 }] },
  { id: "extra-files", label: "Only desired files", status: "warn", explanation: "Found notes.txt at the package root; not required by the task.", evidence: [{ file: "notes.txt" }] },
  { id: "walker-node", label: 'Node named "walker"', status: "pass", explanation: 'super().__init__("walker") in RandomWalker.', evidence: [{ file: RW, line: 14 }] },
  { id: "velocity-rate", label: "/velocity at 2 Hz", status: "fail", explanation: "Timer period is 1.0 s (1 Hz); the task asks for 0.5 s (2 Hz).", evidence: [{ file: RW, line: 18 }] },
  { id: "velocity-type", label: "/velocity is Vector3", status: "pass", explanation: "create_publisher(Vector3, \"/velocity\", 10).", evidence: [{ file: RW, line: 15 }] },
  { id: "name-format", label: "/name_and_time format", status: "pass", explanation: "Publishes \"<code>,<timestamp>\" with the student code.", evidence: [{ file: RW, line: 28 }] },
  { id: "pose-msg", label: "Position stored in Pose", status: "needs-human", explanation: "Pose is imported but the assignment happens in a helper the parser could not follow.", evidence: [{ file: PC, line: 41 }] },
  { id: "rqt-graph", label: "rqt_graph screenshot", status: "needs-human", explanation: "Screenshot present; whether it shows the right graph needs your eyes.", evidence: [{ file: "data/rqt_graph_screenshot_task3_part1.png" }] },
  { id: "similarity", label: "Similarity", status: "pass", explanation: "Highest overlap 18 % with Student 11 — below the 60 % review threshold.", evidence: [] },
];

export type RowSource = "auto" | "needs-you";
export interface PrefilledAnswer {
  answer?: string;
  confidence?: number;
  source: RowSource;
  checkId?: string;
}

/** Pre-filled answers keyed by rubric row text (options are always the form's own strings). */
export const PREFILL: Record<string, PrefilledAnswer> = {
  "Nodes are in the ias02220_xxxxxx/ias0220_xxxxxx or ias02220_xxxxxx/src folder": { answer: "Yes", confidence: 0.97, source: "auto", checkId: "layout" },
  'One of the nodes is called "random_walker.py"': { answer: "Yes", confidence: 0.99, source: "auto", checkId: "layout" },
  'One of the nodes is called "position_calculator.py"': { answer: "Yes", confidence: 0.99, source: "auto", checkId: "layout" },
  "There are only desired files": { answer: "Almost, with slight error", confidence: 0.62, source: "auto", checkId: "extra-files" },
  "Screenshots are in /data": { answer: "Yes", confidence: 0.95, source: "auto", checkId: "layout" },
  'Creates a node called "walker"': { answer: "Yes", confidence: 0.98, source: "auto", checkId: "walker-node" },
  'Publishes to the topic "/velocity"': { answer: "Yes", confidence: 0.98, source: "auto", checkId: "velocity-type" },
  'Messages on "/velocity" are published at a frequency of 2 Hz': { answer: "No", confidence: 0.91, source: "auto", checkId: "velocity-rate" },
  'Messages on the "/velocity" topic are of type "geometry_msgs/Vector3"': { answer: "Yes", confidence: 0.98, source: "auto", checkId: "velocity-type" },
  'The node publishes to a topic called "/name_and_time"': { answer: "Yes", confidence: 0.98, source: "auto", checkId: "name-format" },
  'Messages on "/name_and_time" get published at 2Hz': { answer: "No", confidence: 0.9, source: "auto", checkId: "velocity-rate" },
  'Messages on the "/name_and_time" topic are of type  "std_msgs/String"': { answer: "Yes", confidence: 0.97, source: "auto", checkId: "name-format" },
  'Creates a node called "position_calculator"': { answer: "Yes", confidence: 0.96, source: "auto" },
  'Subscribes to the topic "/name_and_time"': { answer: "Yes", confidence: 0.93, source: "auto" },
  'Subscribes to the topic "/velocity"': { answer: "Yes", confidence: 0.93, source: "auto" },
  'Stores the position in a "geometry_msgs/Pose" message': { answer: "Yes", confidence: 0.48, source: "needs-you", checkId: "pose-msg" },
  "The Odometer node subscribes to both topics published by wlker node.": { source: "needs-you", checkId: "rqt-graph" },
  'Publishes to the topic "/walker_path"': { answer: "No", confidence: 0.94, source: "auto" },
};

export const COMMENT_TEMPLATE =
  "Good structure and naming. The walker timer runs at 1 Hz (period 1.0 s) instead of 2 Hz, so both topics publish at half the required rate.";

const POSITION_CALCULATOR = `import rclpy
from rclpy.node import Node
from geometry_msgs.msg import Pose, Vector3
from std_msgs.msg import String


class PositionCalculator(Node):
    def __init__(self):
        super().__init__("position_calculator")
        self.create_subscription(String, "/name_and_time", self.on_name, 10)
        self.create_subscription(Vector3, "/velocity", self.on_velocity, 10)
        self.last_time = None
        self.x = 0.0
        self.y = 0.0

    def on_name(self, msg):
        code, stamp = msg.data.split(",")
        self.get_logger().info(
            f"Student {code} contacted me, and told me that current time is: {stamp}"
        )

    def on_velocity(self, msg):
        now = self.get_clock().now().nanoseconds / 1e9
        if self.last_time is not None:
            dt = now - self.last_time
            self.x += msg.x * dt
            self.y += msg.y * dt
            self.publish_pose()
        self.last_time = now

    def publish_pose(self):
        pose = self.build_pose()
        self.get_logger().info(f"position: ({pose.position.x:.2f}, {pose.position.y:.2f})")

    def build_pose(self):
        return make_pose(self.x, self.y)


def make_pose(x, y):
    pose = Pose()
    pose.position.x, pose.position.y = x, y
    return pose


def main(args=None):
    rclpy.init(args=args)
    rclpy.spin(PositionCalculator())
    rclpy.shutdown()
`;

const PACKAGE_XML = `<?xml version="1.0"?>
<package format="3">
  <name>${PACKAGE}</name>
  <version>0.0.1</version>
  <description>Task 2: random walker and position calculator</description>
  <maintainer email="${REVIEW_STUDENT.email}">${REVIEW_STUDENT.name}</maintainer>
  <license>Apache-2.0</license>
  <exec_depend>rclpy</exec_depend>
  <exec_depend>geometry_msgs</exec_depend>
  <exec_depend>std_msgs</exec_depend>
  <buildtool_depend>ament_python</buildtool_depend>
  <export>
    <build_type>ament_python</build_type>
  </export>
</package>
`;

/** Source text per file path, for files the mockup can open. */
export const SOURCES: Record<string, string> = {
  [`${PACKAGE}/${PACKAGE}/random_walker.py`]: RANDOM_WALKER,
  [`${PACKAGE}/${PACKAGE}/position_calculator.py`]: POSITION_CALCULATOR,
  [`${PACKAGE}/package.xml`]: PACKAGE_XML,
};
