"""MuJoCo kinematic-tree checks: joint types/axes, parenting, support height, markers, XML hygiene."""

from __future__ import annotations

import math
from typing import Any

from ..mjcf import Joint, Model, qrot
from . import Outcome, ev
from .mujoco import HELPER_SIZE, _body_span, _joint_by_name, _wheels, mj_check, pose_in, resolve

AXIS_TOL = 0.02  # |cos| deviation accepted for "parallel"


def _parallel(axis: tuple[float, float, float], target: tuple[float, float, float]) -> bool:
    norm = math.sqrt(sum(c * c for c in axis)) or 1.0
    cos = abs(sum(a * t for a, t in zip(axis, target))) / norm
    return cos >= 1 - AXIS_TOL


def _wheel_joint(model: Model, body: str | None, name: str) -> Joint | None:
    _b, joint = _joint_by_name(model, name)
    if joint is None and body is not None:
        hinges = [j for j in model.bodies[body].joints if j.type == "hinge"]
        joint = hinges[0] if hinges else None
    return joint


def _joint_line(rel: str, joint: Joint) -> Any:
    return ev(rel, joint.line or None, f'<joint name="{joint.name}" type="{joint.type}" axis="{joint.axis}" '
                                       f'limited={joint.limited}>')


@mj_check("mujoco.wheel_joints")
def wheel_joints(rel: str, model: Model, params: dict[str, Any]) -> Outcome:
    """Wheel joints are unlimited hinges around their local z axis ("continuous around z")."""
    _base, left, right = _wheels(model, params)
    problems, evidence = [], []
    for body, name in ((left, "base_to_left_wheel"), (right, "base_to_right_wheel")):
        joint = _wheel_joint(model, body, name)
        if joint is None:
            problems.append(f"{name}: missing")
            continue
        evidence.append(_joint_line(rel, joint))
        if joint.type != "hinge":
            problems.append(f"{joint.name}: type {joint.type}")
        if not _parallel(joint.axis, (0.0, 0.0, 1.0)):
            problems.append(f"{joint.name}: axis {joint.axis} is not z")
        if joint.limited:
            problems.append(f"{joint.name}: limited range {joint.range}")
    if problems:
        return Outcome("fail", "; ".join(problems) + ".", evidence, {"problems": problems})
    return Outcome("pass", "Both wheel joints are unlimited hinges around local z.", evidence, {"problems": []})


@mj_check("mujoco.wheel_axis_base_y")
def wheel_axis_base_y(rel: str, model: Model, params: dict[str, Any]) -> Outcome:
    """Each wheel's rotation axis, expressed in the base frame, is parallel to base y."""
    base, left, right = _wheels(model, params)
    problems, evidence, axes = [], [], {}
    for body, name in ((left, "base_to_left_wheel"), (right, "base_to_right_wheel")):
        joint = _wheel_joint(model, body, name)
        if body is None or joint is None:
            problems.append(f"{name}: wheel/joint missing")
            continue
        _pos, quat = pose_in(model, body, base)
        axis = qrot(quat, joint.axis)
        axes[body] = [round(a, 4) for a in axis]
        evidence.append(ev(rel, model.bodies[body].line or None, f"{body}: joint axis in {base} frame = {axes[body]}"))
        if not _parallel(axis, (0.0, 1.0, 0.0)):
            problems.append(f"{body}: axis {axes[body]} not along base y")
    status = "fail" if problems else "pass"
    summary = "; ".join(problems) + "." if problems else "Wheel axes are coaxial with base y."
    return Outcome(status, summary, evidence, {"axes_in_base": axes})


@mj_check("mujoco.caster_joints")
def caster_joints(rel: str, model: Model, params: dict[str, Any]) -> Outcome:
    """caster_yaw / caster_roll are unlimited hinges and the robot has a free joint named my_robot."""
    problems, warnings, evidence = [], [], []
    for name in params.get("hinges", ["caster_yaw", "caster_roll"]):
        _b, joint = _joint_by_name(model, name)
        if joint is None:
            problems.append(f"{name} missing")
            continue
        evidence.append(_joint_line(rel, joint))
        if joint.type != "hinge" or joint.limited:
            problems.append(f"{name} is {joint.type}{' (limited)' if joint.limited else ''}")
    free_name = params.get("free", "my_robot")
    frees = [(b, j) for b, j in model.all_joints() if j.type == "free"]
    if not frees:
        problems.append("no free joint")
    elif not any(j.name == free_name for _b, j in frees):
        warnings.append(f"free joint is named {frees[0][1].name!r}, not {free_name}")
    evidence += [_joint_line(rel, j) for _b, j in frees]
    details = {"problems": problems, "warnings": warnings}
    if problems:
        return Outcome("fail", "; ".join(problems + warnings) + ".", evidence, details)
    if warnings:
        return Outcome("warn", "; ".join(warnings) + ".", evidence, details)
    return Outcome("pass", "Caster hinges are unlimited and my_robot is a free joint.", evidence, details)


@mj_check("mujoco.parent_is")
def parent_is(rel: str, model: Model, params: dict[str, Any]) -> Outcome:
    """`child` is nested directly in `parent`."""
    child, _ = resolve(model, params["child"])
    parent, _ = resolve(model, params["parent"])
    if child is None or parent is None:
        return Outcome("fail", f"{params['child'].split('|')[0]} or {params['parent'].split('|')[0]} missing.",
                       [ev(rel)], {"bodies": model.order})
    actual = model.bodies[child].parent
    evidence = [ev(rel, model.bodies[child].line or None, f"{child} is inside {actual}")]
    ok = actual == parent
    return Outcome("pass" if ok else "fail", f"{child} is defined relative to {actual}"
                                             f"{'' if ok else f', expected {parent}'}.", evidence, {"parent": actual})


