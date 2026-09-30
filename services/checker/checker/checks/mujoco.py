"""MuJoCo MJCF geometry checks (tasks 3.1 / 3.2).

Conventions (documented in README): a geom is *visual* if its group is 0–2 (rendered by default);
a geom is *collision* if `contype | conaffinity != 0` after defaults (MuJoCo default is 1/1).
Link specs are `name|alt|*glob*` alternatives, matched case-insensitively.
"""

from __future__ import annotations

import fnmatch
import math
from typing import Any

from ..inertia import (declared_tensor, expected_tensor, primary_geom, relative_deviation,
                       sorted_diag_deviation, volume)
from ..mjcf import IDENTITY, Body, Geom, Model, Quat, Vec, qmul, qrot
from ..submission import Submission
from . import Outcome, ev, register

HELPER_SIZE = 0.0001  # the rubric's alignment helper boxes use a 0.00005 half-size


class _NoModel(Exception):
    pass


def _model(sub: Submission) -> tuple[str, Model]:
    rel, model = sub.main_mjcf()
    if rel is None or model is None or not model.bodies:
        raise _NoModel()
    return rel, model


def mj_check(kind: str) -> Any:
    """Register a check that needs the main MJCF model; missing model -> fail."""
    def wrap(fn: Any) -> Any:
        def run(sub: Submission, params: dict[str, Any]) -> Outcome:
            try:
                rel, model = _model(sub)
            except _NoModel:
                return Outcome("fail", "No MuJoCo MJCF (<mujoco> with bodies) found.", details={"mjcf": None})
            out = fn(rel, model, params)
            out.details.setdefault("mjcf", rel)
            if model.warnings and out.status == "fail":  # unsupported construct: never a confident fail
                out.status = "warn"
                out.summary += f" (uncertain: {model.warnings[0]})"
                out.details["model_warnings"] = model.warnings
            return out

        run.__doc__ = fn.__doc__
        return register(kind)(run)

    return wrap


def resolve(model: Model, spec: str) -> tuple[str | None, str]:
    """Resolve `name|alt|*glob*` to a body name. Returns (name, how) with how in exact/alt/tolerant/missing."""
    options = spec.split("|")
    if options[0] in model.bodies:
        return options[0], "exact"
    for opt in options[1:]:
        for name in model.order:
            if fnmatch.fnmatch(name.lower(), opt.lower()):
                return name, "alt"
    squash = options[0].replace("_", "").lower()
    for name in model.order:
        if name.replace("_", "").replace("-", "").lower() == squash:
            return name, "tolerant"
    return None, "missing"


def _joint_by_name(model: Model, name: str) -> tuple[str | None, Any]:
    for body, joint in model.all_joints():
        if joint.name == name:
            return body, joint
    return None, None


def pose_in(model: Model, body: str, ancestor: str | None) -> tuple[Vec, Quat]:
    """Pose of `body` expressed in `ancestor`'s frame (world if None or not an ancestor)."""
    pos: Vec = (0.0, 0.0, 0.0)
    quat: Quat = IDENTITY
    cur: Body | None = model.bodies.get(body)
    seen: set[str] = set()
    while cur is not None and cur.name != ancestor and cur.name not in seen:
        seen.add(str(cur.name))
        rotated = qrot(cur.quat, pos)
        pos = (cur.pos[0] + rotated[0], cur.pos[1] + rotated[1], cur.pos[2] + rotated[2])
        quat = qmul(cur.quat, quat)
        cur = model.bodies.get(cur.parent) if cur.parent else None
    return pos, quat


def _ev(rel: str, line: int, text: str) -> Any:
    return ev(rel, line or None, text)


@mj_check("mujoco.body_named")
def body_named(rel: str, model: Model, params: dict[str, Any]) -> Outcome:
    """A link (body) with the expected name exists."""
    name, how = resolve(model, params["name"])
    details = {"bodies": model.order, "resolved": name}
    if name is None:
        return Outcome("fail", f"No body named {params['name'].split('|')[0]}.", [ev(rel)], details)
    evidence = [_ev(rel, model.bodies[name].line, f'<body name="{name}">')]
    if how == "tolerant":
        return Outcome("warn", f"Body '{name}' is close to the expected name.", evidence, details)
    return Outcome("pass", f"Body '{name}' found.", evidence, details)


