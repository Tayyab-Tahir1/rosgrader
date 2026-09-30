"""Generate the synthetic submission fixtures (deterministic, no real student data).

    python3 fixtures/submissions/build_fixtures.py

Writes fixtures/submissions/<task>/<variant>.zip, fixtures/submissions/hostile/*, and
fixtures/peers/task-2/*.zip. Archives use a fixed timestamp so re-running produces identical bytes.
"""

from __future__ import annotations

import io
import stat
import struct
import sys
import tarfile
import zipfile
import zlib
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from fixture_sources import (CODE, PARAM_TOPIC_WALKER, PKG, SLEEP_LOOP_WALKER, calculator_source,  # noqa: E402
                             mjcf, package_xml, setup_cfg, setup_py, star_import, walker_source)
from peer_sources import PEERS, TEMPLATE_NODE  # noqa: E402

PEERS_DIR = HERE.parent / "peers"
STAMP = (2026, 9, 1, 12, 0, 0)
Tree = dict[str, bytes]


def png(width: int, height: int, rgb: tuple[int, int, int]) -> bytes:
    """A tiny valid solid-colour PNG."""
    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    raw = b"".join(b"\x00" + bytes(rgb) * width for _ in range(height))
    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")


def write_zip(path: Path, tree: Tree) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as zf:
        for name in sorted(tree):
            info = zipfile.ZipInfo(name, STAMP)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = (stat.S_IFREG | 0o644) << 16
            zf.writestr(info, tree[name])


def python_package(name: str, scripts: dict[str, str], extra: Tree | None = None,
                   deps: tuple[str, ...] = ("rclpy", "geometry_msgs", "std_msgs"),
                   data_dirs: tuple[str, ...] = ()) -> Tree:
    tree: Tree = {
        f"{name}/package.xml": package_xml(name, list(deps)).encode(),
        f"{name}/setup.py": setup_py(name, [s.removesuffix(".py") for s in scripts], list(data_dirs)).encode(),
        f"{name}/setup.cfg": setup_cfg(name).encode(),
        f"{name}/resource/{name}": b"",
        f"{name}/{name}/__init__.py": b"",
    }
    for script, source in scripts.items():
        tree[f"{name}/{name}/{script}"] = source.encode()
    tree.update(extra or {})
    return tree


# --------------------------------------------------------------------------- task 1

def task1() -> dict[str, Tree]:
    good = python_package(PKG, {"talker.py": TEMPLATE_NODE}, deps=("rclpy", "std_msgs"),
                          extra={f"{PKG}/screenshot_task1.png": png(80, 50, (20, 20, 20))})
    no_shot = {k: v for k, v in good.items() if not k.endswith(".png")}
    return {"good": good, "no-screenshot": no_shot}


# --------------------------------------------------------------------------- task 2

def task2_tree(walker: str | None = None, calculator: str | None = None, name: str = PKG,
               bonus: bool = False, extra: Tree | None = None) -> Tree:
    scripts = {"random_walker.py": walker if walker is not None else walker_source()}
    if calculator != "":
        scripts["position_calculator.py"] = calculator or calculator_source(bonus)
    shots = {f"{name}/data/rqt_graph_screenshot_task3_part1.png": png(64, 40, (240, 240, 240)),
             f"{name}/data/terminals_screenshot_task3_part1.png": png(64, 40, (10, 10, 10))}
    if bonus:
        shots[f"{name}/data/bonus_screenshot_task3_part1.png"] = png(64, 40, (60, 120, 200))
    deps = ("rclpy", "geometry_msgs", "std_msgs") + (("visualization_msgs",) if bonus else ())
    return python_package(name, scripts, extra={**shots, **(extra or {})}, deps=deps, data_dirs=("data",))


