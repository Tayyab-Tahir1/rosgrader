from __future__ import annotations

import base64
import struct
from pathlib import Path

from checker.images import is_image_name, sniff_image

# 1x1 baseline JPEG
JPEG_1X1 = base64.b64decode(
    "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////"
    "////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=")


def test_png_gif_bmp_jpeg_headers(tmp_path: Path) -> None:
    png = b"\x89PNG\r\n\x1a\n" + struct.pack(">I", 13) + b"IHDR" + struct.pack(">II", 640, 480) + b"\x08\x02\x00\x00\x00"
    gif = b"GIF89a" + struct.pack("<HH", 32, 16) + b"\x00" * 8
    bmp = b"BM" + b"\x00" * 16 + struct.pack("<ii", 10, -20) + b"\x00" * 8
    cases = {"a.png": (png, "png", 640, 480), "b.gif": (gif, "gif", 32, 16), "c.bmp": (bmp, "bmp", 10, 20),
             "d.jpg": (JPEG_1X1, "jpeg", 1, 1)}
    for name, (data, fmt, width, height) in cases.items():
        (tmp_path / name).write_bytes(data)
        info = sniff_image(tmp_path / name)
        assert (info.format, info.width, info.height) == (fmt, width, height), name


def test_unknown_bytes(tmp_path: Path) -> None:
    (tmp_path / "x.png").write_bytes(b"not an image")
    info = sniff_image(tmp_path / "x.png")
    assert info.format is None and info.bytes == 12


def test_image_names() -> None:
    assert is_image_name("a/B.JPEG") and is_image_name("x.png") and not is_image_name("x.py")
