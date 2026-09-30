"""Synthetic peer submissions for task 2 similarity tests (all invented).

peer-01 is a near-copy of the `good` fixture (identifiers renamed, comments changed, reformatted);
the others are independent implementations.
"""

from __future__ import annotations

TEMPLATE_NODE = '''import rclpy
from rclpy.node import Node
from std_msgs.msg import String


class MinimalPublisher(Node):

    def __init__(self):
        super().__init__('minimal_publisher')
        self.publisher_ = self.create_publisher(String, 'topic', 10)
        timer_period = 0.5  # seconds
        self.timer = self.create_timer(timer_period, self.timer_callback)
        self.i = 0

    def timer_callback(self):
        msg = String()
        msg.data = 'Hello World: %d' % self.i
        self.publisher_.publish(msg)
        self.get_logger().info('Publishing: "%s"' % msg.data)
        self.i += 1


def main(args=None):
    rclpy.init(args=args)
    minimal_publisher = MinimalPublisher()
    rclpy.spin(minimal_publisher)
    minimal_publisher.destroy_node()
    rclpy.shutdown()


if __name__ == '__main__':
    main()
'''

NEAR_COPY_WALKER = '''# walker node for task 2
import random
import time

import rclpy
from geometry_msgs.msg import Vector3
from rclpy.node import Node
from std_msgs.msg import String

MY_CODE = '954321'
PERIOD = 1.0 / 2.0


class Walker(Node):
    def __init__(self):
        super().__init__('walker')
        self.vel_pub = self.create_publisher(Vector3, '/velocity', 10)
        self.info_pub = self.create_publisher(String, '/name_and_time', 10)
        self.tmr = self.create_timer(PERIOD, self.on_timer)

    def on_timer(self):
        v = Vector3()
        v.x = float(random.choice([-1, 0, 1]))
        v.y = float(random.choice([-1, 0, 1]))
        self.vel_pub.publish(v)
        self.get_logger().info(f'Velocity: x={v.x}, y={v.y}')
        # student code + time
        m = String()
        m.data = MY_CODE + ',' + str(time.time())
        self.info_pub.publish(m)
        self.get_logger().info(f'Publishing: "{m.data}"')


def main(args=None):
    rclpy.init(args=args)
    n = Walker()
    rclpy.spin(n)
    n.destroy_node()
    rclpy.shutdown()


if __name__ == '__main__':
    main()
'''

NEAR_COPY_CALC = '''import time

import rclpy
from geometry_msgs.msg import Pose, Vector3
from rclpy.node import Node
from std_msgs.msg import String


class Odometer(Node):
    def __init__(self):
        super().__init__('position_calculator')
        self.create_subscription(String, '/name_and_time', self.on_name, 10)
        self.create_subscription(Vector3, '/velocity', self.on_velocity, 10)
        self.p = Pose()
        self.prev = None

    def on_name(self, data):
        who, when = data.data.split(',')
        self.get_logger().info(
            f'Student {who} contacted me, and told me that current time is: {when}')

    def on_velocity(self, data):
        t = time.time()
        if self.prev is not None:
            step = t - self.prev
            self.p.position.x += data.x * step
            self.p.position.y += data.y * step
            self.get_logger().info(
                f'Position: x={self.p.position.x:.2f}, y={self.p.position.y:.2f}')
        self.prev = t


def main(args=None):
    rclpy.init(args=args)
    n = Odometer()
    rclpy.spin(n)
    n.destroy_node()
    rclpy.shutdown()


if __name__ == '__main__':
    main()
'''

NUMPY_WALKER = '''import numpy as np
import rclpy
from rclpy.node import Node
from geometry_msgs.msg import Vector3
from std_msgs.msg import String


def make_velocity():
    vec = Vector3()
    vec.x, vec.y = (float(v) for v in np.random.randint(-1, 2, size=2))
    return vec


class RandomWalkerNode(Node):
    """Publishes on two topics every half second."""

    def __init__(self):
        super().__init__('walker')
        self.pubs = {
            'velocity': self.create_publisher(Vector3, 'velocity', 10),
            'name': self.create_publisher(String, 'name_and_time', 10),
        }
        self.create_timer(0.5, self.tick)

    def tick(self):
        vec = make_velocity()
        self.pubs['velocity'].publish(vec)
        stamp = self.get_clock().now().nanoseconds / 1e9
        text = String(data='{},{:.2f}'.format('961111', stamp))
        self.pubs['name'].publish(text)
        print('sent', vec.x, vec.y, text.data)


def main():
    rclpy.init()
    rclpy.spin(RandomWalkerNode())


if __name__ == '__main__':
    main()
'''