def task2() -> dict[str, Tree]:
    build_junk = {"build/ias0220_912345/colcon_build.rc": b"0\n", "install/setup.bash": b"# generated\n",
                  "log/latest_build/events.log": b"[0.0] build\n", f"{PKG}/.DS_Store": b"\x00\x00\x00\x01Bud1"}
    bad_name = "random_walker_pkg"
    return {
        "good": task2_tree(),
        "wrong-topic": task2_tree(walker=walker_source(topic="/speed")),
        "wrong-rate": task2_tree(walker=walker_source(period="1.0")),
        "missing-position-calculator": task2_tree(calculator=""),
        "extra-build-dir": task2_tree(extra=build_junk),
        "bad-package-name": task2_tree(name=bad_name),
        "bonus": task2_tree(bonus=True),
        "param-topic": task2_tree(walker=walker_source(template=PARAM_TOPIC_WALKER)),
        "sleep-loop": task2_tree(walker=walker_source(template=SLEEP_LOOP_WALKER)),
        "star-import": task2_tree(walker=star_import(walker_source()), calculator=star_import(calculator_source())),
    }


# --------------------------------------------------------------------------- tasks 3.1 / 3.2

def frame_and_include(xml: str) -> tuple[str, str]:
    """Move the wheels into an included file and wrap the head in a <frame> (same geometry)."""
    start = xml.index('      <body name="left_wheel"')
    end = xml.index('      <body name="caster_swivel"')
    wheels = xml[start:end]
    main = xml[:start] + '      <include file="parts/wheels.xml"/>\n\n' + xml[end:]
    main = main.replace('<body name="head" pos="0.1 0 0.035">', '<frame pos="0.1 0 0.02">\n'
                        '      <body name="head" pos="0 0 0.015">')
    head_end = main.index("</body>", main.index('<body name="head"')) + len("</body>")
    main = main[:head_end] + "\n      </frame>" + main[head_end:]
    return main, f"<mujoco>\n{wheels}</mujoco>\n"


def wheel_axis_on_joint(xml: str) -> str:
    """Unrotated wheel bodies, cylinder geoms rotated instead, joints about y (drives, but z is not coaxial)."""
    for side in ("left", "right"):
        xml = xml.replace(f'<body name="{side}_wheel" pos="0 {"" if side == "left" else "-"}0.175 0" euler="90 0 0">',
                          f'<body name="{side}_wheel" pos="0 {"" if side == "left" else "-"}0.175 0">')
        xml = xml.replace(f'<joint name="base_to_{side}_wheel" type="hinge" axis="0 0 1"/>',
                          f'<joint name="base_to_{side}_wheel" type="hinge" axis="0 1 0"/>')
        xml = xml.replace(f'<geom name="{side}_wheel_geom" type="cylinder"',
                          f'<geom name="{side}_wheel_geom" type="cylinder" euler="90 0 0"')
    return xml


def mujoco_package(xml_dir: str, xml: str, shots: list[str], extra_files: dict[str, str] | None = None) -> Tree:
    extra: Tree = {f"{PKG}/{xml_dir}/robot.xml": xml.encode()}
    extra.update({f"{PKG}/{xml_dir}/{name}": text.encode() for name, text in (extra_files or {}).items()})
    for idx, shot in enumerate(shots):
        extra[f"{PKG}/{shot}"] = png(96, 64, (30 + 40 * idx, 90, 160))
    return python_package(PKG, {}, extra=extra, deps=("rclpy",), data_dirs=(xml_dir,))


def _frame_include_variant(shot: list[str]) -> Tree:
    main, wheels = frame_and_include(mjcf())
    return mujoco_package("xml", main, shot, {"parts/wheels.xml": wheels})


def task31() -> dict[str, Tree]:
    shot = ["images/robot_mujoco_view_task3.png"]
    return {
        "good": mujoco_package("xml", mjcf(), shot),
        "wrong-spacing": mujoco_package("xml", mjcf(spacing=0.30), shot),
        "wrong-joint-names": mujoco_package("xml", mjcf(joint_names=("left_wheel_joint", "right_wheel_joint")), shot),
        "missing-visuals": mujoco_package("xml", mjcf(no_visual=("base_body", "caster_swivel")), shot),
        "missing-screenshot": mujoco_package("xml", mjcf(), []),
        "frame-include": _frame_include_variant(shot),
        "wheel-axis-on-joint": mujoco_package("xml", wheel_axis_on_joint(mjcf()), shot),
    }


