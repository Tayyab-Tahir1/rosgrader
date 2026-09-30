"""Expected inertia of primitive geoms and comparison with a declared `<inertial>`."""

from __future__ import annotations

import math

from .mjcf import Geom, Inertial, Quat, rotation_matrix

Matrix = list[list[float]]


def volume(geom: Geom) -> float | None:
    s = geom.size
    if geom.type == "box" and len(s) >= 3:
        return 8 * s[0] * s[1] * s[2]
    if geom.type == "sphere" and s:
        return 4 / 3 * math.pi * s[0] ** 3
    if geom.type == "cylinder" and len(s) >= 2:
        return math.pi * s[0] ** 2 * 2 * s[1]
    if geom.type == "capsule" and len(s) >= 2:
        return math.pi * s[0] ** 2 * 2 * s[1] + 4 / 3 * math.pi * s[0] ** 3
    if geom.type == "ellipsoid" and len(s) >= 3:
        return 4 / 3 * math.pi * s[0] * s[1] * s[2]
    return None


def local_diag(geom: Geom, mass: float) -> tuple[float, float, float] | None:
    """Principal moments in the geom frame (solid primitives, MuJoCo half-size conventions)."""
    s = geom.size
    if geom.type == "box" and len(s) >= 3:
        x, y, z = (2 * v for v in s[:3])
        return (mass / 12 * (y * y + z * z), mass / 12 * (x * x + z * z), mass / 12 * (x * x + y * y))
    if geom.type == "sphere" and s:
        i = 2 / 5 * mass * s[0] ** 2
        return (i, i, i)
    if geom.type == "cylinder" and len(s) >= 2:
        r, h = s[0], 2 * s[1]
        side = mass / 12 * (3 * r * r + h * h)
        return (side, side, mass / 2 * r * r)
    if geom.type == "ellipsoid" and len(s) >= 3:
        a, b, c = s[:3]
        return (mass / 5 * (b * b + c * c), mass / 5 * (a * a + c * c), mass / 5 * (a * a + b * b))
    return None


def _rotate(diag: tuple[float, float, float], quat: Quat) -> Matrix:
    r = rotation_matrix(quat)
    return [[sum(r[i][k] * diag[k] * r[j][k] for k in range(3)) for j in range(3)] for i in range(3)]


def _to_frame(tensor: Matrix, quat: Quat) -> Matrix:
    """Express a body-frame tensor in a frame rotated by `quat` (R^T I R)."""
    r = rotation_matrix(quat)
    return [[sum(r[k][i] * tensor[k][l] * r[l][j] for k in range(3) for l in range(3)) for j in range(3)]
            for i in range(3)]


def primary_geom(geoms: list[Geom]) -> Geom | None:
    sized = [(volume(g), g) for g in geoms]
    sized = [(v, g) for v, g in sized if v is not None and v > 0]
    return max(sized, key=lambda item: item[0])[1] if sized else None


def expected_tensor(geom: Geom, mass: float, inertial_quat: Quat) -> Matrix | None:
    diag = local_diag(geom, mass)
    if diag is None:
        return None
    return _to_frame(_rotate(diag, geom.quat), inertial_quat)


def declared_tensor(inertial: Inertial) -> Matrix | None:
    if inertial.fullinertia and len(inertial.fullinertia) == 6:
        xx, yy, zz, xy, xz, yz = inertial.fullinertia
        return [[xx, xy, xz], [xy, yy, yz], [xz, yz, zz]]
    if inertial.diaginertia and len(inertial.diaginertia) == 3:
        d = inertial.diaginertia
        return [[d[0], 0.0, 0.0], [0.0, d[1], 0.0], [0.0, 0.0, d[2]]]
    return None


def relative_deviation(declared: Matrix, expected: Matrix) -> float:
    """Max relative deviation over the diagonal (off-diagonals compared against the largest moment)."""
    scale = max(abs(expected[i][i]) for i in range(3)) or 1.0
    worst = 0.0
    for i in range(3):
        for j in range(3):
            ref = abs(expected[i][j]) if i == j else scale
            dev = abs(declared[i][j] - expected[i][j]) / (ref or scale)
            worst = max(worst, dev)
    return worst


def sorted_diag_deviation(declared: Matrix, expected: Matrix) -> float:
    """Deviation ignoring axis order (student used a different but consistent frame)."""
    a = sorted(declared[i][i] for i in range(3))
    b = sorted(expected[i][i] for i in range(3))
    return max(abs(x - y) / (abs(y) or 1.0) for x, y in zip(a, b))
