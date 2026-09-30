"""Source templates for the synthetic fixtures (used by build_fixtures.py). All data is invented."""

from __future__ import annotations

CODE = "912345"
PKG = f"ias0220_{CODE}"


def package_xml(name: str, deps: list[str]) -> str:
    dep_lines = "\n".join(f"  <depend>{d}</depend>" for d in deps)
    return f"""<?xml version="1.0"?>
<?xml-model href="http://download.ros.org/schema/package_format3.xsd" schematypens="http://www.w3.org/2001/XMLSchema"?>
<package format="3">
  <name>{name}</name>
  <version>0.0.1</version>
  <description>IAS0220 synthetic fixture package</description>
  <maintainer email="student@example.invalid">Synthetic Student</maintainer>
  <license>Apache-2.0</license>

{dep_lines}

  <test_depend>ament_copyright</test_depend>
  <test_depend>ament_flake8</test_depend>
  <test_depend>ament_pep257</test_depend>
  <test_depend>python3-pytest</test_depend>

  <export>
    <build_type>ament_python</build_type>
  </export>
</package>
"""


def setup_py(name: str, scripts: list[str], data_dirs: list[str] | None = None) -> str:
    points = ",\n".join(f"            '{s} = {name}.{s}:main'" for s in scripts)
    data = "".join(f"\n        (os.path.join('share', package_name, '{d}'), glob('{d}/*'))," for d in data_dirs or [])
    return f"""import os
from glob import glob

from setuptools import find_packages, setup

package_name = '{name}'

setup(
    name=package_name,
    version='0.0.1',
    packages=find_packages(exclude=['test']),
    data_files=[
        ('share/ament_index/resource_index/packages', ['resource/' + package_name]),
        ('share/' + package_name, ['package.xml']),{data}
    ],
    install_requires=['setuptools'],
    zip_safe=True,
    maintainer='Synthetic Student',
    maintainer_email='student@example.invalid',
    description='IAS0220 synthetic fixture package',
    license='Apache-2.0',
    tests_require=['pytest'],
    entry_points={{
        'console_scripts': [
{points},
        ],
    }},
)
"""


def setup_cfg(name: str) -> str:
    return f"[develop]\nscript_dir=$base/lib/{name}\n[install]\ninstall_scripts=$base/lib/{name}\n"


RANDOM_WALKER = '''"""Random walker: publishes a random velocity and the student code with a timestamp."""
import random
import time

import rclpy
from geometry_msgs.msg import Vector3
from rclpy.node import Node
from std_msgs.msg import String

STUDENT_CODE = '@CODE@'
TIMER_PERIOD = @PERIOD@


class RandomWalker(Node):

    def __init__(self):
        super().__init__('walker')
        self.velocity_publisher = self.create_publisher(Vector3, '@VEL_TOPIC@', 10)
        self.name_publisher = self.create_publisher(String, '/name_and_time', 10)
        self.timer = self.create_timer(TIMER_PERIOD, self.timer_callback)

    def timer_callback(self):
        velocity = Vector3()
        velocity.x = float(random.choice([-1, 0, 1]))
        velocity.y = float(random.choice([-1, 0, 1]))
        self.velocity_publisher.publish(velocity)
        self.get_logger().info(f'Velocity: x={velocity.x}, y={velocity.y}')

        message = String()
        message.data = STUDENT_CODE + ',' + str(time.time())
        self.name_publisher.publish(message)
        self.get_logger().info(f'Publishing: "{message.data}"')


def main(args=None):
    rclpy.init(args=args)
    node = RandomWalker()
    rclpy.spin(node)
    node.destroy_node()
    rclpy.shutdown()


if __name__ == '__main__':
    main()
'''

POSITION_CALCULATOR = '''"""Position calculator: integrates /velocity and echoes /name_and_time."""
import time

import rclpy
from geometry_msgs.msg import Pose, Vector3
from rclpy.node import Node
from std_msgs.msg import String
@BONUS_IMPORTS@

class PositionCalculator(Node):

    def __init__(self):
        super().__init__('position_calculator')
        self.create_subscription(String, '/name_and_time', self.name_callback, 10)
        self.create_subscription(Vector3, '/velocity', self.velocity_callback, 10)
        self.pose = Pose()
        self.last_time = None
@BONUS_INIT@
    def name_callback(self, msg):
        code, stamp = msg.data.split(',')
        self.get_logger().info(
            f'Student {code} contacted me, and told me that current time is: {stamp}')

    def velocity_callback(self, msg):
        now = time.time()
        if self.last_time is not None:
            dt = now - self.last_time
            self.pose.position.x += msg.x * dt
            self.pose.position.y += msg.y * dt
            self.get_logger().info(
                f'Position: x={self.pose.position.x:.2f}, y={self.pose.position.y:.2f}')
@BONUS_CALL@
        self.last_time = now
@BONUS_METHOD@

def main(args=None):
    rclpy.init(args=args)
    node = PositionCalculator()
    rclpy.spin(node)
    node.destroy_node()
    rclpy.shutdown()


if __name__ == '__main__':
    main()
'''

