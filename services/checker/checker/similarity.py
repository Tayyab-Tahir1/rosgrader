"""Deterministic source similarity: normalised tokens -> k-gram hashes -> winnowing fingerprints.

Python identifiers defined in the file are renamed (V), comments/whitespace dropped; XML/launch/YAML are
comment-stripped and tokenised. Fingerprints from the template baseline or present in > 60 % of peers
are removed before comparing. Overall score = Jaccard of the remaining fingerprint sets. Each flagged peer also
carries the matched line ranges (`SimilarityMatch.regions`), built from where the surviving fingerprints sit.
"""

from __future__ import annotations

import ast
import builtins
import hashlib
import io
import keyword
import re
import tokenize
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath

from .models import SimilarityMatch, SimilarityRegion
from .unpack import open_text
from .xmltext import strip_xml_comments

SOURCE_SUFFIXES = (".py", ".xml", ".launch", ".yaml", ".yml", ".urdf", ".xacro", ".sdf")
BOILERPLATE = {"package.xml", "setup.py", "setup.cfg", "test_copyright.py", "test_flake8.py", "test_pep257.py"}
K, WINDOW = 5, 4
COMMON_SHARE = 0.6
MAX_REGIONS = 50
MAX_PAIRS = 64  # occurrence pairs per fingerprint; beyond it (boilerplate) the n-th occurrences pair with each other
MIN_REGION_TOKENS = K + WINDOW - 1  # shortest copy winnowing is guaranteed to fingerprint
_BUILTINS = set(dir(builtins))


Located = tuple[str, int, int]  # token, first line, last line (1-based)
Gram = tuple[int, int, int]  # token index, first line, last line of the k-gram


@dataclass
class Fingerprinted:
    ident: str
    files: dict[str, set[int]]
    positions: dict[str, dict[int, list[Gram]]] = field(default_factory=dict)
    #: first line of every token, per file (edge trimming of regions)
    token_lines: dict[str, list[int]] = field(default_factory=dict)
    #: hash of every k-gram, per file (only kept when asked: marks starter code in the subject)
    hashes: dict[str, list[int]] = field(default_factory=dict)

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


def python_tokens_located(text: str) -> list[Located]:
    defined = _defined_names(text)
    out: list[Located] = []
    try:
        for tok in tokenize.generate_tokens(io.StringIO(text).readline):
            if tok.type in (tokenize.COMMENT, tokenize.NL, tokenize.NEWLINE, tokenize.INDENT,
                            tokenize.DEDENT, tokenize.ENDMARKER):
                continue
            if tok.type == tokenize.NAME and tok.string in defined and not keyword.iskeyword(tok.string) \
                    and tok.string not in _BUILTINS:
                word = "V"
            elif tok.type == tokenize.STRING and tok.string.lstrip("rbuRBUfF").startswith(('"""', "'''")):
                word = "DOC"
            else:
                word = tok.string
            out.append((word, tok.start[0], tok.end[0]))
    except (tokenize.TokenError, IndentationError, SyntaxError):
        return text_tokens_located(text)
    return out


def python_tokens(text: str) -> list[str]:
    return [word for word, _, _ in python_tokens_located(text)]


_TEXT_TOKEN = re.compile(r"[A-Za-z_][A-Za-z0-9_]*|-?\d+(?:\.\d+)?|\S")


def text_tokens_located(text: str) -> list[Located]:
    text = strip_xml_comments(text, keep_newlines=True, separate=True)
    text = re.sub(r"(?m)#.*$", " ", text)
    lower = text.lower()
    out: list[Located] = []
    line, cursor = 1, 0
    for found in _TEXT_TOKEN.finditer(lower):
        line += lower.count("\n", cursor, found.start())
        cursor = found.start()
        out.append((found.group(), line, line))  # every token matches without a newline inside
    return out


def text_tokens(text: str) -> list[str]:
    return [word for word, _, _ in text_tokens_located(text)]


def _hash(gram: tuple[str, ...]) -> int:
    return int.from_bytes(hashlib.blake2b("\x1f".join(gram).encode(), digest_size=8).digest(), "big")


def _gram_hashes(tokens: list[str], k: int = K) -> list[int]:
    return [_hash(tuple(tokens[i:i + k])) for i in range(len(tokens) - k + 1)]


