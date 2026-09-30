"""Safe unpacking of untrusted submissions (zip / tar / tar.gz / directory).

Hostile archives (absolute paths, `..` traversal, links, device files, size or ratio bombs) are rejected
as a whole with an `UnpackError` carrying a human-readable reason. Nothing from the archive is executed.
"""

from __future__ import annotations

import hashlib
import os
import re
import shutil
import stat
import tarfile
import zipfile
import zlib
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from typing import BinaryIO, Iterator

import defusedxml.ElementTree as SafeET

MB = 1024 * 1024
IGNORED_NAMES = {".DS_Store", "Thumbs.db"}
IGNORED_DIRS = {"__MACOSX", "build", "install", "log"}
ARCHIVE_SUFFIXES = (".zip", ".tar", ".tar.gz", ".tgz")
CODE_EXACT = re.compile(r"^ias0220_(\d{6})$")
CODE_VARIANT = re.compile(r"ias_?0?2{1,3}0_?(\d{6})", re.IGNORECASE)


class UnpackError(Exception):
    """The submission cannot be unpacked safely; `str(exc)` is the reason."""


@dataclass(frozen=True)
class Limits:
    max_files: int = 5000
    max_total_bytes: int = 200 * MB
    max_file_bytes: int = 50 * MB
    max_ratio: float = 100.0
    ratio_min_bytes: int = 1 * MB


@dataclass
class Unpacked:
    root: Path
    archive_name: str
    sha256: str
    files: list[str]
    total_bytes: int
    ignored: list[str] = field(default_factory=list)
    flags: list[str] = field(default_factory=list)
    package_roots: list[str] = field(default_factory=list)
    package_name: str | None = None
    student_code: str | None = None  # identification only: package code, else archive-name code
    code_status: str = "missing"  # graded: from package.xml <name> (else the package folder) only
    folder_name: str | None = None
    archive_code: str | None = None


@dataclass
class _Budget:
    limits: Limits
    files: int = 0
    total: int = 0

    def add_file(self, name: str) -> None:
        self.files += 1
        if self.files > self.limits.max_files:
            raise UnpackError(f"too many files (> {self.limits.max_files})")

    def add_bytes(self, name: str, size: int, so_far: int) -> None:
        self.total += size
        if so_far > self.limits.max_file_bytes:
            raise UnpackError(f"file too large: {name} (> {self.limits.max_file_bytes // MB} MB)")
        if self.total > self.limits.max_total_bytes:
            raise UnpackError(f"archive too large uncompressed (> {self.limits.max_total_bytes // MB} MB)")


def sha256_of(path: Path, files: list[str] | None = None) -> str:
    """Hash an archive file, or a directory's regular (already vetted) `files`."""
    digest = hashlib.sha256()
    if path.is_dir():
        for rel in sorted(files or []):
            digest.update(rel.encode())
            digest.update((path / rel).read_bytes())
        return digest.hexdigest()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 16), b""):
            digest.update(chunk)
    return digest.hexdigest()


def safe_member_path(name: str) -> PurePosixPath:
    """Validate an archive member name and return it as a relative POSIX path."""
    cleaned = name.replace("\\", "/")
    if cleaned.startswith("/") or re.match(r"^[A-Za-z]:", cleaned):
        raise UnpackError(f"absolute path in archive: {name!r}")
    parts = [p for p in cleaned.split("/") if p not in ("", ".")]
    if any(p == ".." for p in parts):
        raise UnpackError(f"path traversal in archive: {name!r}")
    if not parts:
        raise UnpackError(f"empty member name in archive: {name!r}")
    return PurePosixPath(*parts)


def is_ignored(rel: PurePosixPath) -> bool:
    return rel.name in IGNORED_NAMES or any(p in IGNORED_DIRS for p in rel.parts[:-1])


def ignored_label(rel: PurePosixPath) -> str:
    """Collapse an ignored path to the ignored directory (e.g. `pkg/build/`) or the file itself."""
    for idx, part in enumerate(rel.parts[:-1]):
        if part in IGNORED_DIRS:
            return "/".join(rel.parts[: idx + 1]) + "/"
    return str(rel)


def _copy_limited(src: BinaryIO, dest: Path, name: str, budget: _Budget) -> None:
    written = 0
    with dest.open("wb") as out:
        for chunk in iter(lambda: src.read(1 << 16), b""):
            written += len(chunk)
            budget.add_bytes(name, len(chunk), written)
            out.write(chunk)


def _zip_member_kind(info: zipfile.ZipInfo) -> str:
    mode = info.external_attr >> 16
    if stat.S_ISLNK(mode):
        return "symlink"
    if mode and (stat.S_ISCHR(mode) or stat.S_ISBLK(mode) or stat.S_ISFIFO(mode) or stat.S_ISSOCK(mode)):
        return "device"
    return "dir" if info.is_dir() else "file"