BONUS = {
    "@BONUS_IMPORTS@": "from geometry_msgs.msg import Point\nfrom visualization_msgs.msg import Marker\n",
    "@BONUS_INIT@": "        self.path_publisher = self.create_publisher(Marker, '/walker_path', 10)\n"
                    "        self.path = Marker()\n        self.path.type = Marker.LINE_STRIP\n",
    "@BONUS_CALL@": "            self.publish_path()",
    "@BONUS_METHOD@": """
    def publish_path(self):
        point = Point()
        point.x = self.pose.position.x
        point.y = self.pose.position.y
        self.path.points.append(point)
        self.path_publisher.publish(self.path)
""",
}
NO_BONUS = {"@BONUS_IMPORTS@": "", "@BONUS_INIT@": "", "@BONUS_CALL@": "", "@BONUS_METHOD@": ""}


PARAM_TOPIC_WALKER = RANDOM_WALKER.replace(
    "        self.velocity_publisher = self.create_publisher(Vector3, '@VEL_TOPIC@', 10)",
    "        self.declare_parameter('velocity_topic', '/velocity')\n"
    "        topic = self.get_parameter('velocity_topic').get_parameter_value().string_value\n"
    "        self.velocity_publisher = self.create_publisher(Vector3, topic, 10)")

SLEEP_LOOP_WALKER = '''"""Random walker driven by a sleep loop instead of a timer."""
import random
import time

import rclpy
from geometry_msgs.msg import Vector3
from rclpy.node import Node
from std_msgs.msg import String

STUDENT_CODE = '@CODE@'
PERIOD = 0.5


class RandomWalker(Node):

    def __init__(self):
        super().__init__('walker')
        self.velocity_publisher = self.create_publisher(Vector3, '/velocity', 10)
        self.name_publisher = self.create_publisher(String, '/name_and_time', 10)

    def step(self):
        velocity = Vector3()
        velocity.x = float(random.choice([-1, 0, 1]))
        velocity.y = float(random.choice([-1, 0, 1]))
        self.velocity_publisher.publish(velocity)
        self.get_logger().info(f'Velocity: x={velocity.x}, y={velocity.y}')
        message = String()
        message.data = STUDENT_CODE + ',' + str(time.time())
        self.name_publisher.publish(message)
        self.get_logger().info(message.data)


def main(args=None):
    rclpy.init(args=args)
    node = RandomWalker()
    while rclpy.ok():
        node.step()
        time.sleep(PERIOD)
    node.destroy_node()
    rclpy.shutdown()


if __name__ == '__main__':
    main()
'''


def star_import(source: str) -> str:
    """Replace explicit message imports with `from <pkg>.msg import *`."""
    out = []
    for line in source.splitlines():
        if line.startswith("from ") and ".msg import " in line:
            line = line.split(" import ")[0] + " import *"
        out.append(line)
    return "\n".join(out) + "\n"


def walker_source(code: str = CODE, period: str = "1.0 / 2.0", topic: str = "/velocity",
                  template: str = RANDOM_WALKER) -> str:
    return (template.replace("@CODE@", code).replace("@PERIOD@", period)
            .replace("@VEL_TOPIC@", topic))


def calculator_source(bonus: bool = False) -> str:
    text = POSITION_CALCULATOR
    for key, value in (BONUS if bonus else NO_BONUS).items():
        text = text.replace(key + "\n", value + ("\n" if value and not value.endswith("\n") else ""))
    return text


# --------------------------------------------------------------------------- MuJoCo (tasks 3.1 / 3.2)

def _inertial(mass: float, diag: tuple[float, float, float]) -> str:
    return f'<inertial pos="0 0 0" mass="{mass:g}" diaginertia="{diag[0]:.6g} {diag[1]:.6g} {diag[2]:.6g}"/>'


def box_inertia(m: float, hx: float, hy: float, hz: float) -> tuple[float, float, float]:
    x, y, z = 2 * hx, 2 * hy, 2 * hz
    return (m / 12 * (y * y + z * z), m / 12 * (x * x + z * z), m / 12 * (x * x + y * y))


def cylinder_inertia(m: float, r: float, half: float) -> tuple[float, float, float]:
    h = 2 * half
    side = m / 12 * (3 * r * r + h * h)
    return (side, side, m * r * r / 2)


