"""Minimal MuJoCo MJCF model reader (defusedxml) with frame math for static geometry checks.

Supported: bodies/joints/freejoint/geoms/inertial, `<default>` classes (nested, `class`/`childclass`),
`<compiler angle eulerseq>`, orientations quat / euler / axisangle / zaxis / xyaxes, geom `fromto`.
Not supported (reported as unknown): `<include>`, meshes' real extents, `<frame>` elements.
"""

from __future__ import annotations

import math
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from typing import Callable

import defusedxml.ElementTree as SafeET

from .xmltext import strip_xml_comments

Vec = tuple[float, float, float]
Quat = tuple[float, float, float, float]
Pose = tuple[Vec, Quat]
MAX_DEPTH = 64
ORIGIN: Vec = (0.0, 0.0, 0.0)
IDENTITY: Quat = (1.0, 0.0, 0.0, 0.0)
GEOM_DEFAULTS = {"type": "sphere", "contype": "1", "conaffinity": "1", "group": "0"}
JOINT_DEFAULTS = {"type": "hinge", "axis": "0 0 1"}


@dataclass
class Geom:
    name: str | None
    type: str
    size: list[float]
    pos: Vec
    quat: Quat
    contype: int
    conaffinity: int
    group: int
    mass: float | None
    rgba: str | None
    line: int
    fromto: list[float] | None = None

    @property
    def collides(self) -> bool:
        return (self.contype | self.conaffinity) != 0

    @property
    def visible(self) -> bool:
        return self.group <= 2


@dataclass
class Joint:
    name: str | None
    type: str
    axis: Vec
    limited: bool
    range: list[float] | None
    line: int


@dataclass
class Inertial:
    mass: float | None
    diaginertia: list[float] | None
    fullinertia: list[float] | None
    pos: Vec
    quat: Quat
    line: int


@dataclass
class Body:
    name: str | None
    parent: str | None
    pos: Vec
    quat: Quat
    line: int
    joints: list[Joint] = field(default_factory=list)
    geoms: list[Geom] = field(default_factory=list)
    inertial: Inertial | None = None
    children: list[str] = field(default_factory=list)


@dataclass
class Model:
    path: str
    model_name: str | None
    bodies: dict[str, Body]
    order: list[str]
    lines: int
    comments: int
    warnings: list[str] = field(default_factory=list)

    def parent_chain(self, name: str) -> list[str]:
        chain = []
        cur = self.bodies.get(name)
        while cur is not None and cur.parent is not None and cur.parent not in chain:
            chain.append(cur.parent)
            cur = self.bodies.get(cur.parent)
        return chain

    def all_joints(self) -> list[tuple[str, Joint]]:
        return [(b, j) for b in self.order for j in self.bodies[b].joints]


# ---------- quaternion math ----------

def qmul(a: Quat, b: Quat) -> Quat:
    aw, ax, ay, az = a
    bw, bx, by, bz = b
    return (aw * bw - ax * bx - ay * by - az * bz, aw * bx + ax * bw + ay * bz - az * by,
            aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw)


def qnorm(q: Quat) -> Quat:
    n = math.sqrt(sum(c * c for c in q)) or 1.0
    return (q[0] / n, q[1] / n, q[2] / n, q[3] / n)


def qrot(q: Quat, v: Vec) -> Vec:
    w, x, y, z = q
    p = qmul(qmul(q, (0.0, *v)), (w, -x, -y, -z))
    return (p[1], p[2], p[3])


def axis_angle(axis: Vec, angle: float) -> Quat:
    n = math.sqrt(sum(c * c for c in axis)) or 1.0
    s = math.sin(angle / 2)
    return qnorm((math.cos(angle / 2), axis[0] / n * s, axis[1] / n * s, axis[2] / n * s))


def quat_between(a: Vec, b: Vec) -> Quat:
    """Shortest rotation taking unit vector a to b."""
    a, b = _unit(a), _unit(b)
    dot = max(-1.0, min(1.0, sum(x * y for x, y in zip(a, b))))
    if dot < -0.999999:
        ortho = (1.0, 0.0, 0.0) if abs(a[0]) < 0.9 else (0.0, 1.0, 0.0)
        return axis_angle(_cross(a, ortho), math.pi)
    cross = _cross(a, b)
    return qnorm((1.0 + dot, *cross))