def _select(hashes: list[int], window: int = WINDOW) -> set[int]:
    if len(hashes) <= window:
        return set(hashes)
    return {min(hashes[i:i + window]) for i in range(len(hashes) - window + 1)}


def winnow(tokens: list[str], k: int = K, window: int = WINDOW) -> set[int]:
    return _select(_gram_hashes(tokens, k), window)


def _positions(located: list[Located], hashes: list[int], prints: set[int]) -> dict[int, list[Gram]]:
    """Where every k-gram whose hash survived winnowing starts, with its line span."""
    found: dict[int, list[Gram]] = {}
    for index, digest in enumerate(hashes):
        if digest in prints:
            found.setdefault(digest, []).append((index, located[index][1], located[index + K - 1][2]))
    return found


def fingerprint_tree(ident: str, root: Path, files: list[str], keep_hashes: bool = True) -> Fingerprinted:
    result: dict[str, set[int]] = {}
    positions: dict[str, dict[int, list[Gram]]] = {}
    token_lines: dict[str, list[int]] = {}
    all_hashes: dict[str, list[int]] = {}
    for rel in files:
        name = PurePosixPath(rel).name
        if name in BOILERPLATE or not name.lower().endswith(SOURCE_SUFFIXES):
            continue
        text = open_text(root / rel)
        located = python_tokens_located(text) if name.endswith(".py") else text_tokens_located(text)
        hashes = _gram_hashes([word for word, _, _ in located])
        prints = _select(hashes)
        if prints:
            result[rel] = prints
            positions[rel] = _positions(located, hashes, prints)
            token_lines[rel] = [line for _, line, _ in located]
            if keep_hashes:
                all_hashes[rel] = hashes
    return Fingerprinted(ident, result, positions, token_lines, all_hashes)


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


@dataclass
class _Run:
    """Matched k-grams that are contiguous on both sides, grown one chain at a time."""
    file: str
    peer_file: str
    lines: list[int]
    peer_lines: list[int]
    tokens: set[int] = field(default_factory=set)
    peer_tokens: set[int] = field(default_factory=set)
    #: range of token offsets (peer index - own index) the run was built from
    shift: list[int] = field(default_factory=lambda: [0, 0])

    def touches(self, other: "_Run") -> bool:
        """Overlapping or adjacent lines on both sides, and an alignment that moved only a little (an edit, not a
        look-alike statement elsewhere in the file)."""
        return other.shift[0] >= self.shift[0] - MAX_SHIFT and other.shift[1] <= self.shift[1] + MAX_SHIFT \
            and other.lines[0] <= self.lines[1] + 1 and other.lines[1] >= self.lines[0] - 1 \
            and other.peer_lines[0] <= self.peer_lines[1] + 1 and other.peer_lines[1] >= self.peer_lines[0] - 1

    def absorb(self, other: "_Run") -> None:
        self.lines = [min(self.lines[0], other.lines[0]), max(self.lines[1], other.lines[1])]
        self.peer_lines = [min(self.peer_lines[0], other.peer_lines[0]), max(self.peer_lines[1], other.peer_lines[1])]
        self.tokens |= other.tokens
        self.peer_tokens |= other.peer_tokens
        self.shift = [min(self.shift[0], other.shift[0]), max(self.shift[1], other.shift[1])]


CHAIN_GAP = 2 * K  # tokens between two fingerprint hits of one alignment before it counts as two copies
MAX_SHIFT = 60  # tokens an alignment may move (inserted or deleted code) and still be the same copy
MAX_CHAINS = 400  # alignments kept per file pair (the largest); bounds the work on files made of repeated blocks


def _blocked_prefix(subject: Fingerprinted, template_grams: set[int], file: str) -> list[int] | None:
    """prefix[i] = number of the first i tokens of `file` that sit in a k-gram of the starter code."""
    hashes = subject.hashes.get(file)
    if not template_grams or not hashes:
        return None
    tokens = len(subject.token_lines.get(file, []))
    flags = [0] * (tokens + 1)
    for i, digest in enumerate(hashes):
        if digest in template_grams:
            for t in range(i, i + K):
                flags[t] = 1
    prefix = [0]
    for t in range(tokens):
        prefix.append(prefix[-1] + flags[t])
    return prefix