@mj_check("mujoco.joint_named")
def joint_named(rel: str, model: Model, params: dict[str, Any]) -> Outcome:
    """A joint with the expected name exists."""
    body, joint = _joint_by_name(model, params["name"])
    names = [j.name for _, j in model.all_joints()]
    if joint is None:
        return Outcome("fail", f"No joint named {params['name']} (found: {', '.join(map(str, names))}).",
                       [ev(rel)], {"joints": names})
    return Outcome("pass", f"Joint {params['name']} found in body {body}.",
                   [_ev(rel, joint.line, f'<joint name="{joint.name}" type="{joint.type}">')], {"joints": names})


def _wheel(model: Model, spec: str, joint_name: str | None) -> str | None:
    name, _ = resolve(model, spec)
    if name is None and joint_name:
        name, _ = _joint_by_name(model, joint_name)
    return name


def _wheels(model: Model, params: dict[str, Any]) -> tuple[str | None, str | None, str | None]:
    base, _ = resolve(model, params.get("base", "base_body"))
    left = _wheel(model, params.get("left", "left_wheel"), params.get("left_joint", "base_to_left_wheel"))
    right = _wheel(model, params.get("right", "right_wheel"), params.get("right_joint", "base_to_right_wheel"))
    return base, left, right


def _within(value: float, want: float, tol: float) -> bool:
    return abs(value - want) <= tol * want


@mj_check("mujoco.wheel_spacing")
def wheel_spacing(rel: str, model: Model, params: dict[str, Any]) -> Outcome:
    """Distance between the wheel bodies along the base y axis."""
    base, left, right = _wheels(model, params)
    want, tol = float(params["expected"]), float(params.get("tolerance", 0.02))
    if not (left and right):
        return Outcome("fail", "Left/right wheel bodies not found.", [ev(rel)], {"bodies": model.order})
    (pl, _), (pr, _) = pose_in(model, left, base), pose_in(model, right, base)
    spacing = abs(pl[1] - pr[1])
    evidence = [_ev(rel, model.bodies[b].line, f"{b} pos in {base}: {tuple(round(v, 4) for v in p)}")
                for b, p in ((left, pl), (right, pr))]
    details = {"spacing_m": round(spacing, 5), "expected_m": want, "tolerance": tol}
    ok = _within(spacing, want, tol)
    return Outcome("pass" if ok else "fail",
                   f"Wheel spacing {spacing:.4f} m (expected {want} m ±{tol:.0%}).", evidence, details)


def _largest(body: Body, gtype: str) -> Geom | None:
    geoms = [g for g in body.geoms if g.type == gtype and g.size]
    return max(geoms, key=lambda g: g.size[0]) if geoms else None


@mj_check("mujoco.wheel_diameter")
def wheel_diameter(rel: str, model: Model, params: dict[str, Any]) -> Outcome:
    """Wheel cylinder radius × 2 for both wheels."""
    _base, left, right = _wheels(model, params)
    want, tol = float(params["expected"]), float(params.get("tolerance", 0.02))
    found, evidence, bad = {}, [], []
    for wheel in (left, right):
        geom = _largest(model.bodies[wheel], "cylinder") if wheel else None
        if wheel is None or geom is None:
            bad.append(str(wheel))
            continue
        found[wheel] = round(2 * geom.size[0], 5)
        evidence.append(_ev(rel, geom.line, f"{wheel}: cylinder radius {geom.size[0]} -> Ø {2 * geom.size[0]:.4f} m"))
        if not _within(2 * geom.size[0], want, tol):
            bad.append(wheel)
    details = {"diameters_m": found, "expected_m": want}
    if bad:
        return Outcome("fail", f"Wheel diameter wrong or missing for {', '.join(bad)} (expected {want} m).",
                       evidence, details)
    return Outcome("pass", f"Wheel diameters {sorted(set(found.values()))} m (expected {want} m).",
                   evidence, details)