def _cross(a: Vec, b: Vec) -> Vec:
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def _unit(v: Vec) -> Vec:
    n = math.sqrt(sum(c * c for c in v)) or 1.0
    return (v[0] / n, v[1] / n, v[2] / n)


def rotation_matrix(q: Quat) -> list[list[float]]:
    cols = [qrot(q, e) for e in ((1.0, 0.0, 0.0), (0.0, 1.0, 0.0), (0.0, 0.0, 1.0))]
    return [[cols[c][r] for c in range(3)] for r in range(3)]


# ---------- parsing ----------

def _floats(text: str | None) -> list[float]:
    if not text:
        return []
    try:
        values = [float(t) for t in text.split()[:12]]
    except ValueError:
        return []
    return values if all(math.isfinite(v) and abs(v) < 1e9 for v in values) else []


def _num(text: str | None, default: float) -> float:
    vals = _floats(text)
    return vals[0] if vals else default


def _vec(text: str | None, default: Vec = (0.0, 0.0, 0.0)) -> Vec:
    vals = _floats(text)
    return (vals[0], vals[1], vals[2]) if len(vals) >= 3 else default


@dataclass
class _Compiler:
    degrees: bool = True
    eulerseq: str = "xyz"


def orientation(attrs: dict[str, str], comp: _Compiler) -> Quat:
    if "quat" in attrs and len(_floats(attrs["quat"])) == 4:
        q = _floats(attrs["quat"])
        return qnorm((q[0], q[1], q[2], q[3]))
    scale = math.pi / 180.0 if comp.degrees else 1.0
    if "axisangle" in attrs and len(_floats(attrs["axisangle"])) == 4:
        x, y, z, a = _floats(attrs["axisangle"])
        return axis_angle((x, y, z), a * scale)
    if "euler" in attrs and len(_floats(attrs["euler"])) == 3:
        return _euler(_floats(attrs["euler"]), comp.eulerseq, scale)
    if "zaxis" in attrs and len(_floats(attrs["zaxis"])) == 3:
        return quat_between((0.0, 0.0, 1.0), _vec(attrs["zaxis"]))
    if "xyaxes" in attrs and len(_floats(attrs["xyaxes"])) == 6:
        return _from_xyaxes(_floats(attrs["xyaxes"]))
    return IDENTITY


def _euler(angles: list[float], seq: str, scale: float) -> Quat:
    q = IDENTITY
    basis = {"x": (1.0, 0.0, 0.0), "y": (0.0, 1.0, 0.0), "z": (0.0, 0.0, 1.0)}
    for axis_char, angle in zip(seq, angles):
        step = axis_angle(basis[axis_char.lower()], angle * scale)
        q = qmul(q, step) if axis_char.islower() else qmul(step, q)  # lower = intrinsic (moving axes)
    return qnorm(q)


def _from_xyaxes(v: list[float]) -> Quat:
    x = _unit((v[0], v[1], v[2]))
    y_raw = (v[3], v[4], v[5])
    dot = sum(a * b for a, b in zip(x, y_raw))
    y = _unit((y_raw[0] - dot * x[0], y_raw[1] - dot * x[1], y_raw[2] - dot * x[2]))
    z = _cross(x, y)
    m = [[x[0], y[0], z[0]], [x[1], y[1], z[1]], [x[2], y[2], z[2]]]
    tr = m[0][0] + m[1][1] + m[2][2]
    if tr > 0:
        s = math.sqrt(tr + 1.0) * 2
        return qnorm((0.25 * s, (m[2][1] - m[1][2]) / s, (m[0][2] - m[2][0]) / s, (m[1][0] - m[0][1]) / s))
    i = max(range(3), key=lambda k: m[k][k])
    j, k = (i + 1) % 3, (i + 2) % 3
    s = math.sqrt(1.0 + m[i][i] - m[j][j] - m[k][k]) * 2
    q = [0.0, 0.0, 0.0, 0.0]
    q[0] = (m[k][j] - m[j][k]) / s
    q[i + 1], q[j + 1], q[k + 1] = 0.25 * s, (m[j][i] + m[i][j]) / s, (m[k][i] + m[i][k]) / s
    return qnorm((q[0], q[1], q[2], q[3]))


