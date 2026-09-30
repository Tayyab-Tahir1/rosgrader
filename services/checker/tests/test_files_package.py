from __future__ import annotations

from checker.checks import REGISTRY, load_all

load_all()
PKG = "ias0220_912345"


def run(sub, check_kind: str, **params):
    return REGISTRY[check_kind](sub, params)


def test_find_exact_tolerant_and_missing(make_pkg) -> None:
    sub = make_pkg({f"{PKG}/data/Robot-Mujoco-View_Task3.JPG": "x", f"{PKG}/{PKG}/random_walker.py": ""})
    shot = run(sub, "files.find", names=["robot_mujoco_view_task3.png", "robot_mujoco_task3.png"], image=True)
    assert shot.status == "warn" and shot.details["match"] == "tolerant"
    assert run(sub, "files.find", names=["random_walker.py"]).status == "pass"
    assert run(sub, "files.find", names=["position_calculator.py"]).status == "fail"


def test_find_alternative_name_passes(make_pkg) -> None:
    sub = make_pkg({f"{PKG}/robot_mujoco_task3.png": "x"})
    out = run(sub, "files.find", names=["robot_mujoco_view_task3.png", "robot_mujoco_task3.png"], image=True)
    assert out.status == "pass"


def test_find_patterns_and_dirs(make_pkg) -> None:
    sub = make_pkg({f"{PKG}/package.xml": "<package/>", f"{PKG}/xml/robot.xml": "<mujoco/>"})
    params = {"patterns": ["*.xml"], "exclude": ["package.xml"]}
    assert run(sub, "files.find", dirs=["xml", "mujoco"], **params).status == "pass"
    assert run(sub, "files.find", dirs=["mujoco"], warn_dirs=["xml"], **params).status == "warn"
    assert run(sub, "files.find", dirs=["urdf"], **params).status == "warn"


def test_nodes_location_variants(load_sub, make_pkg) -> None:
    files = ["random_walker.py", "position_calculator.py"]
    assert run(load_sub("task-2", "good"), "files.nodes_location", files=files).status == "pass"
    assert run(load_sub("task-2", "bad-package-name"), "files.nodes_location", files=files).status == "warn"
    scripts = make_pkg({f"{PKG}/package.xml": "<package/>", f"{PKG}/scripts/random_walker.py": ""})
    assert run(scripts, "files.nodes_location", files=files).status == "warn"
    flat = make_pkg({f"{PKG}/package.xml": "<package/>", f"{PKG}/random_walker.py": ""})
    assert run(flat, "files.nodes_location", files=files).status == "fail"


def test_only_desired(load_sub, make_pkg) -> None:
    assert run(load_sub("task-2", "good"), "files.only_desired").status == "pass"
    junk = run(load_sub("task-2", "extra-build-dir"), "files.only_desired")
    assert junk.status == "warn" and "build/" in junk.details["build_artifacts"]  # build_dirs: almost (default)
    cache = make_pkg({f"{PKG}/package.xml": "<package/>", f"{PKG}/{PKG}/__pycache__/a.cpython-312.pyc": "x"})
    assert run(cache, "files.only_desired").status == "warn"


def test_images_listed_with_metadata(load_sub) -> None:
    out = run(load_sub("task-2", "good"), "files.images", dirs=["data"])
    assert out.status == "pass"
    first = out.details["images"][0]
    assert first["format"] == "png" and first["width"] == 64 and first["height"] == 40
    assert run(load_sub("task-1", "no-screenshot"), "files.images").status == "fail"


def test_images_outside_data_dir(make_pkg) -> None:
    sub = make_pkg({f"{PKG}/screenshots/a.png": "not really"})
    out = run(sub, "files.images", dirs=["data"])
    assert out.status == "fail" and out.details["misplaced"]


def test_package_name_and_manifest(load_sub) -> None:
    good = load_sub("task-2", "good")
    assert run(good, "package.name").status == "pass"
    manifest = run(good, "package.manifest", require_deps=["rclpy", "geometry_msgs", "std_msgs"])
    assert manifest.status == "pass" and manifest.details["build_type"] == "ament_python"
    assert run(good, "package.manifest", require_deps=["nav_msgs"]).status == "warn"
    assert run(load_sub("task-2", "bad-package-name"), "package.name").status == "fail"


def test_package_name_variant_warns(make_pkg) -> None:
    sub = make_pkg({"ias_0220_912345/package.xml": "<package><name>ias_0220_912345</name></package>"})
    assert run(sub, "package.name").status == "warn"


def test_manifest_missing_or_broken(make_pkg) -> None:
    assert run(make_pkg({"x/readme.txt": "hi"}), "package.manifest").status == "fail"
    broken = make_pkg({f"{PKG}/package.xml": "<package><name>"})
    assert run(broken, "package.manifest").status == "fail"


def test_entry_points(load_sub, make_pkg) -> None:
    out = run(load_sub("task-2", "good"), "package.entry_points", expect=["random_walker", "position_calculator"])
    assert out.status == "pass" and len(out.details["entry_points"]) == 2
    cfg = make_pkg({f"{PKG}/package.xml": "<package/>",
                    f"{PKG}/setup.cfg": "[options.entry_points]\nconsole_scripts =\n    walker = p.random_walker:main\n"})
    assert run(cfg, "package.entry_points", expect=["random_walker", "position_calculator"]).status == "warn"
