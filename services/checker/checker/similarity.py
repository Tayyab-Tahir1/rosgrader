"""Deterministic source similarity: normalised tokens -> k-gram hashes -> winnowing fingerprints.

Python identifiers defined in the file are renamed (V), comments/whitespace dropped; XML/launch/YAML are
comment-stripped and tokenised. Fingerprints from the template baseline or present in > 60 % of peers
are removed before comparing. Overall score = Jaccard of the remaining fingerprint sets.
"""

from __future__ import annotations

import ast
import builtins
import hashlib
import io
import keyword
import re
import tokenize
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

from .models import SimilarityMatch
from .unpack import open_text
from .xmltext import strip_xml_comments

SOURCE_SUFFIXES = (".py", ".xml", ".launch", ".yaml", ".yml", ".urdf", ".xacro", ".sdf")
BOILERPLATE = {"package.xml", "setup.py", "setup.cfg", "test_copyright.py", "test_flake8.py", "test_pep257.py"}
K, WINDOW = 5, 4
COMMON_SHARE = 0.6
_BUILTINS = set(dir(builtins))


@dataclass
class Fingerprinted:
    ident: str
    files: dict[str, set[int]]

    def all(self) -> set[int]:
        return set().union(*self.files.values()) if self.files else set()


def _defined_names(text: str) -> set[str]:
    try:
        tree = ast.parse(text)
    except (SyntaxError, ValueError, RecursionError, MemoryError):
        return set()
    names: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            names.add(node.name)
        elif isinstance(node, ast.arg):
            names.add(node.arg)
        elif isinstance(node, ast.Name) and isinstance(node.ctx, ast.Store):
            names.add(node.id)
        elif isinstance(node, ast.Attribute) and isinstance(node.ctx, ast.Store):
            names.add(node.attr)
    return names - {"self"}


def python_tokens(text: str) -> list[str]:
    defined = _defined_names(text)
    out: list[str] = []
    try:
        for tok in tokenize.generate_tokens(io.StringIO(text).readline):
            if tok.type in (tokenize.COMMENT, tokenize.NL, tokenize.NEWLINE, tokenize.INDENT,
                            tokenize.DEDENT, tokenize.ENDMARKER):
                continue
            if tok.type == tokenize.NAME and tok.string in defined and not keyword.iskeyword(tok.string) \
                    and tok.string not in _BUILTINS:
                out.append("V")
            elif tok.type == tokenize.STRING and tok.string.lstrip("rbuRBUfF").startswith(('"""', "'''")):
                out.append("DOC")
            else:
                out.append(tok.string)
    except (tokenize.TokenError, IndentationError, SyntaxError):
        return text_tokens(text)
    return out


def text_tokens(text: str) -> list[str]:
    text = strip_xml_comments(text)
    text = re.sub(r"(?m)#.*$", " ", text)
    return re.findall(r"[A-Za-z_][A-Za-z0-9_]*|-?\d+(?:\.\d+)?|\S", text.lower())


def _hash(gram: tuple[str, ...]) -> int:
    return int.from_bytes(hashlib.blake2b("\x1f".join(gram).encode(), digest_size=8).digest(), "big")


def winnow(tokens: list[str], k: int = K, window: int = WINDOW) -> set[int]:
    hashes = [_hash(tuple(tokens[i:i + k])) for i in range(len(tokens) - k + 1)]
    if len(hashes) <= window:
        return set(hashes)
    prints: set[int] = set()
    for i in range(len(hashes) - window + 1):
        prints.add(min(hashes[i:i + window]))
    return prints


def fingerprint_tree(ident: str, root: Path, files: list[str]) -> Fingerprinted:
    result: dict[str, set[int]] = {}
    for rel in files:
        name = PurePosixPath(rel).name
        if name in BOILERPLATE or not name.lower().endswith(SOURCE_SUFFIXES):
            continue
        text = open_text(root / rel)
        tokens = python_tokens(text) if name.endswith(".py") else text_tokens(text)
        prints = winnow(tokens)
        if prints:
            result[rel] = prints
    return Fingerprinted(ident, result)


def _jaccard(a: set[int], b: set[int]) -> float:
    return len(a & b) / len(a | b) if a and b else 0.0


def _excluded(peers: list[Fingerprinted], templates: list[Fingerprinted]) -> set[int]:
    excluded = set().union(*(t.all() for t in templates)) if templates else set()
    if len(peers) >= 3:
        counts: dict[int, int] = {}
        for peer in peers:
            for fp in peer.all():
                counts[fp] = counts.get(fp, 0) + 1
        excluded |= {fp for fp, n in counts.items() if n / len(peers) > COMMON_SHARE}
    return excluded


def compare(subject: Fingerprinted, peers: list[Fingerprinted], templates: list[Fingerprinted],
            threshold: float = 0.5, top: int = 5) -> list[SimilarityMatch]:
    excluded = _excluded(peers, templates)
    mine = {f: p - excluded for f, p in subject.files.items()}
    mine_all = set().union(*mine.values()) if mine else set()
    matches: list[SimilarityMatch] = []
    for peer in peers:
        theirs = {f: p - excluded for f, p in peer.files.items()}
        score = _jaccard(mine_all, set().union(*theirs.values()) if theirs else set())
        if score < threshold:
            continue
        shared = sorted(PurePosixPath(f).name for f, prints in mine.items()
                        if prints and any(_jaccard(prints, other) >= threshold for other in theirs.values()))
        matches.append(SimilarityMatch(peer_id=peer.ident, score=round(score, 3), shared_files=shared))
    matches.sort(key=lambda m: (-m.score, m.peer_id))
    return matches[:top]
