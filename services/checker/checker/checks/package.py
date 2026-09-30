"""ROS 2 package checks: package name / student code, package.xml, setup.py / setup.cfg entry points."""

from __future__ import annotations

import ast
import configparser
from pathlib import PurePosixPath
from typing import Any

import defusedxml.ElementTree as SafeET

from ..submission import Submission
from . import Outcome, ev, register

DEP_TAGS = ("depend", "exec_depend", "build_depend", "buildtool_depend", "test_depend")


def _line_of(text: str, needle: str) -> int | None:
    for idx, line in enumerate(text.splitlines(), 1):
        if needle in line:
            return idx
    return None


@register("package.name")
def package_name(sub: Submission, params: dict[str, Any]) -> Outcome:
    """Package name (package.xml <name>, else the folder) must be ias0220_<6 digits>; known misspellings warn.

    The archive file name is never graded: it only identifies the student (a mismatch is a warning).
    """
    up = sub.unpacked
    root = sub.package_root
    evidence = [ev(f"{root}/package.xml" if root not in (None, ".") else "package.xml",
                   excerpt=f"package name: {up.package_name}")] if root is not None else []
    details = {"package_name": up.package_name, "folder": up.folder_name, "code_status": up.code_status,
               "archive_code": up.archive_code}
    dir_name = PurePosixPath(root).name if root not in (None, ".") else None
    if up.code_status == "ok":
        if dir_name and up.package_name and dir_name != up.package_name:
            return Outcome("warn", f"Package name {up.package_name} differs from folder {dir_name}.",
                           evidence, details)
        package_code = up.package_name.rsplit("_", 1)[-1] if up.package_name else None
        if up.archive_code and package_code != up.archive_code:
            return Outcome("warn", f"Package {up.package_name} but the archive is named for {up.archive_code}.",
                           evidence, details)
        return Outcome("pass", f"Package name {up.package_name} follows ias0220_<code>.", evidence, details)
    if up.code_status == "variant":
        return Outcome("warn", f"Package name {up.package_name} is a tolerated variant of ias0220_<code>.",
                       evidence, details)
    return Outcome("fail", f"Package name {up.package_name!r} does not contain ias0220_<6-digit code>.",
                   evidence, details)


def _manifest_facts(text: str) -> dict[str, Any]:
    root = SafeET.fromstring(text)
    deps = sorted({(el.text or "").strip() for tag in DEP_TAGS for el in root.iter(tag) if el.text})
    build_type = root.find("export/build_type")
    return {
        "name": (root.findtext("name") or "").strip() or None,
        "format": root.get("format"),
        "version": (root.findtext("version") or "").strip() or None,
        "build_type": (build_type.text or "").strip() if build_type is not None else None,
        "dependencies": deps,
    }


@register("package.manifest")
def manifest(sub: Submission, params: dict[str, Any]) -> Outcome:
    """package.xml parses; reports name, build type and dependencies; optional required deps."""
    root = sub.package_root
    if root is None:
        return Outcome("fail", "No package.xml found — this is not a ROS 2 package.")
    rel = "package.xml" if root == "." else f"{root}/package.xml"
    text = sub.text(rel)
    try:
        facts = _manifest_facts(text)
    except Exception as exc:  # noqa: BLE001 - malformed or hostile XML
        return Outcome("fail", f"package.xml could not be parsed: {exc}", [ev(rel)])
    evidence = [ev(rel, _line_of(text, "<name>"), f"<name>{facts['name']}</name>")]
    missing = [d for d in params.get("require_deps", []) if d not in facts["dependencies"]]
    facts["missing_deps"] = missing
    if len(sub.unpacked.package_roots) > 1:
        facts["other_packages"] = sub.unpacked.package_roots[1:]
    if missing:
        return Outcome("warn", f"package.xml lacks dependencies: {', '.join(missing)}.", evidence, facts)
    return Outcome("pass", f"package.xml OK (build type {facts['build_type'] or 'unspecified'}, "
                           f"{len(facts['dependencies'])} dependencies).", evidence, facts)


def _setup_py_entry_points(text: str) -> list[str]:
    tree = ast.parse(text)
    found: list[str] = []
    for node in ast.walk(tree):
        if not isinstance(node, ast.Dict):
            continue
        for key, value in zip(node.keys, node.values):
            if isinstance(key, ast.Constant) and key.value == "console_scripts":
                if isinstance(value, (ast.List, ast.Tuple)):
                    found += [e.value for e in value.elts if isinstance(e, ast.Constant) and isinstance(e.value, str)]
    return found


def _setup_cfg_entry_points(text: str) -> list[str]:
    parser = configparser.ConfigParser(interpolation=None)
    parser.read_string(text)
    raw = parser.get("options.entry_points", "console_scripts", fallback="")
    return [line.strip() for line in raw.splitlines() if line.strip()]


@register("package.entry_points")
def entry_points(sub: Submission, params: dict[str, Any]) -> Outcome:
    """console_scripts in setup.py/setup.cfg reference the expected nodes."""
    root = sub.package_root or "."
    found: list[str] = []
    evidence = []
    for name, parser in (("setup.py", _setup_py_entry_points), ("setup.cfg", _setup_cfg_entry_points)):
        rel = name if root == "." else f"{root}/{name}"
        if rel not in sub.files:
            continue
        try:
            points = parser(sub.text(rel))
        except (SyntaxError, ValueError, RecursionError, MemoryError, configparser.Error):
            continue
        found += points
        evidence += [ev(rel, _line_of(sub.text(rel), p), p) for p in points]
    expected: list[str] = params.get("expect", [])
    missing = [e for e in expected if not any(e in p for p in found)]
    details = {"entry_points": found, "missing": missing}
    if not found:
        return Outcome("fail" if expected else "warn", "No console_scripts entry points found.", evidence, details)
    if missing:
        return Outcome("warn", f"Entry points missing for: {', '.join(missing)}.", evidence, details)
    return Outcome("pass", f"{len(found)} entry point(s) declared.", evidence, details)
