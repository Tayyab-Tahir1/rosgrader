"""Regressions for hostile inputs found in review: hangs, quadratic parsing, memory, corrupt archives."""

from __future__ import annotations

import io
import tarfile
import time
from pathlib import Path

import pytest

from checker.analyse import analyse
from checker.checks import REGISTRY, load_all
from checker.mjcf import parse_mjcf
from checker.pyast import analyse_source
from checker.sandbox import RunResult, SandboxConfig, interpret, subprocess_runner
from checker.similarity import text_tokens
from checker.unpack import Limits, UnpackError, unpack

from .conftest import FIXTURES, write_zip

load_all()
PKG_XML = b"<package format='3'><name>ias0220_912345</name></package>"


def test_self_parenting_duplicate_body_names_terminate(make_pkg) -> None:
    xml = ('<mujoco><worldbody><body name="base_body"><body name="left_wheel" pos="0 0.1 0">'
           '<body name="left_wheel"/></body><body name="right_wheel" pos="0 -0.1 0"/></body></worldbody></mujoco>')
    model = parse_mjcf("r.xml", xml)
    assert model is not None and any("duplicate body name" in w for w in model.warnings)
    out = REGISTRY["mujoco.wheel_spacing"](make_pkg({"p/xml/r.xml": xml}), {"expected": 0.2})
    assert out.status == "pass"


def test_constant_chains_do_not_hang_or_crash() -> None:
    src = "A = 9 ** 64\nB = A ** 64\nC = B ** 64\nD = C ** 64\nP = 1e300 ** 2\n" + \
          "".join(f"X{i + 1} = X{i} * X{i}\n" for i in range(60)).replace("X0 * X0", "7 * 7")
    start = time.monotonic()
    facts = analyse_source("c.py", src + "T = 0.5\n")
    assert time.monotonic() - start < 2
    assert facts.constants["T"] == 0.5 and "B" not in facts.constants and "P" not in facts.constants


def test_self_referencing_list_name(make_pkg) -> None:
    body = "import random\nV = V\nx = random.choice(V)\n"
    sub = make_pkg({"ias0220_912345/ias0220_912345/random_walker.py": body})
    assert REGISTRY["ros.random_values"](sub, {"file": "random_walker.py"}).status == "warn"  # unresolved


def test_unterminated_comments_are_linear() -> None:
    start = time.monotonic()
    text_tokens("<!--" * 200_000)
    assert time.monotonic() - start < 2


def test_mjcf_line_numbering_is_linear_and_skips_comments() -> None:
    bodies = "".join(f'<body name="b{i}"><geom size="0.1"/></body>\n' for i in range(20_000))
    start = time.monotonic()
    model = parse_mjcf("big.xml", f"<mujoco><worldbody>\n{bodies}</worldbody></mujoco>")
    assert time.monotonic() - start < 5 and model is not None and model.bodies["b19999"].line == 20_001
    commented = parse_mjcf("c.xml", '<mujoco>\n<!-- <body name="x"> -->\n<worldbody>\n<body name="real"/>'
                                    '</worldbody></mujoco>')
    assert commented is not None and commented.bodies["real"].line == 4


@pytest.mark.parametrize("attrs", ['contype="x"', 'mass="abc"', 'mass="inf"', 'size="1e999"'])
def test_bad_numeric_attributes_do_not_break_parsing(attrs: str) -> None:
    model = parse_mjcf("r.xml", f'<mujoco><worldbody><body name="b"><geom {attrs}/></body></worldbody></mujoco>')
    assert model is not None and "b" in model.bodies


def test_deep_body_nesting_is_bounded() -> None:
    xml = "<mujoco><worldbody>" + "<body>" * 500 + "</body>" * 500 + "</worldbody></mujoco>"
    model = parse_mjcf("deep.xml", xml)
    assert model is not None and len(model.bodies) <= 70


def test_million_entry_tar_is_rejected_quickly(tmp_path: Path) -> None:
    archive = tmp_path / "many.tar.gz"
    with tarfile.open(archive, "w:gz") as tf:
        for i in range(20_000):
            tf.addfile(tarfile.TarInfo(f"p/{i}"), io.BytesIO(b""))
    with pytest.raises(UnpackError, match="too many files"):
        unpack(archive, tmp_path / "w", Limits(max_files=100))