def task32() -> dict[str, Tree]:
    shots = [f"images/robot_{k}_task3.png" for k in ("inertia", "mass", "collision")]
    return {
        "good": mujoco_package("mujoco", mjcf(inertia=True), shots),
        "missing-inertia": mujoco_package("mujoco", mjcf(inertia=True, drop_inertial=("caster_swivel", "head")),
                                          shots),
        "wrong-mass": mujoco_package("mujoco", mjcf(inertia=True, mass_override={"base_body": 200.0}), shots),
    }


# --------------------------------------------------------------------------- hostile set

def _zip_raw(path: Path, entries: list[tuple[zipfile.ZipInfo, bytes]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as zf:
        for info, data in entries:
            info.compress_type = zipfile.ZIP_DEFLATED
            zf.writestr(info, data)


def _tar(path: Path, members: list[tuple[tarfile.TarInfo, bytes | None]]) -> None:
    with tarfile.open(path, "w", format=tarfile.GNU_FORMAT) as tf:
        for info, data in members:
            info.mtime = 1_788_000_000
            tf.addfile(info, io.BytesIO(data) if data is not None else None)


def _tinfo(name: str, kind: bytes = tarfile.REGTYPE, size: int = 0, link: str = "") -> tarfile.TarInfo:
    info = tarfile.TarInfo(name)
    info.type, info.size, info.linkname, info.mode = kind, size, link, 0o644
    return info


def hostile(out: Path, good_zip: Path) -> None:
    ok = zipfile.ZipInfo(f"{PKG}/package.xml", STAMP)
    xml = package_xml(PKG, ["rclpy"]).encode()
    _zip_raw(out / "zip-slip.zip", [(ok, xml), (zipfile.ZipInfo("../../evil.py", STAMP), b"print('owned')\n")])
    _zip_raw(out / "absolute-path.zip", [(zipfile.ZipInfo("/tmp/evil.py", STAMP), b"print('owned')\n")])
    link = zipfile.ZipInfo(f"{PKG}/secrets", STAMP)
    link.external_attr = (stat.S_IFLNK | 0o777) << 16
    _zip_raw(out / "symlink.zip", [(ok, xml), (link, b"/etc/passwd")])
    bomb = zipfile.ZipInfo(f"{PKG}/data/big.bin", STAMP)
    _zip_raw(out / "bomb-ratio.zip", [(ok, xml), (bomb, b"\x00" * (20 * 1024 * 1024))])
    _tar(out / "symlink.tar", [(_tinfo(f"{PKG}/package.xml", size=len(xml)), xml),
                               (_tinfo(f"{PKG}/passwd", tarfile.SYMTYPE, link="/etc/passwd"), None)])
    _tar(out / "hardlink.tar", [(_tinfo(f"{PKG}/package.xml", size=len(xml)), xml),
                                (_tinfo(f"{PKG}/shadow", tarfile.LNKTYPE, link="/etc/shadow"), None)])
    _tar(out / "device.tar", [(_tinfo(f"{PKG}/package.xml", size=len(xml)), xml),
                              (_tinfo(f"{PKG}/null", tarfile.CHRTYPE), None)])
    nested = zipfile.ZipInfo("submission_912345.zip", STAMP)
    _zip_raw(out / "nested.zip", [(nested, good_zip.read_bytes())])


# --------------------------------------------------------------------------- peers (task 2)

def peers() -> dict[str, Tree]:
    trees: dict[str, Tree] = {}
    for peer_id, (code, walker, calc) in PEERS.items():
        name = f"ias0220_{code}"
        trees[peer_id] = python_package(name, {"random_walker.py": walker, "position_calculator.py": calc},
                                        data_dirs=("data",))
    trees["_template"] = python_package("ias0220_000000", {"talker.py": TEMPLATE_NODE})
    return trees


def main() -> None:
    tasks = {"task-1": task1(), "task-2": task2(), "task-3.1": task31(), "task-3.2": task32()}
    for task, variants in tasks.items():
        for variant, tree in variants.items():
            write_zip(HERE / task / f"{variant}.zip", tree)
    hostile(HERE / "hostile", HERE / "task-2" / "good.zip")
    for peer_id, tree in peers().items():
        write_zip(PEERS_DIR / "task-2" / f"{peer_id}.zip", tree)
    print(f"fixtures written under {HERE} and {PEERS_DIR} (code {CODE})")


if __name__ == "__main__":
    main()
