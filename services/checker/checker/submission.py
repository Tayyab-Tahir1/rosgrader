"""Analysis context: an unpacked submission plus cached parses of its files."""

from __future__ import annotations

import posixpath
import re
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from typing import TYPE_CHECKING, Callable

from .pyast import ModuleFacts, analyse_source
from .unpack import Unpacked, open_text

if TYPE_CHECKING:
    from .mjcf import Model


def norm_stem(name: str) -> str:
    """Lower-case stem with separators removed: `Random-Walker.PY` -> `randomwalker`."""
    return re.sub(r"[^a-z0-9]", "", PurePosixPath(name).stem.lower())


@dataclass
class Submission:
    unpacked: Unpacked
    _py: dict[str, ModuleFacts] = field(default_factory=dict)
    _mjcf: dict[str, "Model | None"] = field(default_factory=dict)

    @property
    def root(self) -> Path:
        return self.unpacked.root

    @property
    def files(self) -> list[str]:
        return self.unpacked.files

    @property
    def package_root(self) -> str | None:
        roots = self.unpacked.package_roots
        return roots[0] if roots else None

    def text(self, rel: str) -> str:
        return open_text(self.root / rel)

    def python_files(self) -> list[str]:
        return [f for f in self.files if f.endswith(".py")]

    def py(self, rel: str) -> ModuleFacts:
        if rel not in self._py:
            self._py[rel] = analyse_source(rel, self.text(rel))
        return self._py[rel]

    def find_python(self, filename: str, node_name: str | None = None) -> tuple[str | None, str]:
        """Locate a node script: exact basename, tolerant name, then by node name. Returns (path, how)."""
        candidates = [f for f in self.python_files() if PurePosixPath(f).name != "setup.py"]
        exact = [f for f in candidates if PurePosixPath(f).name == filename]
        if exact:
            return min(exact, key=len), "exact"
        tolerant = [f for f in candidates if norm_stem(f) == norm_stem(filename)]
        if tolerant:
            return min(tolerant, key=len), "tolerant"
        if node_name:
            for rel in candidates:
                if any(name == node_name for name, _ in self.py(rel).node_names):
                    return rel, "by_node_name"
        return None, "missing"

    def mjcf(self, rel: str) -> "Model | None":
        from .mjcf import parse_mjcf

        if rel not in self._mjcf:
            self._mjcf[rel] = parse_mjcf(rel, self.text(rel), self._include_loader(rel))
        return self._mjcf[rel]

    def _include_loader(self, rel: str) -> Callable[[str], str | None]:
        """Resolve `<include file=...>` relative to the including file, only to files of this submission."""
        base = posixpath.dirname(rel)
        known = set(self.files)

        def load(name: str) -> str | None:
            target = posixpath.normpath(posixpath.join(base, name.replace("\\", "/")))
            return self.text(target) if target in known else None

        return load

    def main_mjcf(self) -> tuple[str | None, "Model | None"]:
        """The MJCF file with the most bodies (ties: shortest path)."""
        best: tuple[int, int, str] | None = None
        for rel in self.files:
            if not rel.lower().endswith(".xml") or PurePosixPath(rel).name == "package.xml":
                continue
            model = self.mjcf(rel)
            if model is None:
                continue
            key = (-len(model.bodies), len(rel), rel)
            best = key if best is None or key < best else best
        if best is None:
            return None, None
        return best[2], self.mjcf(best[2])