@mj_check("mujoco.children_of")
def children_of(rel: str, model: Model, params: dict[str, Any]) -> Outcome:
    """The listed links are direct children of the base body."""
    base, _ = resolve(model, params.get("parent", "base_body"))
    wrong, missing, evidence = [], [], []
    for spec in params["children"]:
        child, _ = resolve(model, spec)
        if child is None:
            missing.append(spec.split("|")[0])
            continue
        actual = model.bodies[child].parent
        evidence.append(ev(rel, model.bodies[child].line or None, f"{child} is inside {actual}"))
        if actual != base:
            wrong.append(f"{child} (in {actual})")
    details = {"wrong": wrong, "missing": missing}
    if wrong or base is None:
        return Outcome("fail", f"Not relative to {base}: {', '.join(wrong) or 'base missing'}.", evidence, details)
    if missing:
        return Outcome("warn", f"Relative to {base}, but missing: {', '.join(missing)}.", evidence, details)
    return Outcome("pass", f"All listed links are defined relative to {base}.", evidence, details)


def _bottoms(model: Model, params: dict[str, Any]) -> tuple[dict[str, float], str | None]:
    base, left, right = _wheels(model, params)
    caster, _ = resolve(model, params.get("caster", "caster_wheel"))
    out = {}
    for body in (left, right, caster):
        span = _body_span(model, body, base, 2) if body else None
        if span is not None and body is not None:
            out[body] = span[0]
    return out, caster


@mj_check("mujoco.support_height")
def support_height(rel: str, model: Model, params: dict[str, Any]) -> Outcome:
    """The passive wheel touches the same ground plane as the drive wheels (bottom z equal)."""
    bottoms, caster = _bottoms(model, params)
    tol = float(params.get("tolerance_m", 0.003))
    if caster not in bottoms or len(bottoms) < 3:
        return Outcome("fail", "Cannot compute wheel/caster bottoms (bodies or geoms missing).", [ev(rel)],
                       {"bottoms_z": bottoms})
    drive = [z for b, z in bottoms.items() if b != caster]
    diff = bottoms[caster] - sum(drive) / len(drive)
    evidence = [ev(rel, model.bodies[b].line or None, f"{b} bottom z = {z:.4f} m (base frame)") for b, z in bottoms.items()]
    ok = abs(diff) <= tol
    return Outcome("pass" if ok else "fail", f"Caster bottom is {round(diff * 1000, 1) + 0.0:+.1f} mm vs drive wheels "
                                             f"(tolerance ±{tol * 1000:.0f} mm).", evidence,
                   {"bottoms_z": {k: round(v, 5) for k, v in bottoms.items()}, "difference_m": round(diff, 5)})


@mj_check("mujoco.footprint_level")
def footprint_level(rel: str, model: Model, params: dict[str, Any]) -> Outcome:
    """A body named *footprint* sits at the wheels' bottom level (skip when there is none)."""
    bottoms, caster = _bottoms(model, params)
    base, _l, _r = _wheels(model, params)
    foot = next((b for b in model.order if "footprint" in b.lower()), None)
    drive = [z for b, z in bottoms.items() if b != caster]
    if foot is None or not drive:
        return Outcome("skip", "No footprint body; wheel bottom z (base frame) = "
                               f"{(sum(drive) / len(drive)) if drive else float('nan'):.4f} m.", [ev(rel)],
                       {"bottoms_z": bottoms})
    pos, _q = pose_in(model, foot, base)
    diff = pos[2] - sum(drive) / len(drive)
    ok = abs(diff) <= float(params.get("tolerance_m", 0.003))
    return Outcome("pass" if ok else "fail", f"Footprint '{foot}' is {diff * 1000:+.1f} mm from the wheel bottoms.",
                   [ev(rel, model.bodies[foot].line or None, f"{foot} z = {pos[2]:.4f}")], {"difference_m": diff})


@mj_check("mujoco.wheel_markers")
def wheel_markers(rel: str, model: Model, params: dict[str, Any]) -> Outcome:
    """Each drive wheel has a second visible geom (a marker to see it spin)."""
    _base, left, right = _wheels(model, params)
    with_marker, evidence = [], []
    for wheel in (left, right):
        if wheel is None:
            continue
        geoms = [g for g in model.bodies[wheel].geoms if g.visible and g.size and g.size[0] > HELPER_SIZE]
        evidence.append(ev(rel, model.bodies[wheel].line or None, f"{wheel}: {len(geoms)} visible geom(s)"))
        if len(geoms) >= 2:
            with_marker.append(wheel)
    status = "pass" if len(with_marker) == 2 else "warn" if with_marker else "fail"
    return Outcome(status, f"Markers on {len(with_marker)} of 2 wheels.", evidence, {"with_marker": with_marker})


@mj_check("mujoco.xml_stats")
def xml_stats(rel: str, model: Model, params: dict[str, Any]) -> Outcome:
    """Facts to help judge XML cleanliness (always informational)."""
    helpers = [(b, g.line) for b in model.order for g in model.bodies[b].geoms
               if g.type == "box" and any(0 < s < HELPER_SIZE for s in g.size)]
    unnamed = sum(1 for b in model.order if b.startswith("<unnamed"))
    details = {"lines": model.lines, "comments": model.comments, "bodies": len(model.order),
               "helper_boxes": len(helpers), "unnamed_bodies": unnamed, "warnings": model.warnings}
    evidence = [ev(rel, line or None, f"alignment helper box left in {b}") for b, line in helpers]
    note = f"{model.lines} lines, {model.comments} comments, {len(model.order)} bodies"
    if helpers:
        note += f", {len(helpers)} alignment helper box(es) still present"
    return Outcome("pass", note + ".", evidence, details)

