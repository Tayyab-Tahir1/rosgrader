"""Generic file-layout checks: required files, node locations, junk, screenshots."""

from __future__ import annotations

import fnmatch
import re
from pathlib import PurePosixPath
from typing import Any

from ..images import IMAGE_EXTENSIONS, is_image_name, sniff_image
from ..submission import Submission, norm_stem
from ..unpack import CODE_VARIANT
from . import Outcome, ev, register

JUNK_PATTERNS = ("*.pyc", "*~", "*.swp", "*.orig", "*.bak", "*.zip", "*.tar", "*.tar.gz", "*.tgz", "*.rar")
JUNK_DIRS = {"__pycache__", ".vscode", ".idea", ".git", ".ipynb_checkpoints", "venv", ".venv"}
HEAVY_DIRS = ("build/", "install/", "log/")


def _parent_name(rel: str) -> str:
    parent = PurePosixPath(rel).parent
    return parent.name.lower() if str(parent) != "." else ""


_WORD = re.compile(r"[a-z]+|\d+")
#: how a hit was found, best first (hits are ranked by it)
MATCH_RANK = ("exact", "alt", "tolerant", "close")


def _words(name: str) -> list[str]:
    """`robot_MujocoView-task3.png` -> robot, mujoco, view, task, 3 (separators, camelCase and digits split words)."""
    stem = re.sub(r"(?<=[a-z])(?=[A-Z])", " ", PurePosixPath(name).stem)
    return _WORD.findall(stem.lower())


def _edits(a: str, b: str) -> int:
    """Edit distance counting a swap of two neighbours as one edit (`colision`/`collision` 1, `form`/`from` 1)."""
    prev2: list[int] = []
    prev = list(range(len(b) + 1))
    for i in range(1, len(a) + 1):
        cur = [i] + [0] * len(b)
        for j in range(1, len(b) + 1):
            cost = 0 if a[i - 1] == b[j - 1] else 1
            cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
            if i > 1 and j > 1 and a[i - 1] == b[j - 2] and a[i - 2] == b[j - 1]:
                cur[j] = min(cur[j], prev2[j - 2] + 1)
        prev2, prev = prev, cur
    return prev[-1]


#: a close name may have one word more than asked and two small typos in all — what a grader reading it would accept
MAX_EXTRA_WORDS = 1
MAX_TYPO_EDITS = 2


def _typo(want: str, have: str) -> int | None:
    """Edits between two words if it is a small typo (one from 4 letters, two from 8), else None; numbers and words
    under 4 letters must be exact."""
    if want == have:
        return 0
    if want.isdigit() or have.isdigit() or min(len(want), len(have)) < 4:
        return None
    edits = _edits(want, have)
    return edits if edits <= (2 if min(len(want), len(have)) >= 8 else 1) else None


def close_name_match(base: str, name: str) -> bool:
    """The file's name is the required one as a grader would read it: the same words in the same order, at most one
    extra word and at most two small typos in all — `robot_mujoco_colision.png` is `robot_collision.png`, but
    `collision_robot.png` or `robot_collision_task4.png` (for `…_task3`) are not."""
    want, have = _words(name), _words(base)
    if not want or not 0 <= len(have) - len(want) <= MAX_EXTRA_WORDS:
        return False
    # with one word more, try leaving out each word of the file's name in turn
    for kept in [have] if len(have) == len(want) else [have[:i] + have[i + 1 :] for i in range(len(have))]:
        edits = [_typo(w, h) for w, h in zip(want, kept)]
        if None not in edits and sum(e for e in edits if e is not None) <= MAX_TYPO_EDITS:
            return True
    return False


def _name_match(rel: str, names: list[str], patterns: list[str], image: bool) -> str | None:
    base = PurePosixPath(rel).name
    if any(fnmatch.fnmatch(base.lower(), p.lower()) for p in patterns):
        return "exact"
    if names and base == names[0]:
        return "exact"
    if base in names[1:]:
        return "alt"
    suffix = PurePosixPath(base).suffix.lower()
    for name in names:
        same_ext = suffix == PurePosixPath(name).suffix.lower()
        both_images = image and suffix in IMAGE_EXTENSIONS
        if norm_stem(base) == norm_stem(name) and (same_ext or both_images):
            return "tolerant"
    for name in names:
        same_ext = suffix == PurePosixPath(name).suffix.lower()
        both_images = image and suffix in IMAGE_EXTENSIONS
        if (same_ext or both_images) and close_name_match(base, name):
            return "close"
    return None


def _grade_hit(match: str, dir_state: str) -> str:
    if dir_state == "bad":
        return "warn"
    if match in ("exact", "alt") and dir_state == "ok":
        return "pass"
    return "warn"


@register("files.find")
def find_file(sub: Submission, params: dict[str, Any]) -> Outcome:
    """Find a required file by exact/alternative/tolerant name, optionally inside given dirs."""
    names: list[str] = params.get("names", [])
    patterns: list[str] = params.get("patterns", [])
    exclude = set(params.get("exclude", []))
    dirs = [d.lower() for d in params.get("dirs", [])]
    warn_dirs = [d.lower() for d in params.get("warn_dirs", [])]
    label = names[0] if names else " or ".join(patterns)
    hits: list[tuple[str, str, str]] = []
    for rel in sub.files:
        if PurePosixPath(rel).name in exclude:
            continue
        match = _name_match(rel, names, patterns, bool(params.get("image")))
        if match is None:
            continue
        parent = _parent_name(rel)
        dir_state = "ok" if not dirs or parent in dirs else "warn" if parent in warn_dirs else "bad"
        hits.append((_grade_hit(match, dir_state), rel, match))
    if not hits:
        return Outcome("fail", f"No file matching {label} found.", details={"expected": label})
    hits.sort(key=lambda h: (["pass", "warn"].index(h[0]), MATCH_RANK.index(h[2]), len(h[1])))
    status, rel, match = hits[0]
    where = f" (expected in {'/'.join(dirs)}/)" if dirs and status == "warn" else ""
    summary = f"Found {rel}" + ("" if match in ("exact", "alt") else f" (name differs from {label})") + where + "."
    return Outcome(status, summary, [ev(rel)], {"matches": [h[1] for h in hits], "match": match})