ROBOT = dict(base=(0.15, 0.14, 0.02), wheel_r=0.036, wheel_half=0.01, spacing=0.35,
             swivel=(0.01, 0.01, 0.006), caster_r=0.012, caster_half=0.005, head=0.015)
MASSES = dict(base_body=2.0, left_wheel=0.2, right_wheel=0.2, caster_swivel=0.02, caster_wheel=0.02, head=0.05)


def _inertias() -> dict[str, tuple[float, float, float]]:
    r, m = ROBOT, MASSES
    return {
        "base_body": box_inertia(m["base_body"], *r["base"]),
        "left_wheel": cylinder_inertia(m["left_wheel"], r["wheel_r"], r["wheel_half"]),
        "right_wheel": cylinder_inertia(m["right_wheel"], r["wheel_r"], r["wheel_half"]),
        "caster_swivel": box_inertia(m["caster_swivel"], *r["swivel"]),
        "caster_wheel": cylinder_inertia(m["caster_wheel"], r["caster_r"], r["caster_half"]),
        "head": box_inertia(m["head"], r["head"], r["head"], r["head"]),
    }


def _wheel(side: str, y: float, joint: str, inert: str, geom: str) -> str:
    r = ROBOT
    wheel_geom = geom or ""
    return f"""
      <body name="{side}_wheel" pos="0 {y:g} 0" euler="90 0 0">
        <joint name="{joint}" type="hinge" axis="0 0 1"/>{inert}
        {wheel_geom}
        <geom name="{side}_marker" type="box" size="0.03 0.004 0.011" pos="0 0 0.001" rgba="1 1 1 1" contype="0" conaffinity="0" mass="0"/>
      </body>
"""


def mjcf(spacing: float = 0.35, joint_names: tuple[str, str] = ("base_to_left_wheel", "base_to_right_wheel"),
         no_visual: tuple[str, ...] = (), inertia: bool = False, drop_inertial: tuple[str, ...] = (),
         mass_override: dict[str, float] | None = None) -> str:
    """The reference differential-drive robot; keyword switches produce the broken variants."""
    r, b, s = ROBOT, ROBOT["base"], ROBOT["swivel"]
    masses, inertia_of = dict(MASSES, **(mass_override or {})), _inertias()

    def inert(name: str, indent: str) -> str:
        if not inertia or name in drop_inertial:
            return ""
        return f"\n{indent}{_inertial(masses[name], inertia_of[name])}"

    def geom(name: str, text: str) -> str:
        return "" if name in no_visual else text

    def wheel_geom(side: str) -> str:
        return geom(f"{side}_wheel", f'<geom name="{side}_wheel_geom" type="cylinder" '
                                     f'size="{r["wheel_r"]} {r["wheel_half"]}" rgba="0.1 0.1 0.1 1"/>')

    left = _wheel("left", spacing / 2, joint_names[0], inert("left_wheel", "        "), wheel_geom("left"))
    right = _wheel("right", -spacing / 2, joint_names[1], inert("right_wheel", "        "), wheel_geom("right"))
    return f"""<mujoco model="ias0220_robot">
  <compiler angle="degree"/>
  <option timestep="0.002" gravity="0 0 -9.81"/>

  <worldbody>
    <light pos="0 0 3" dir="0 0 -1"/>
    <geom name="floor" type="plane" size="2 2 0.1" rgba="0.8 0.8 0.8 1"/>

    <body name="base_body" pos="0 0 {r['wheel_r']}">
      <freejoint name="my_robot"/>{inert('base_body', '      ')}
      {geom('base_body', f'<geom name="base_geom" type="box" size="{b[0]} {b[1]} {b[2]}" pos="0 0 0" rgba="0.2 0.4 0.8 1"/>')}
{left}{right}
      <body name="caster_swivel" pos="-0.12 0 -0.012">
        <joint name="caster_yaw" type="hinge" axis="0 0 1"/>{inert('caster_swivel', '        ')}
        {geom('caster_swivel', f'<geom name="caster_holder" type="box" size="{s[0]} {s[1]} {s[2]}" rgba="0.5 0.5 0.5 1"/>')}
        <body name="caster_wheel" pos="0 0 -0.012" euler="90 0 0">
          <joint name="caster_roll" type="hinge" axis="0 0 1"/>{inert('caster_wheel', '          ')}
          {geom('caster_wheel', f'<geom name="caster_geom" type="cylinder" size="{r["caster_r"]} {r["caster_half"]}" rgba="0.3 0.3 0.3 1"/>')}
        </body>
      </body>

      <body name="head" pos="0.1 0 0.035">{inert('head', '        ')}
        {geom('head', f'<geom name="head_geom" type="box" size="{r["head"]} {r["head"]} {r["head"]}" rgba="0.9 0.6 0.1 1"/>')}
      </body>
    </body>
  </worldbody>
</mujoco>
"""