LOOP_CALC = '''import rclpy
from rclpy.node import Node
from geometry_msgs.msg import Vector3, Pose
from std_msgs.msg import String


class Calc(Node):
    def __init__(self):
        super().__init__('position_calculator')
        self.state = {'x': 0.0, 'y': 0.0, 't': None}
        self.subscription_a = self.create_subscription(Vector3, 'velocity', self.integrate, 5)
        self.subscription_b = self.create_subscription(String, 'name_and_time', self.announce, 5)

    def announce(self, message):
        parts = message.data.split(',')
        self.get_logger().info('Student ' + parts[0] + ' contacted me, and told me that current time is: '
                               + parts[1])

    def integrate(self, velocity):
        stamp = self.get_clock().now().nanoseconds * 1e-9
        if self.state['t'] is None:
            self.state['t'] = stamp
            return
        elapsed = stamp - self.state['t']
        for axis in ('x', 'y'):
            self.state[axis] = self.state[axis] + getattr(velocity, axis) * elapsed
        self.state['t'] = stamp
        pose = Pose()
        pose.position.x, pose.position.y = self.state['x'], self.state['y']
        self.get_logger().info(str(pose.position))


def main():
    rclpy.init()
    rclpy.spin(Calc())


if __name__ == '__main__':
    main()
'''

FUNCTIONAL_WALKER = '''from random import randint
from time import time as now

import rclpy
from geometry_msgs.msg import Vector3
from std_msgs.msg import String

FREQUENCY_HZ = 2


def main():
    rclpy.init()
    node = rclpy.create_node('walker')
    velocity_topic = node.create_publisher(Vector3, '/velocity', 1)
    identity_topic = node.create_publisher(String, '/name_and_time', 1)

    def step():
        speed = Vector3(x=float(randint(-1, 1)), y=float(randint(-1, 1)), z=0.0)
        velocity_topic.publish(speed)
        node.get_logger().info('velocity %.0f %.0f' % (speed.x, speed.y))
        identity_topic.publish(String(data='%s,%f' % ('977777', now())))

    node.create_timer(1 / FREQUENCY_HZ, step)
    rclpy.spin(node)


if __name__ == '__main__':
    main()
'''

FUNCTIONAL_CALC = '''from time import time as now

import rclpy
from geometry_msgs.msg import Pose, Vector3
from std_msgs.msg import String

memory = {'pose': Pose(), 'last': None}


def main():
    rclpy.init()
    node = rclpy.create_node('position_calculator')

    def on_identity(msg):
        sid, ts = msg.data.split(',')
        node.get_logger().info(f'Student {sid} contacted me, and told me that current time is: {ts}')

    def on_speed(msg):
        t = now()
        if memory['last'] is not None:
            memory['pose'].position.x += msg.x * (t - memory['last'])
            memory['pose'].position.y += msg.y * (t - memory['last'])
        memory['last'] = t
        node.get_logger().info(f"pose {memory['pose'].position.x} {memory['pose'].position.y}")

    node.create_subscription(String, '/name_and_time', on_identity, 1)
    node.create_subscription(Vector3, '/velocity', on_speed, 1)
    rclpy.spin(node)


if __name__ == '__main__':
    main()
'''

CLASSY_WALKER = '''#!/usr/bin/env python3
import random
from datetime import datetime

import rclpy
from rclpy.node import Node
from rclpy.qos import QoSProfile
from geometry_msgs.msg import Vector3
from std_msgs.msg import String


class Walker(Node):
    STEPS = (-1, 0, 1)

    def __init__(self, student='988888'):
        super().__init__('walker')
        qos = QoSProfile(depth=10)
        self.student = student
        self.velocity_out = self.create_publisher(Vector3, '/velocity', qos)
        self.stamp_out = self.create_publisher(String, '/name_and_time', qos)
        self.create_timer(0.5, self.publish_velocity)
        self.create_timer(0.5, self.publish_stamp)

    def publish_velocity(self):
        out = Vector3(x=float(random.choice(self.STEPS)), y=float(random.choice(self.STEPS)))
        self.get_logger().info('Publishing velocity (%d, %d)' % (out.x, out.y))
        self.velocity_out.publish(out)

    def publish_stamp(self):
        text = self.student + ',' + str(datetime.now().timestamp())
        self.get_logger().info(text)
        self.stamp_out.publish(String(data=text))


def main(args=None):
    rclpy.init(args=args)
    walker = Walker()
    try:
        rclpy.spin(walker)
    except KeyboardInterrupt:
        pass
    walker.destroy_node()


if __name__ == '__main__':
    main()
'''