def _collect_defaults(el: ET.Element, parent: dict[str, dict[str, str]], out: dict) -> None:
    """Flatten nested `<default class=...>` into {class: {tag: attrs}} with inheritance."""
    name = el.get("class", "main")
    merged = {tag: dict(attrs) for tag, attrs in parent.items()}
    for child in el:
        if child.tag != "default":
            merged.setdefault(child.tag, {}).update(child.attrib)
    out[name] = merged
    for child in el:
        if child.tag == "default":
            _collect_defaults(child, merged, out)


class _Parser:
    def __init__(self, path: str, root: ET.Element, lines: dict[int, int]) -> None:
        self.path = path
        self.root = root
        self.lines = lines
        self.defaults: dict[str, dict[str, dict[str, str]]] = {}
        for el in root.findall("default"):
            _collect_defaults(el, {}, self.defaults)
        comp_el = root.find("compiler")
        comp = comp_el.attrib if comp_el is not None else {}
        self.comp = _Compiler(comp.get("angle", "degree") != "radian", comp.get("eulerseq", "xyz"))
        self.bodies: dict[str, Body] = {}
        self.order: list[str] = []
        self.warnings: list[str] = []
        self._anon = 0

    def line(self, el: ET.Element) -> int:
        return self.lines.get(id(el), 0)

    def attrs(self, el: ET.Element, tag: str, cls: str | None, base: dict[str, str]) -> dict[str, str]:
        cls_name = el.get("class") or cls or "main"
        merged = dict(base)
        merged.update(self.defaults.get("main", {}).get(tag, {}))
        merged.update(self.defaults.get(cls_name, {}).get(tag, {}))
        merged.update(el.attrib)
        return merged

    def geom(self, el: ET.Element, cls: str | None) -> Geom:
        a = self.attrs(el, "geom", cls, GEOM_DEFAULTS)
        fromto = _floats(a.get("fromto")) if "fromto" in a else None
        pos, quat = _vec(a.get("pos")), orientation(a, self.comp)
        size = _floats(a.get("size"))
        if fromto and len(fromto) == 6:
            p0, p1 = fromto[:3], fromto[3:]
            axis = (p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2])
            pos = ((p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2, (p0[2] + p1[2]) / 2)
            quat = quat_between((0.0, 0.0, 1.0), axis)
            size = [size[0] if size else 0.0, math.sqrt(sum(c * c for c in axis)) / 2]
        mass = _floats(a.get("mass"))
        return Geom(a.get("name"), a.get("type", "sphere"), size, pos, quat, int(_num(a.get("contype"), 1)),
                    int(_num(a.get("conaffinity"), 1)), int(_num(a.get("group"), 0)),
                    mass[0] if mass else None, a.get("rgba"), self.line(el), fromto)

    def joint(self, el: ET.Element, cls: str | None) -> Joint:
        if el.tag == "freejoint":
            return Joint(el.get("name"), "free", (0.0, 0.0, 1.0), False, None, self.line(el))
        a = self.attrs(el, "joint", cls, JOINT_DEFAULTS)
        rng = _floats(a.get("range"))
        limited_attr = a.get("limited", "auto")
        limited = limited_attr == "true" or (limited_attr == "auto" and len(rng) == 2 and rng[0] < rng[1])
        return Joint(a.get("name"), a.get("type", "hinge"), _vec(a.get("axis"), (0.0, 0.0, 1.0)), limited,
                     rng or None, self.line(el))

    def inertial(self, el: ET.Element) -> Inertial:
        a = el.attrib
        mass = _floats(a.get("mass"))
        return Inertial(mass[0] if mass else None, _floats(a.get("diaginertia")) or None,
                        _floats(a.get("fullinertia")) or None, _vec(a.get("pos")), orientation(a, self.comp),
                        self.line(el))

    def body(self, el: ET.Element, parent: str | None, cls: str | None, depth: int = 0,
             frame: Pose = (ORIGIN, IDENTITY)) -> None:
        if depth > MAX_DEPTH:
            self.warnings.append(f"bodies nested deeper than {MAX_DEPTH} levels ignored")
            return
        name = el.get("name")
        if not name or name in self.bodies:
            self._anon += 1
            if name:
                self.warnings.append(f"duplicate body name {name!r} at line {self.line(el)}")
            name = f"<{'duplicate ' + name if name else 'unnamed body'} {self._anon}>"
        cls = el.get("childclass") or cls
        pos, quat = compose(frame, (_vec(el.get("pos")), orientation(el.attrib, self.comp)))
        body = Body(name, parent, pos, quat, self.line(el))
        self.bodies[name] = body
        self.order.append(name)
        if parent is not None:
            self.bodies[parent].children.append(name)
        self.children(el, body, cls, depth)

    def children(self, el: ET.Element, body: Body | None, cls: str | None, depth: int,
                 frame: Pose = (ORIGIN, IDENTITY)) -> None:
        """Body (or worldbody) contents; `<frame>` poses compose into the bodies and geoms they contain."""
        for child in el:
            if child.tag == "body":
                self.body(child, body.name if body else None, cls, depth + 1, frame)
            elif child.tag == "frame" and depth < MAX_DEPTH:
                inner = compose(frame, (_vec(child.get("pos")), orientation(child.attrib, self.comp)))
                self.children(child, body, child.get("childclass") or cls, depth + 1, inner)
            elif child.tag == "include":
                self.warnings.append(f"<include file={child.get('file')!r}> at line {self.line(child)} not followed")
            elif body is None:
                continue
            elif child.tag in ("joint", "freejoint"):
                body.joints.append(self.joint(child, cls))
            elif child.tag == "geom":
                geom = self.geom(child, cls)
                geom.pos, geom.quat = compose(frame, (geom.pos, geom.quat))
                body.geoms.append(geom)
            elif child.tag == "inertial":
                body.inertial = self.inertial(child)


def compose(outer: "Pose", inner: "Pose") -> "Pose":
    """Pose `inner` expressed in the frame `outer` -> pose in the parent of `outer`."""
    rotated = qrot(outer[1], inner[0])
    return ((outer[0][0] + rotated[0], outer[0][1] + rotated[1], outer[0][2] + rotated[2]),
            qnorm(qmul(outer[1], inner[1])))


Loader = Callable[[str], "str | None"]
MAX_INCLUDES = 20


def expand_includes(root: ET.Element, loader: Loader | None, warnings: list[str]) -> None:
    """Replace `<include file=...>` by the children of the included `<mujoco>` (path safety is the loader's)."""
    budget = [MAX_INCLUDES]

    def walk(el: ET.Element, depth: int) -> None:
        for idx, child in list(enumerate(el))[::-1]:
            if child.tag != "include":
                walk(child, depth)
                continue
            text = loader(child.get("file", "")) if loader and budget[0] > 0 and depth < 5 else None
            if text is None:
                continue  # stays in the tree -> reported as not followed
            budget[0] -= 1
            try:
                inc = SafeET.fromstring(text)
            except Exception:  # noqa: BLE001 - malformed or hostile XML
                warnings.append(f"included file {child.get('file')!r} could not be parsed")
                continue
            walk(inc, depth + 1)
            el.remove(child)
            for offset, grandchild in enumerate(list(inc)):
                el.insert(idx + offset, grandchild)

    walk(root, 0)


def _annotate_lines(text: str, root: ET.Element) -> dict[int, int]:
    """ElementTree has no line numbers; approximate by locating each start tag in document order.

    Comments are blanked first (newlines kept) and newlines are counted incrementally: linear time.
    """
    text = strip_xml_comments(text, keep_newlines=True)
    lines: dict[int, int] = {}
    pos, line = 0, 1
    for el in root.iter():
        idx = text.find(f"<{el.tag}", pos)
        if idx >= 0:
            line += text.count("\n", pos, idx)
            lines[id(el)] = line
            pos = idx + 1
    return lines


def parse_mjcf(path: str, text: str, loader: Loader | None = None) -> Model | None:
    """Return the model, or None if the file is not MJCF (or cannot be parsed safely)."""
    try:
        root = SafeET.fromstring(text)
    except Exception:  # noqa: BLE001 - malformed or hostile XML
        return None
    if root.tag != "mujoco":
        return None
    lines = _annotate_lines(text, root)
    warnings: list[str] = []
    expand_includes(root, loader, warnings)
    parser = _Parser(path, root, lines)
    parser.warnings += warnings
    try:
        for world in root.findall("worldbody"):
            parser.children(world, None, None, 0)
    except (ValueError, OverflowError, RecursionError):
        return None
    return Model(path, root.get("model"), parser.bodies, parser.order, text.count("\n") + 1,
                 text.count("<!--"), parser.warnings)
