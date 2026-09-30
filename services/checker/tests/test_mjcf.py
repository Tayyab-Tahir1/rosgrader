from __future__ import annotations

import math

import pytest

from checker.inertia import expected_tensor, local_diag, volume
from checker.mjcf import IDENTITY, parse_mjcf, qrot

XML = """<mujoco>
  <compiler angle="{angle}"/>
  <default>
    <geom type="box" rgba="1 0 0 1"/>
    <default class="wheel"><geom type="cylinder" size="0.03 0.01"/><joint axis="0 1 0"/></default>
  </default>
  <worldbody>
    <body name="base" pos="0 0 0.1">
      <freejoint/>
      <geom size="0.1 0.1 0.02"/>
      <body name="w" pos="0 0.2 0" childclass="wheel" {orient}>
        <joint name="j"/>
        <geom/>
      </body>
      <body name="rod"><geom type="cylinder" fromto="0 0 0 0 0 0.2" size="0.01"/></body>
    </body>
  </worldbody>
</mujoco>"""


def model(orient: str = "", angle: str = "degree"):
    m = parse_mjcf("r.xml", XML.format(orient=orient, angle=angle))
    assert m is not None
    return m


def test_defaults_and_childclass() -> None:
    m = model()
    assert m.bodies["base"].geoms[0].type == "box"
    wheel = m.bodies["w"]
    assert wheel.geoms[0].type == "cylinder" and wheel.geoms[0].size == [0.03, 0.01]
    assert wheel.joints[0].axis == (0.0, 1.0, 0.0) and wheel.joints[0].type == "hinge"
    assert m.bodies["base"].joints[0].type == "free"
    assert m.bodies["w"].parent == "base" and m.bodies["base"].children == ["w", "rod"]


def test_fromto_cylinder() -> None:
    g = model().bodies["rod"].geoms[0]
    assert g.size == [0.01, pytest.approx(0.1)] and g.pos == (0.0, 0.0, 0.1)


@pytest.mark.parametrize("orient, angle", [
    ('euler="90 0 0"', "degree"), (f'euler="{math.pi / 2} 0 0"', "radian"), ('quat="0.7071068 0.7071068 0 0"', "degree"),
    ('axisangle="1 0 0 90"', "degree"), ('zaxis="0 -1 0"', "degree"), ('xyaxes="1 0 0 0 0 1"', "degree"),
])
def test_orientations_rotate_z_to_minus_y(orient: str, angle: str) -> None:
    z = qrot(model(orient, angle).bodies["w"].quat, (0.0, 0.0, 1.0))
    assert z == pytest.approx((0.0, -1.0, 0.0), abs=1e-6)


def test_non_mjcf_and_hostile_xml_return_none() -> None:
    assert parse_mjcf("p.xml", "<package/>") is None
    bomb = '<?xml version="1.0"?><!DOCTYPE l [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;&a;">]><mujoco>&b;</mujoco>'
    assert parse_mjcf("b.xml", bomb) is None


def test_primitive_inertia_formulas() -> None:
    m = model()
    box = m.bodies["base"].geoms[0]
    assert volume(box) == pytest.approx(0.2 * 0.2 * 0.04)
    assert local_diag(box, 12.0) == pytest.approx((0.2 ** 2 + 0.04 ** 2, 0.2 ** 2 + 0.04 ** 2, 0.08))
    cyl = m.bodies["w"].geoms[0]
    side = 1.0 / 12 * (3 * 0.03 ** 2 + 0.02 ** 2)
    assert local_diag(cyl, 1.0) == pytest.approx((side, side, 0.5 * 0.03 ** 2))


def test_rotated_geom_inertia_is_expressed_in_body_frame() -> None:
    m = parse_mjcf("r.xml", '<mujoco><worldbody><body name="b"><geom type="cylinder" size="0.03 0.01" '
                            'euler="90 0 0"/></body></worldbody></mujoco>')
    assert m is not None
    tensor = expected_tensor(m.bodies["b"].geoms[0], 1.0, IDENTITY)
    assert tensor is not None
    side = 1.0 / 12 * (3 * 0.03 ** 2 + 0.02 ** 2)
    assert [tensor[i][i] for i in range(3)] == pytest.approx([side, 0.5 * 0.03 ** 2, side])