CLASSY_CALC = '''#!/usr/bin/env python3
import rclpy
from rclpy.node import Node
from geometry_msgs.msg import Pose, Vector3
from std_msgs.msg import String


class PositionCalculator(Node):

    def __init__(self):
        super().__init__('position_calculator')
        self.pose = Pose()
        self.previous_stamp = None
        self.create_subscription(Vector3, '/velocity', self.velocity_received, 10)
        self.create_subscription(String, '/name_and_time', self.identity_received, 10)

    def identity_received(self, msg):
        student, moment = msg.data.split(',')
        self.get_logger().info(
            'Student %s contacted me, and told me that current time is: %s' % (student, moment))

    def velocity_received(self, msg):
        current = self.get_clock().now()
        if self.previous_stamp is None:
            self.previous_stamp = current
            return
        delta_t = (current - self.previous_stamp).nanoseconds / 1e9
        self.previous_stamp = current
        self.pose.position.x = self.pose.position.x + msg.x * delta_t
        self.pose.position.y = self.pose.position.y + msg.y * delta_t
        self.get_logger().info('x: %.3f y: %.3f' % (self.pose.position.x, self.pose.position.y))


def main(args=None):
    rclpy.init(args=args)
    rclpy.spin(PositionCalculator())
    rclpy.shutdown()


if __name__ == '__main__':
    main()
'''

ASYNC_WALKER = '''import random
import time
import rclpy
from rclpy.node import Node
from rclpy.executors import MultiThreadedExecutor
from geometry_msgs.msg import Vector3
from std_msgs.msg import String

RATE = 2.0


class WalkerNode(Node):
    def __init__(self):
        Node.__init__(self, 'walker')
        self.counter = 0
        self.velocity_publisher = self.create_publisher(Vector3, '/velocity', 10)
        self.string_publisher = self.create_publisher(String, '/name_and_time', 10)
        self.timer = self.create_timer(1.0 / RATE, self.loop)

    def loop(self):
        self.counter += 1
        velocity = Vector3()
        velocity.x, velocity.y = float(random.randrange(-1, 2)), float(random.randrange(-1, 2))
        self.velocity_publisher.publish(velocity)
        self.get_logger().info('[%d] velocity=(%g, %g)' % (self.counter, velocity.x, velocity.y))
        payload = String()
        payload.data = ','.join(['933333', repr(time.time())])
        self.string_publisher.publish(payload)
        self.get_logger().info(payload.data)


def main():
    rclpy.init()
    executor = MultiThreadedExecutor()
    executor.add_node(WalkerNode())
    executor.spin()


if __name__ == '__main__':
    main()
'''

ASYNC_CALC = '''import math
import rclpy
from rclpy.node import Node
from geometry_msgs.msg import Pose, Vector3
from std_msgs.msg import String


class PositionNode(Node):
    def __init__(self):
        Node.__init__(self, 'position_calculator')
        self.position = Pose()
        self.timestamp = None
        self.create_subscription(Vector3, '/velocity', self.handle_velocity, 10)
        self.create_subscription(String, '/name_and_time', self.handle_string, 10)

    def handle_string(self, msg):
        fields = msg.data.split(',')
        if len(fields) == 2:
            self.get_logger().info(
                'Student {0} contacted me, and told me that current time is: {1}'.format(*fields))

    def handle_velocity(self, msg):
        t = self.get_clock().now().nanoseconds / 1e9
        if self.timestamp is not None:
            dt = t - self.timestamp
            self.position.position.x += msg.x * dt
            self.position.position.y += msg.y * dt
            distance = math.hypot(self.position.position.x, self.position.position.y)
            self.get_logger().info('Pose %s (%.2f m from start)' % (self.position.position, distance))
        self.timestamp = t


def main():
    rclpy.init()
    rclpy.spin(PositionNode())


if __name__ == '__main__':
    main()
'''

PEERS: dict[str, tuple[str, str, str]] = {
    "peer-01": ("954321", NEAR_COPY_WALKER, NEAR_COPY_CALC),
    "peer-02": ("961111", NUMPY_WALKER, LOOP_CALC),
    "peer-03": ("977777", FUNCTIONAL_WALKER, FUNCTIONAL_CALC),
    "peer-04": ("988888", CLASSY_WALKER, CLASSY_CALC),
    "peer-05": ("933333", ASYNC_WALKER, ASYNC_CALC),
    "peer-06": ("944444", NUMPY_WALKER.replace("961111", "944444"), CLASSY_CALC),
}