def extent_along(geom: Geom, quat: Quat, axis: int) -> float | None:
    """Half-extent of a primitive geom along a base axis, geom orientation composed with `quat`."""
    q = qmul(quat, geom.quat)
    # Project local axes onto the base axis: component of each rotated local axis.
    comps = [abs(qrot(q, e)[axis]) for e in ((1.0, 0.0, 0.0), (0.0, 1.0, 0.0), (0.0, 0.0, 1.0))]
    s = geom.size
    if geom.type == "sphere" and s:
        return s[0]
    if geom.type == "box" and len(s) >= 3:
        return sum(c * h for c, h in zip(comps, s))
    if geom.type in ("cylinder", "capsule") and len(s) >= 2:
        cap = s[0] if geom.type == "capsule" else 0.0
        return comps[2] * (s[1] + cap) + math.sqrt(max(0.0, 1 - comps[2] ** 2)) * s[0]
    if geom.type == "ellipsoid" and len(s) >= 3:
        return math.sqrt(sum((c * h) ** 2 for c, h in zip(comps, s)))
    return None


def _body_span(model: Model, body: str, base: str | None, axis: int) -> tuple[float, float] | None:
    pos, quat = pose_in(model, body, base)
    geom = primary_geom([g for g in model.bodies[body].geoms if g.size and g.size[0] > HELPER_SIZE])
    if geom is None:
        return None
    ext = extent_along(geom, quat, axis)
    if ext is None:
        return None
    centre = pos[axis] + qrot(quat, geom.pos)[axis]
    return centre - ext, centre + ext


@mj_check("mujoco.caster_clearance")
def caster_clearance(rel: str, model: Model, params: dict[str, Any]) -> Outcome:
    """The passive wheel fits between the drive wheels (does not overlap them along base y)."""
    base, left, right = _wheels(model, params)
    caster, _ = resolve(model, params.get("caster", "caster_wheel"))
    if not (caster and left and right):
        return Outcome("fail", "Caster or drive wheels not found.", [ev(rel)], {"bodies": model.order})
    spans = {b: _body_span(model, b, base, 1) for b in (caster, left, right)}
    if any(v is None for v in spans.values()):
        return Outcome("warn", "Could not compute wheel extents (unsupported geom).", [ev(rel)], {})
    c, l, r = spans[caster], spans[left], spans[right]
    inner_low, inner_high = min(l[1], r[1]), max(l[0], r[0])  # inner edges of the two wheels
    lo, hi = min(inner_low, inner_high), max(inner_low, inner_high)
    ok = lo < c[0] and c[1] < hi
    details = {"caster_y_span": [round(v, 4) for v in c], "free_gap_y": [round(lo, 4), round(hi, 4)]}
    evidence = [_ev(rel, model.bodies[caster].line, f"caster width {c[1] - c[0]:.4f} m")]
    return Outcome("pass" if ok else "fail",
                   f"Caster spans y {c[0]:.3f}..{c[1]:.3f} m, free gap between wheels {lo:.3f}..{hi:.3f} m.",
                   evidence, details)


def _geom_dims(geom: Geom) -> list[float]:
    s = geom.size
    if geom.type == "box" and len(s) >= 3:
        return [2 * v for v in s[:3]]
    if geom.type == "sphere" and s:
        return [2 * s[0]] * 3
    if geom.type == "cylinder" and len(s) >= 2:
        return [2 * s[0], 2 * s[0], 2 * s[1]]
    if geom.type == "capsule" and len(s) >= 2:
        return [2 * s[0], 2 * s[0], 2 * s[1] + 2 * s[0]]
    if geom.type == "ellipsoid" and len(s) >= 3:
        return [2 * v for v in s[:3]]
    return []