def _file_runs(subject: Fingerprinted, peer: Fingerprinted, file: str, peer_file: str,
               excluded: set[int], blocked: list[int] | None, template_grams: set[int] | None = None) -> list[_Run]:
    shared = (subject.files[file] & peer.files[peer_file]) - excluded
    own_hashes = subject.hashes.get(file) if template_grams else None
    by_diagonal: dict[int, list[tuple[int, int, int, int, int]]] = {}
    for digest in shared:
        mine = sorted(subject.positions.get(file, {}).get(digest, []))
        theirs = sorted(peer.positions.get(peer_file, {}).get(digest, []))
        # a repeated statement pairs with several places: each pairing is its own alignment
        pairs = [(a, b) for a in mine for b in theirs] if len(mine) * len(theirs) <= MAX_PAIRS else list(zip(mine, theirs))
        for a, b in pairs:
            if own_hashes is not None and own_hashes[a[0]] in template_grams:  # a k-gram of the starter code, whichever way winnowing picked it
                continue
            by_diagonal.setdefault(b[0] - a[0], []).append((a[0], a[1], a[2], b[1], b[2]))
    chains: list[_Run] = []
    for diagonal, hits in by_diagonal.items():
        current: _Run | None = None
        last_end = 0
        for index, first, last, peer_first, peer_last in sorted(hits):
            # a new copy starts after a real gap, or when starter code sits between the two hits
            gap_blocked = blocked is not None and current is not None and blocked[min(index, len(blocked) - 1)] - blocked[min(last_end, len(blocked) - 1)] > 0
            if current is None or index - last_end > CHAIN_GAP or gap_blocked:
                current = _Run(file, peer_file, [first, last], [peer_first, peer_last], shift=[diagonal, diagonal])
                chains.append(current)
            current.absorb(_Run(file, peer_file, [first, last], [peer_first, peer_last],
                                set(range(index, index + K)), set(range(index + diagonal, index + diagonal + K)), [diagonal, diagonal]))
            last_end = index + K
    # a chain too short to be a region is a look-alike statement, not part of a copy: it must not bridge two copies
    chains = [c for c in chains if len(c.tokens) >= MIN_REGION_TOKENS]
    chains = sorted(chains, key=lambda c: (-len(c.tokens), c.lines[0], c.peer_lines[0]))[:MAX_CHAINS]
    # small edits shift the alignment: chains that continue each other on both sides are one copy.
    # Sweep by start line: a run that ended before the current chain starts can never touch it again.
    runs: list[_Run] = []
    active: list[_Run] = []
    for chain in sorted(chains, key=lambda c: (c.lines[0], c.peer_lines[0])):
        active = [run for run in active if run.lines[1] >= chain.lines[0] - 1]
        target = next((run for run in active if run.touches(chain)), None)
        if target is None:
            runs.append(chain)
            active.append(chain)
        else:
            target.absorb(chain)
    return runs


def _line_totals(token_lines: list[int]) -> dict[int, int]:
    total: dict[int, int] = {}
    for line in token_lines:
        total[line] = total.get(line, 0) + 1
    return total


def _trim(first: int, last: int, tokens: set[int], token_lines: list[int], total: dict[int, int],
          blocked_lines: set[int] | None = None) -> tuple[int, int]:
    """Drop edge lines that the run covers with fewer than half of their tokens (the last k-gram reaches into the
    next statement) or that are starter code."""
    if not tokens or not token_lines:
        return first, last
    covered: dict[int, int] = {}
    # winnowing may start the first selected k-gram up to WINDOW - 1 tokens into a copy (and end as much before its end):
    # those tokens count as covered, otherwise a short first line would be trimmed although it was copied
    slack = range(min(tokens) - (WINDOW - 1), min(tokens)), range(max(tokens) + 1, max(tokens) + WINDOW)
    for t in (*tokens, *slack[0], *slack[1]):
        if 0 <= t < len(token_lines):
            covered[token_lines[t]] = covered.get(token_lines[t], 0) + 1

    def weak(line: int) -> bool:
        return (blocked_lines is not None and line in blocked_lines) or covered.get(line, 0) * 2 < total.get(line, 0)

    while first < last and weak(first):
        first += 1
    while last > first and weak(last):
        last -= 1
    return first, last