def _in_python_module_dir(rel: str, pkg_root: str | None, pkg_name: str | None) -> str:
    path = PurePosixPath(rel)
    parent = path.parent
    if pkg_root is None or str(parent.parent) != pkg_root:
        return "fail" if pkg_root is None or str(parent) == pkg_root else "warn"
    if parent.name in ("src", pkg_name) or CODE_VARIANT.search(parent.name):
        return "pass"
    return "warn"


@register("files.nodes_location")
def nodes_location(sub: Submission, params: dict[str, Any]) -> Outcome:
    """Node scripts live in <pkg>/<pkg>/ or <pkg>/src/ of a package named ias0220_<code>."""
    evidence, states, missing = [], [], []
    for fname in params.get("files", []):
        rel, _how = sub.find_python(fname, None)
        if rel is None:
            missing.append(fname)
            continue
        states.append(_in_python_module_dir(rel, sub.package_root, sub.unpacked.package_name))
        evidence.append(ev(rel, excerpt=f"{fname} -> {rel}"))
    details = {"package_root": sub.package_root, "missing": missing}
    if not states:
        return Outcome("fail", "None of the node scripts were found.", evidence, details)
    status = "fail" if "fail" in states else "warn" if "warn" in states else "pass"
    msg = {
        "pass": "Node scripts are in the package's Python module folder (or src/).",
        "warn": "Node scripts found, but not all in <package>/<package>/ or <package>/src/.",
        "fail": "Node scripts are outside the package's Python module folder.",
    }[status]
    if status == "pass" and sub.unpacked.code_status == "missing":
        status, msg = "warn", "Layout is right, but the package is not named ias0220_<code>."
    return Outcome(status, msg, evidence, details)


def _junk_in_files(files: list[str]) -> list[str]:
    junk: set[str] = set()
    for rel in files:
        path = PurePosixPath(rel)
        for idx, part in enumerate(path.parts[:-1]):
            if part in JUNK_DIRS:
                junk.add("/".join(path.parts[: idx + 1]) + "/")
                break
        else:
            if any(fnmatch.fnmatch(path.name.lower(), pat) for pat in JUNK_PATTERNS):
                junk.add(rel)
    return sorted(junk)


def _outside_package(sub: Submission) -> list[str]:
    root = sub.package_root
    if root is None or root == ".":
        return []
    return [f for f in sub.files if not f.startswith(root + "/")]


@register("files.only_desired")
def only_desired(sub: Submission, params: dict[str, Any]) -> Outcome:
    """Flags build/install/log dirs, OS junk, caches, editor dirs, nested archives, files outside the package.

    `build_dirs: almost|no` (default almost) sets the severity of colcon build/install/log folders, which
    count together as ONE item; `fail_at` (default 3) items of any kind is always a fail.
    """
    ignored = sub.unpacked.ignored
    junk = sorted(set(ignored) | set(_junk_in_files(sub.files)) | set(_outside_package(sub)))
    heavy = [j for j in ignored if j.endswith(HEAVY_DIRS)]
    evidence = [ev(j, excerpt="unexpected in submission") for j in junk[:20]]
    if not junk:
        return Outcome("pass", "Only package files were submitted.", details={"unexpected": []})
    items = len(junk) - len(heavy) + (1 if heavy else 0)
    heavy_fails = bool(heavy) and params.get("build_dirs", "almost") == "no"
    status = "fail" if heavy_fails or items >= int(params.get("fail_at", 3)) else "warn"
    summary = f"{len(junk)} unexpected item(s): {', '.join(junk[:5])}{' …' if len(junk) > 5 else ''}."
    return Outcome(status, summary, evidence, {"unexpected": junk, "build_artifacts": heavy})


def list_images(sub: Submission) -> list[dict[str, Any]]:
    images = []
    for rel in sub.files:
        if is_image_name(rel):
            info = sniff_image(sub.root / rel)
            images.append({"path": rel, "format": info.format, "width": info.width,
                           "height": info.height, "bytes": info.bytes})
    return images


@register("files.images")
def images(sub: Submission, params: dict[str, Any]) -> Outcome:
    """Lists screenshots (format + size) and checks they are in the expected folder."""
    dirs = [d.lower() for d in params.get("dirs", [])]
    found = list_images(sub)
    evidence = [ev(i["path"], excerpt=f"{i['format'] or 'unknown'} {i['width']}x{i['height']}, {i['bytes']} B")
                for i in found]
    if not found:
        return Outcome("fail", "No screenshots/images found in the submission.", details={"images": []})
    misplaced = [i["path"] for i in found if dirs and _parent_name(i["path"]) not in dirs]
    unreadable = [i["path"] for i in found if i["format"] is None]
    details = {"images": found, "misplaced": misplaced, "unreadable": unreadable}
    if misplaced:
        status = "fail" if len(misplaced) == len(found) else "warn"
        return Outcome(status, f"{len(misplaced)} of {len(found)} image(s) are not in {'/'.join(dirs)}/.",
                       evidence, details)
    if unreadable:
        return Outcome("warn", f"{len(unreadable)} image(s) could not be decoded.", evidence, details)
    return Outcome("pass", f"{len(found)} image(s) found" + (f" in {'/'.join(dirs)}/." if dirs else "."),
                   evidence, details)