@mj_check("mujoco.head_size")
def head_size(rel: str, model: Model, params: dict[str, Any]) -> Outcome:
    """Every dimension of the head geom(s) lies within [min, max] metres."""
    head, _ = resolve(model, params.get("name", "head|*head*"))
    lo, hi = float(params.get("min", 0.02)), float(params.get("max", 0.04))
    if head is None:
        return Outcome("fail", "No head body found.", [ev(rel)], {"bodies": model.order})
    geoms = [g for g in model.bodies[head].geoms if _geom_dims(g)]
    if not geoms:
        return Outcome("warn", f"Head body '{head}' has no primitive geom to measure.", [ev(rel)], {})
    dims = [round(d, 5) for g in geoms for d in _geom_dims(g)]
    ok = all(lo - 1e-9 <= d <= hi + 1e-9 for d in dims)
    evidence = [_ev(rel, g.line, f"{g.type} size {g.size} -> dims {[round(d, 4) for d in _geom_dims(g)]} m")
                for g in geoms]
    return Outcome("pass" if ok else "fail", f"Head '{head}' dimensions {sorted(set(dims))} m "
                                             f"({'within' if ok else 'outside'} {lo}–{hi} m).",
                   evidence, {"dims_m": dims, "head": head})


def _links(model: Model, params: dict[str, Any]) -> list[tuple[str, str | None]]:
    """(spec label, resolved body) for the configured links, or every body when none configured."""
    specs = params.get("links")
    if not specs:
        return [(name, name) for name in model.order]
    return [(spec.split("|")[0], resolve(model, spec)[0]) for spec in specs]


def _count_outcome(label: str, missing: list[str], total: int, evidence: list[Any], extra: dict[str, Any]) -> Outcome:
    details = {"missing": missing, "missing_count": len(missing), "links_checked": total, **extra}
    if not missing:
        return Outcome("pass", f"All {total} links have {label}.", evidence, details)
    status = "warn" if len(missing) <= 2 else "fail"
    return Outcome(status, f"{len(missing)} of {total} links lack {label}: {', '.join(missing)}.", evidence, details)


@mj_check("mujoco.visuals")
def visuals(rel: str, model: Model, params: dict[str, Any]) -> Outcome:
    """Each link has at least one visible geom (group 0–2)."""
    links = _links(model, params)
    missing = [label for label, body in links if body is None or not any(g.visible for g in model.bodies[body].geoms)]
    evidence = [_ev(rel, model.bodies[b].line, f"{b}: {len(model.bodies[b].geoms)} geom(s)") for _l, b in links if b]
    return _count_outcome("a visual geom", missing, len(links), evidence, {})


@mj_check("mujoco.collision_defined")
def collision_defined(rel: str, model: Model, params: dict[str, Any]) -> Outcome:
    """Each link has a collision geom (contype|conaffinity != 0)."""
    links = _links(model, params)
    missing = [label for label, body in links if body is None or not any(g.collides for g in model.bodies[body].geoms)]
    evidence = [_ev(rel, model.bodies[b].line, f"{b}: collision geoms "
                                               f"{sum(g.collides for g in model.bodies[b].geoms)}") for _l, b in links if b]
    return _count_outcome("a collision geom", missing, len(links), evidence, {})


@mj_check("mujoco.inertial_defined")
def inertial_defined(rel: str, model: Model, params: dict[str, Any]) -> Outcome:
    """Each link declares a mass (inertial or geom mass) or an inertia (diaginertia/fullinertia)."""
    field_name = params.get("field", "mass")
    links = _links(model, params)
    missing, evidence = [], []
    for label, body in links:
        b = model.bodies.get(body) if body else None
        inertial = b.inertial if b else None
        if field_name == "mass":
            ok = b is not None and ((inertial is not None and inertial.mass is not None)
                                    or any(g.mass is not None for g in b.geoms))
        else:
            ok = inertial is not None and declared_tensor(inertial) is not None
        if not ok:
            missing.append(label)
        elif inertial is not None:
            evidence.append(_ev(rel, inertial.line, f"{body}: mass={inertial.mass} "
                                                    f"diag={inertial.diaginertia} full={inertial.fullinertia}"))
    return _count_outcome("a mass" if field_name == "mass" else "an inertia matrix", missing, len(links), evidence, {})


