from __future__ import annotations

from checker.checks import REGISTRY, load_all

load_all()
LINKS = ["base_body", "left_wheel", "right_wheel", "caster_swivel", "caster_wheel", "head|*head*"]


def run(sub, check_kind: str, **params):
    return REGISTRY[check_kind](sub, params)


def test_good_robot_geometry(load_sub) -> None:
    sub = load_sub("task-3.1", "good")
    spacing = run(sub, "mujoco.wheel_spacing", expected=0.35)
    assert spacing.status == "pass" and spacing.details["spacing_m"] == 0.35
    assert run(sub, "mujoco.wheel_diameter", expected=0.072).details["diameters_m"] == {
        "left_wheel": 0.072, "right_wheel": 0.072}
    for kind in ("mujoco.caster_clearance", "mujoco.head_size", "mujoco.support_height", "mujoco.wheel_joints",
                 "mujoco.wheel_axis_base_y", "mujoco.caster_joints", "mujoco.wheel_markers"):
        assert run(sub, kind).status == "pass", kind
    assert run(sub, "mujoco.visuals", links=LINKS).status == "pass"
    assert run(sub, "mujoco.parent_is", child="caster_wheel", parent="caster_swivel").status == "pass"
    assert run(sub, "mujoco.children_of", children=["left_wheel", "right_wheel", "caster_swivel", "head"]).status == "pass"
    assert run(sub, "mujoco.footprint_level").status == "skip"


def test_broken_robot_variants(load_sub) -> None:
    spacing = run(load_sub("task-3.1", "wrong-spacing"), "mujoco.wheel_spacing", expected=0.35)
    assert spacing.status == "fail" and spacing.details["spacing_m"] == 0.3
    names = load_sub("task-3.1", "wrong-joint-names")
    assert run(names, "mujoco.joint_named", name="base_to_left_wheel").status == "fail"
    assert run(names, "mujoco.wheel_joints").status == "pass"  # found through the wheel bodies
    vis = run(load_sub("task-3.1", "missing-visuals"), "mujoco.visuals", links=LINKS)
    assert vis.status == "warn" and vis.details["missing"] == ["base_body", "caster_swivel"]


def test_head_alternative_name(make_pkg) -> None:
    xml = ('<mujoco><worldbody><body name="base_body"><body name="robot_head_link">'
           '<geom type="sphere" size="0.05"/></body></body></worldbody></mujoco>')
    sub = make_pkg({"p/xml/r.xml": xml})
    assert run(sub, "mujoco.body_named", name="head|*head*").status == "pass"
    head = run(sub, "mujoco.head_size", name="head|*head*")
    assert head.status == "fail" and head.details["dims_m"] == [0.1, 0.1, 0.1]


def test_limited_caster_and_missing_free_joint(make_pkg) -> None:
    xml = ('<mujoco><worldbody><body name="base_body"><body name="caster_swivel">'
           '<joint name="caster_yaw" range="-30 30"/><joint name="caster_roll"/></body></body></worldbody></mujoco>')
    out = run(make_pkg({"p/xml/r.xml": xml}), "mujoco.caster_joints")
    assert out.status == "fail" and "caster_yaw is hinge (limited)" in out.summary and "no free joint" in out.summary


def test_no_mjcf(load_sub) -> None:
    assert run(load_sub("task-2", "good"), "mujoco.wheel_spacing", expected=0.35).status == "fail"


def test_inertial_checks(load_sub) -> None:
    good = load_sub("task-3.2", "good")
    for field in ("mass", "inertia"):
        assert run(good, "mujoco.inertial_defined", links=LINKS, field=field).status == "pass"
    assert run(good, "mujoco.collision_defined", links=LINKS).status == "pass"
    assert run(good, "mujoco.mass_correct", links=LINKS).details["mistake_count"] == 0
    assert run(good, "mujoco.inertia_correct", links=LINKS).details["mistake_count"] == 0
    missing = load_sub("task-3.2", "missing-inertia")
    assert run(missing, "mujoco.inertial_defined", links=LINKS, field="inertia").details["missing"] == [
        "caster_swivel", "head"]
    wrong = load_sub("task-3.2", "wrong-mass")
    assert run(wrong, "mujoco.mass_correct", links=LINKS).details["mistakes"] == ["base_body"]
    assert run(wrong, "mujoco.inertia_correct", links=LINKS).details["mistakes"] == ["base_body"]


def test_expected_masses_override(load_sub) -> None:
    out = run(load_sub("task-3.2", "good"), "mujoco.mass_correct", links=LINKS,
              expected_masses={"base_body": 3.0})
    assert out.details["mistakes"] == ["base_body"]


def test_visual_only_geoms_are_not_collision(make_pkg) -> None:
    xml = ('<mujoco><worldbody><body name="base_body"><geom type="box" size="0.1 0.1 0.1" contype="0" '
           'conaffinity="0"/></body></worldbody></mujoco>')
    out = run(make_pkg({"p/mujoco/r.xml": xml}), "mujoco.collision_defined", links=["base_body"])
    assert out.status == "warn" and out.details["missing"] == ["base_body"]