def _check_ratio(name: str, size: int, packed: int, limits: Limits) -> None:
    if size >= limits.ratio_min_bytes and size > limits.max_ratio * max(packed, 1):
        raise UnpackError(f"suspicious compression ratio for {name} ({size / max(packed, 1):.0f}:1)")


def _extract_zip(archive: Path, dest: Path, budget: _Budget, ignored: set[str]) -> None:
    try:
        zf = zipfile.ZipFile(archive)
    except zipfile.BadZipFile as exc:
        raise UnpackError(f"not a valid zip archive: {exc}") from exc
    with zf:
        infos = zf.infolist()
        for info in infos:
            rel = safe_member_path(info.filename)
            kind = _zip_member_kind(info)
            if kind in ("symlink", "device"):
                raise UnpackError(f"{kind} in archive: {info.filename!r}")
            _check_ratio(info.filename, info.file_size, info.compress_size, budget.limits)
        for info in infos:
            rel = safe_member_path(info.filename)
            budget.add_file(info.filename)
            if info.is_dir():
                continue
            if is_ignored(rel):
                ignored.add(ignored_label(rel))
                continue
            target = dest.joinpath(*rel.parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            with zf.open(info) as src:
                _copy_limited(src, target, info.filename, budget)


def _tar_member_kind(member: tarfile.TarInfo) -> str:
    if member.issym():
        return "symlink"
    if member.islnk():
        return "hardlink"
    if member.isdev() or member.isfifo():
        return "device"
    return "dir" if member.isdir() else "file"


def _extract_tar(archive: Path, dest: Path, budget: _Budget, ignored: set[str]) -> None:
    try:
        tf = tarfile.open(archive, mode="r:*")
    except (tarfile.TarError, OSError) as exc:
        raise UnpackError(f"not a valid tar archive: {exc}") from exc
    with tf:
        members: list[tarfile.TarInfo] = []
        for member in tf:  # lazy: stop at the file limit before a million-entry index is built
            members.append(member)
            if len(members) > budget.limits.max_files:
                raise UnpackError(f"too many files (> {budget.limits.max_files})")
        declared = sum(m.size for m in members if m.isfile())
        _check_ratio(archive.name, declared, archive.stat().st_size, budget.limits)
        for member in members:
            safe_member_path(member.name)
            kind = _tar_member_kind(member)
            if kind in ("symlink", "hardlink", "device"):
                raise UnpackError(f"{kind} in archive: {member.name!r}")
        for member in members:
            rel = safe_member_path(member.name)
            budget.add_file(member.name)
            if not member.isfile():
                continue
            if is_ignored(rel):
                ignored.add(ignored_label(rel))
                continue
            target = dest.joinpath(*rel.parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            src = tf.extractfile(member)
            if src is not None:
                _copy_limited(src, target, member.name, budget)


def archive_kind(path: Path) -> str | None:
    name = path.name.lower()
    if name.endswith(".zip"):
        return "zip"
    if name.endswith((".tar", ".tar.gz", ".tgz")):
        return "tar"
    return None


def _walk_dir(root: Path) -> Iterator[str]:
    for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
        dirnames.sort()
        for fname in sorted(filenames):
            full = Path(dirpath) / fname
            yield full.relative_to(root).as_posix()


def _scan_directory(root: Path, limits: Limits) -> tuple[list[str], set[str], list[str]]:
    """List regular files, pruning ignored directories (recorded, not descended into)."""
    budget = _Budget(limits)
    files: list[str] = []
    ignored: set[str] = set()
    flags: list[str] = []
    for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
        rel_dir = Path(dirpath).relative_to(root)
        for dname in sorted(dirnames):
            if dname in IGNORED_DIRS:
                ignored.add((rel_dir / dname).as_posix() + "/")
            elif (Path(dirpath) / dname).is_symlink():
                flags.append(f"skipped symlinked directory: {(rel_dir / dname).as_posix()}")
        dirnames[:] = sorted(d for d in dirnames if d not in IGNORED_DIRS)
        for fname in sorted(filenames):
            rel_str = (rel_dir / fname).as_posix()
            full = root / rel_str
            budget.add_file(rel_str)
            if full.is_symlink() or not full.is_file():
                flags.append(f"skipped non-regular file: {rel_str}")
            elif fname in IGNORED_NAMES:
                ignored.add(rel_str)
            else:
                size = full.stat().st_size
                budget.add_bytes(rel_str, size, size)
                files.append(rel_str)
    return sorted(files), ignored, flags


CORRUPT_ERRORS = (zipfile.BadZipFile, zlib.error, EOFError, OSError, RuntimeError, NotImplementedError,
                  tarfile.TarError, ValueError)


def _extract(archive: Path, dest: Path, budget: _Budget, ignored: set[str]) -> None:
    """Extract one archive; corrupt/encrypted/inconsistent archives become an UnpackError."""
    kind = archive_kind(archive)
    if kind is None:
        raise UnpackError(f"unsupported submission format: {archive.name}")
    if archive.stat().st_size > budget.limits.max_total_bytes:
        raise UnpackError(f"archive too large (> {budget.limits.max_total_bytes // MB} MB)")
    try:
        if kind == "zip":
            _extract_zip(archive, dest, budget, ignored)
        else:
            _extract_tar(archive, dest, budget, ignored)
    except UnpackError:
        raise
    except CORRUPT_ERRORS as exc:
        raise UnpackError(f"corrupt archive: {type(exc).__name__}: {str(exc)[:120]}") from exc


def _maybe_nested(dest: Path, budget: _Budget, ignored: set[str], flags: list[str]) -> None:
    """If the archive held exactly one inner archive (and nothing else), unpack it once (same budget)."""
    entries = list(_walk_dir(dest))
    if len(entries) != 1 or archive_kind(Path(entries[0])) is None:
        return
    inner = dest.parent / f"{dest.name}.inner-{Path(entries[0]).name}"
    shutil.move(str(dest / entries[0]), str(inner))
    shutil.rmtree(dest)
    dest.mkdir()
    _extract(inner, dest, budget, ignored)
    inner.unlink()
    flags.append(f"nested archive unpacked: {entries[0]}")


def unpack(source: Path, workdir: Path, limits: Limits | None = None) -> Unpacked:
    """Unpack `source` into `workdir/src` (directories are analysed in place, never modified)."""
    limits = limits or Limits()
    source = Path(source)
    if not source.exists():
        raise UnpackError(f"submission not found: {source.name}")
    ignored: set[str] = set()
    flags: list[str] = []
    if source.is_dir():
        root = source
    else:
        root = workdir / "src"
        root.mkdir(parents=True, exist_ok=True)
        budget = _Budget(limits)
        _extract(source, root, budget, ignored)
        _maybe_nested(root, budget, ignored, flags)
    files, more_ignored, dir_flags = _scan_directory(root, limits)
    ignored |= more_ignored
    result = Unpacked(
        root=root,
        archive_name=source.name,
        sha256=sha256_of(source, files),
        files=files,
        total_bytes=sum((root / f).stat().st_size for f in files),
        ignored=sorted(ignored),
        flags=flags + dir_flags,
    )
    _detect_package(result)
    return result


def _package_xml_name(path: Path) -> str | None:
    try:
        tree = SafeET.parse(str(path))
    except Exception:  # noqa: BLE001 - any malformed/hostile XML means "unknown"
        return None
    node = tree.getroot().find("name")
    return node.text.strip() if node is not None and node.text else None


def _detect_package(result: Unpacked) -> None:
    manifests = sorted(f for f in result.files if PurePosixPath(f).name == "package.xml")
    manifests.sort(key=lambda f: len(PurePosixPath(f).parts))
    result.package_roots = [str(PurePosixPath(f).parent) for f in manifests]
    package_code: str | None = None
    if manifests:
        name = _package_xml_name(result.root / manifests[0])
        root_dir = PurePosixPath(manifests[0]).parent.name or None
        result.package_name = name or root_dir
        result.folder_name = root_dir
        package_code, result.code_status = detect_student_code([result.package_name] if result.package_name else [])
    result.archive_code, _ = detect_student_code([Path(result.archive_name).name.split(".")[0]])
    result.student_code = package_code or result.archive_code


def detect_student_code(candidates: list[str]) -> tuple[str | None, str]:
    """Return (code, status) where status is `ok`, `variant` or `missing`."""
    for cand in candidates:
        match = CODE_EXACT.match(cand)
        if match:
            return match.group(1), "ok"
    for cand in candidates:
        match = CODE_VARIANT.search(cand)
        if match:
            return match.group(1), "variant"
    return None, "missing"


def read_limited(path: Path, max_bytes: int = 2 * MB) -> bytes:
    with path.open("rb") as handle:
        return handle.read(max_bytes)


def open_text(path: Path, max_bytes: int = 2 * MB) -> str:
    return read_limited(path, max_bytes).decode("utf-8", errors="replace")


__all__ = [
    "Limits",
    "UnpackError",
    "Unpacked",
    "archive_kind",
    "detect_student_code",
    "open_text",
    "safe_member_path",
    "unpack",
]