def _mass_verdict(body: Body, label: str, params: dict[str, Any]) -> tuple[bool | None, str]:
    inertial = body.inertial
    mass = inertial.mass if inertial else None
    if mass is None and any(g.mass is not None for g in body.geoms):
        mass = sum(g.mass or 0.0 for g in body.geoms)
    if mass is None:
        return False, f"{label}: no mass"
    expected = (params.get("expected_masses") or {}).get(label)
    if expected is not None:
        ok = _within(mass, float(expected), float(params.get("tolerance", 0.05)))
        return ok, f"{label}: {mass} kg vs expected {expected} kg"
    geom = primary_geom([g for g in body.geoms if g.size and g.size[0] > HELPER_SIZE])
    vol = volume(geom) if geom else None
    if not vol:
        return None, f"{label}: {mass} kg (no primitive geom to judge density)"
    density = mass / vol
    lo, hi = params.get("density_range", [50.0, 20000.0])
    return lo <= density <= hi, f"{label}: {mass} kg, density {density:.0f} kg/m³"


def _inertia_verdict(body: Body, label: str, params: dict[str, Any]) -> tuple[bool | None, str]:
    inertial = body.inertial
    declared = declared_tensor(inertial) if inertial else None
    if inertial is None or declared is None or inertial.mass is None:
        return False, f"{label}: no inertia/mass"
    geom = primary_geom([g for g in body.geoms if g.size and g.size[0] > HELPER_SIZE])
    expected = expected_tensor(geom, inertial.mass, inertial.quat) if geom else None
    if expected is None:
        return None, f"{label}: cannot compute expected inertia"
    dev = relative_deviation(declared, expected)
    tol = float(params.get("tolerance", 0.10))
    exp_diag = [f"{expected[i][i]:.3g}" for i in range(3)]
    if dev <= tol:
        return True, f"{label}: matches {geom.type} (dev {dev:.0%})"
    if sorted_diag_deviation(declared, expected) <= tol:
        return True, f"{label}: matches {geom.type} up to axis order (dev {dev:.0%})"
    return False, f"{label}: declared diag {[declared[i][i] for i in range(3)]} vs expected {exp_diag} (dev {dev:.0%})"


def _mistakes(rel: str, model: Model, params: dict[str, Any], judge: Any, what: str) -> Outcome:
    links = _links(model, params)
    mistakes, unsure, notes = [], [], []
    for label, body in links:
        if body is None:
            mistakes.append(label)
            notes.append(f"{label}: link missing")
            continue
        ok, note = judge(model.bodies[body], label, params)
        notes.append(note)
        (unsure if ok is None else mistakes if not ok else []).append(label)
    evidence = [ev(rel, None, n) for n in notes]
    details = {"mistakes": mistakes, "mistake_count": len(mistakes), "uncertain": unsure, "notes": notes}
    status = "pass" if not mistakes and not unsure else "warn" if not mistakes else "fail"
    return Outcome(status, f"{what}: {len(mistakes)} mistake(s) in {len(links)} links"
                           + (f", {len(unsure)} uncertain." if unsure else "."), evidence, details)


@mj_check("mujoco.mass_correct")
def mass_correct(rel: str, model: Model, params: dict[str, Any]) -> Outcome:
    """Mass per link vs configured expectations, else plausibility by density of its main geom."""
    return _mistakes(rel, model, params, _mass_verdict, "Mass")


@mj_check("mujoco.inertia_correct")
def inertia_correct(rel: str, model: Model, params: dict[str, Any]) -> Outcome:
    """Declared inertia vs solid box/cylinder/sphere of the link's main geom and its mass."""
    return _mistakes(rel, model, params, _inertia_verdict, "Inertia")


from . import mujoco_joints  # noqa: E402,F401  (registers the joint/tree checks)
