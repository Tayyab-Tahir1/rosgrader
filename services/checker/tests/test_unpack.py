from __future__ import annotations

import io
import tarfile
from pathlib import Path

import pytest

from checker.unpack import Limits, UnpackError, detect_student_code, safe_member_path, unpack

from .conftest import FIXTURES, fixture, write_zip

PKG_XML = b"<package format='3'><name>ias0220_912345</name></package>"


def test_good_zip_detects_package_and_code(tmp_path: Path) -> None:
    up = unpack(fixture("task-2", "good"), tmp_path)
    assert up.package_roots == ["ias0220_912345"]
    assert up.package_name == "ias0220_912345"
    assert (up.student_code, up.code_status) == ("912345", "ok")
    assert "ias0220_912345/ias0220_912345/random_walker.py" in up.files
    assert len(up.sha256) == 64 and up.total_bytes > 0


def test_directory_is_analysed_in_place(tmp_path: Path) -> None:
    src = tmp_path / "src"
    (src / "ias0220_912345").mkdir(parents=True)
    (src / "ias0220_912345" / "package.xml").write_bytes(PKG_XML)
    up = unpack(src, tmp_path / "work")
    assert up.root == src
    assert up.files == ["ias0220_912345/package.xml"]


def test_tar_gz_is_supported(tmp_path: Path) -> None:
    archive = tmp_path / "sub.tar.gz"
    with tarfile.open(archive, "w:gz") as tf:
        info = tarfile.TarInfo("ias0220_912345/package.xml")
        info.size = len(PKG_XML)
        tf.addfile(info, io.BytesIO(PKG_XML))
    up = unpack(archive, tmp_path / "work")
    assert up.package_name == "ias0220_912345"


def test_nested_zip_is_unpacked_once(tmp_path: Path) -> None:
    up = unpack(FIXTURES / "hostile" / "nested.zip", tmp_path)
    assert up.package_name == "ias0220_912345"
    assert any("nested archive" in f for f in up.flags)


def test_doubly_nested_zip_is_not_unpacked_twice(tmp_path: Path) -> None:
    inner = write_zip(tmp_path / "inner.zip", {"ias0220_912345/package.xml": PKG_XML})
    middle = write_zip(tmp_path / "middle.zip", {"inner.zip": inner.read_bytes()})
    outer = write_zip(tmp_path / "outer.zip", {"middle.zip": middle.read_bytes()})
    up = unpack(outer, tmp_path / "work")
    assert up.files == ["inner.zip"]
    assert up.package_name is None


@pytest.mark.parametrize("name, reason", [
    ("zip-slip.zip", "path traversal"),
    ("absolute-path.zip", "absolute path"),
    ("symlink.zip", "symlink"),
    ("symlink.tar", "symlink"),
    ("hardlink.tar", "hardlink"),
    ("device.tar", "device"),
    ("bomb-ratio.zip", "compression ratio"),
])
def test_hostile_archives_are_rejected(tmp_path: Path, name: str, reason: str) -> None:
    with pytest.raises(UnpackError, match=reason):
        unpack(FIXTURES / "hostile" / name, tmp_path)
    assert not (tmp_path.parent / "evil.py").exists()


def test_limits_on_file_count_and_sizes(tmp_path: Path) -> None:
    archive = write_zip(tmp_path / "many.zip", {f"p/f{i}.txt": b"x" for i in range(12)})
    with pytest.raises(UnpackError, match="too many files"):
        unpack(archive, tmp_path / "a", Limits(max_files=10))
    big = write_zip(tmp_path / "big.zip", {"p/big.bin": b"0123456789" * 200})
    with pytest.raises(UnpackError, match="file too large"):
        unpack(big, tmp_path / "b", Limits(max_file_bytes=1000))
    with pytest.raises(UnpackError, match="too large uncompressed"):
        unpack(big, tmp_path / "c", Limits(max_total_bytes=1500))


def test_build_install_log_and_os_junk_are_ignored_but_reported(tmp_path: Path) -> None:
    up = unpack(fixture("task-2", "extra-build-dir"), tmp_path)
    assert not any(f.startswith(("build/", "install/", "log/")) for f in up.files)
    assert {"build/", "install/", "log/", "ias0220_912345/.DS_Store"} <= set(up.ignored)


def test_macosx_folder_is_ignored(tmp_path: Path) -> None:
    archive = write_zip(tmp_path / "mac.zip", {"__MACOSX/ias0220_912345/._package.xml": b"junk",
                                               "ias0220_912345/package.xml": PKG_XML})
    up = unpack(archive, tmp_path / "work")
    assert up.files == ["ias0220_912345/package.xml"]
    assert up.ignored == ["__MACOSX/"]


def test_unsupported_format(tmp_path: Path) -> None:
    other = tmp_path / "sub.rar"
    other.write_bytes(b"Rar!")
    with pytest.raises(UnpackError, match="unsupported"):
        unpack(other, tmp_path / "work")


def test_safe_member_path() -> None:
    assert str(safe_member_path("./a/b/../c".replace("../", ""))) == "a/b/c"
    for bad in ("../x", "a/../../x", "/etc/passwd", "C:/x", "a\\..\\..\\x"):
        with pytest.raises(UnpackError):
            safe_member_path(bad)


@pytest.mark.parametrize("names, expected", [
    (["ias0220_912345"], ("912345", "ok")),
    (["ias02220_912345"], ("912345", "variant")),
    (["ias_0220_912345"], ("912345", "variant")),
    (["IAS0220_912345"], ("912345", "variant")),
    (["my_package", "submission_ias0220_912345"], ("912345", "variant")),
    (["my_package"], (None, "missing")),
])
def test_student_code_detection(names: list[str], expected: tuple[str | None, str]) -> None:
    assert detect_student_code(names) == expected