def _corrupt_zip(tmp_path: Path) -> Path:
    good = write_zip(tmp_path / "ok.zip", {"p/package.xml": PKG_XML * 50})
    data = bytearray(good.read_bytes())
    data[40:60] = b"\xff" * 20  # garbage inside the deflate stream
    bad = tmp_path / "bad.zip"
    bad.write_bytes(bytes(data))
    return bad


def _truncated_tgz(tmp_path: Path) -> Path:
    archive = tmp_path / "t.tgz"
    with tarfile.open(archive, "w:gz") as tf:
        info = tarfile.TarInfo("p/package.xml")
        info.size = len(PKG_XML)
        tf.addfile(info, io.BytesIO(PKG_XML))
    cut = tmp_path / "cut.tgz"
    cut.write_bytes(archive.read_bytes()[:40])
    return cut


def _file_dir_clash(tmp_path: Path) -> Path:
    return write_zip(tmp_path / "clash.zip", {"p/a": b"x", "p/a/b": b"y"})


def _encrypted_like(tmp_path: Path) -> Path:
    path = write_zip(tmp_path / "enc.zip", {"p/package.xml": PKG_XML})
    data = bytearray(path.read_bytes())
    data[6] |= 0x01  # local header "encrypted" flag
    idx = data.find(b"PK\x01\x02")
    data[idx + 8] |= 0x01  # central directory flag
    path.write_bytes(bytes(data))
    return path


@pytest.mark.parametrize("make", [_corrupt_zip, _truncated_tgz, _file_dir_clash, _encrypted_like])
def test_corrupt_archives_give_a_rejected_report(tmp_path: Path, make) -> None:
    report = analyse("task-2", make(tmp_path))
    assert report.checks[0].id == "submission.unpack" and report.checks[0].status == "error"


def test_corrupt_peer_is_skipped(tmp_path: Path) -> None:
    report = analyse("task-2", FIXTURES / "task-2" / "good.zip", [_corrupt_zip(tmp_path)])
    assert report.similarity == [] and report.checks[0].id != "submission.unpack"


def test_nested_archive_in_subfolder_lands_at_root(tmp_path: Path) -> None:
    inner = write_zip(tmp_path / "inner.zip", {"sub/ias0220_912345/package.xml": PKG_XML})
    outer = write_zip(tmp_path / "outer.zip", {"sub/inner.zip": inner.read_bytes()})
    assert unpack(outer, tmp_path / "w").files == ["sub/ias0220_912345/package.xml"]


def test_nested_archive_shares_the_size_budget(tmp_path: Path) -> None:
    inner = write_zip(tmp_path / "inner.zip", {"p/a.bin": bytes(range(256)) * 8})
    outer = write_zip(tmp_path / "outer.zip", {"inner.zip": inner.read_bytes()})
    with pytest.raises(UnpackError, match="too large"):
        unpack(outer, tmp_path / "w", Limits(max_total_bytes=inner.stat().st_size + 1000))


def test_symlinked_directory_is_flagged(tmp_path: Path) -> None:
    root = tmp_path / "sub"
    (root / "p").mkdir(parents=True)
    (root / "p" / "package.xml").write_bytes(PKG_XML)
    (root / "p" / "etc").symlink_to("/etc")
    up = unpack(root, tmp_path / "w")
    assert up.files == ["p/package.xml"] and any("symlinked directory" in f for f in up.flags)


def test_student_output_cannot_fake_a_sandbox_skip() -> None:
    cfg = SandboxConfig(bwrap="/usr/bin/bwrap")
    spoof = RunResult(1, "Starting >>> p\nbwrap: setting up uid map: Permission denied\nOperation not permitted\n")
    assert interpret(spoof, 1.0, cfg).status == "failed"
    real = RunResult(1, "bwrap: setting up uid map: Permission denied\n")
    assert interpret(real, 1.0, cfg).status == "skipped"


def test_runner_keeps_only_the_output_tail() -> None:
    result = subprocess_runner(["python3", "-c", "import sys\nfor i in range(300000): print('x' * 20, i)"],
                               30.0, None)
    assert result.returncode == 0 and len(result.output) <= 1024 * 1024 + 65536
    assert result.output.rstrip().endswith("299999")


def test_runner_timeout_kills_process_group() -> None:
    result = subprocess_runner(["python3", "-c", "import time; print('start', flush=True); time.sleep(60)"],
                               1.0, None)
    assert result.timed_out and "start" in result.output