def _drop_contained(runs: list[_Run]) -> list[_Run]:
    """Sort-based pass: a run lying inside the line range of an earlier (longer or equal-start) run of the same file
    pair adds nothing to the subject's highlighting."""
    kept: list[_Run] = []
    reach: dict[tuple[str, str], int] = {}
    for run in sorted(runs, key=lambda r: (r.file, r.peer_file, r.lines[0], -r.lines[1], -len(r.tokens))):
        key = (run.file, run.peer_file)
        if run.lines[1] <= reach.get(key, 0):
            continue
        reach[key] = run.lines[1]
        kept.append(run)
    return kept


def _regions(subject: Fingerprinted, peer: Fingerprinted, excluded: set[int],
             template_grams: set[int] | None = None) -> list[SimilarityRegion]:
    """Line ranges where `subject` and `peer` hold the same (non-template, non-common) code."""
    runs: list[_Run] = []
    blocked_lines: dict[str, set[int]] = {}
    for file in subject.files:
        blocked = _blocked_prefix(subject, template_grams or set(), file)
        if blocked is not None:
            lines = subject.token_lines[file]
            per_line: dict[int, list[int]] = {}
            for t, line in enumerate(lines):
                per_line.setdefault(line, [0, 0])
                per_line[line][0] += 1
                per_line[line][1] += blocked[t + 1] - blocked[t]
            blocked_lines[file] = {line for line, (n, b) in per_line.items() if b * 2 >= n}
        for peer_file in peer.files:
            runs.extend(_file_runs(subject, peer, file, peer_file, excluded, blocked, template_grams))
    kept = [run for run in runs if len(run.tokens) >= MIN_REGION_TOKENS]
    totals = {("s", f): _line_totals(lines) for f, lines in subject.token_lines.items()}
    totals.update({("p", f): _line_totals(lines) for f, lines in peer.token_lines.items()})
    for run in kept:
        run.lines = list(_trim(run.lines[0], run.lines[1], run.tokens, subject.token_lines.get(run.file, []),
                               totals.get(("s", run.file), {}), blocked_lines.get(run.file)))
        run.peer_lines = list(_trim(run.peer_lines[0], run.peer_lines[1], run.peer_tokens,
                                    peer.token_lines.get(run.peer_file, []), totals.get(("p", run.peer_file), {})))
    kept = _drop_contained(kept)
    kept.sort(key=lambda run: (-len(run.tokens), run.file, run.lines[0], run.peer_file))
    regions = [SimilarityRegion(file=run.file, lines=(run.lines[0], run.lines[1]), peer_file=run.peer_file,
                                peer_lines=(run.peer_lines[0], run.peer_lines[1]), tokens=len(run.tokens))
               for run in kept[:MAX_REGIONS]]
    regions.sort(key=lambda r: (r.file, r.lines[0], r.lines[1], r.peer_file, r.peer_lines))
    return regions


def compare(subject: Fingerprinted, peers: list[Fingerprinted], templates: list[Fingerprinted],
            threshold: float = 0.5, top: int = 5) -> list[SimilarityMatch]:
    excluded = _excluded(peers, templates)
    template_grams = set().union(*(set().union(*t.hashes.values()) for t in templates if t.hashes)) if templates else set()
    mine = {f: p - excluded for f, p in subject.files.items()}
    mine_all = set().union(*mine.values()) if mine else set()
    matches: list[SimilarityMatch] = []
    by_ident: dict[str, Fingerprinted] = {}
    for peer in peers:
        theirs = {f: p - excluded for f, p in peer.files.items()}
        score = _jaccard(mine_all, set().union(*theirs.values()) if theirs else set())
        if score < threshold:
            continue
        shared = sorted(PurePosixPath(f).name for f, prints in mine.items()
                        if prints and any(_jaccard(prints, other) >= threshold for other in theirs.values()))
        matches.append(SimilarityMatch(peer_id=peer.ident, score=round(score, 3), shared_files=shared))
        by_ident[peer.ident] = peer
    matches.sort(key=lambda m: (-m.score, m.peer_id))
    top_matches = matches[:top]
    for match in top_matches:  # regions only for the matches that are returned
        match.regions = _regions(subject, by_ident[match.peer_id], excluded, template_grams)
    return top_matches
