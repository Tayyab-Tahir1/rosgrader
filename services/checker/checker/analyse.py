"""End-to-end analysis pipeline: unpack -> static checks -> sandbox build -> similarity -> report."""

from __future__ import annotations

import tempfile
import time
from pathlib import Path

from . import __version__
from .checks import load_all, run_check
from .models import BuildResult, CheckResult, Durations, Report, RubricAnswer, SubmissionInfo
from .report import summary_markdown
from .rubric import answer_rubric
from .sandbox import Runner, SandboxConfig, run_build
from .similarity import Fingerprinted, compare, fingerprint_tree
from .spec import TaskSpec, exact_texts, load_spec, row_key
from .submission import Submission
from .unpack import Limits, Unpacked, UnpackError, sha256_of, unpack

load_all()


def _heading(spec: TaskSpec) -> str:
    return spec.title.split(" — ")[0]


def _submission_info(up: Unpacked) -> SubmissionInfo:
    return SubmissionInfo(sha256=up.sha256, archive_name=up.archive_name, files_count=len(up.files),
                          total_bytes=up.total_bytes, package_name=up.package_name,
                          detected_student_code=up.student_code, tree=up.files,
                          flags=up.flags + [f"ignored: {i}" for i in up.ignored])


def error_report(task_id: str, source: Path, reason: str, check_id: str = "submission.unpack",
                 what: str = "Submission rejected", unpack_s: float = 0.0) -> Report:
    """A schema-valid report for a submission that could not be analysed (every row needs a human)."""
    spec = load_spec(task_id)
    try:
        sha = sha256_of(source) if source.is_file() else ""
    except OSError:
        sha = ""
    info = SubmissionInfo(sha256=sha, archive_name=source.name, files_count=0, total_bytes=0, package_name=None,
                          detected_student_code=None, tree=[], flags=[f"{what.lower()}: {reason}"])
    check = CheckResult(id=check_id, title=what, status="error", summary=f"{what}: {reason}")
    texts = exact_texts(task_id)
    rubric = [RubricAnswer(item_title=texts.title(i.item), row=texts.row(i.item, r.row),
                           row_key=row_key(texts.title(i.item), texts.row(i.item, r.row)), answer=None,
                           confidence=0.0, basis="needs_human", check_ids=[check_id],
                           explanation=f"{what}: {reason}")
              for i in spec.items if i.kind != "ignore" for r in i.rows]
    build = BuildResult(status="skipped", reason=what.lower())
    return Report(status="error", reason=reason, checker_version=__version__, task_id=task_id, submission=info,
                  checks=[check], rubric=rubric, build=build, similarity=[],
                  summary_markdown=summary_markdown(_heading(spec), info, [check], rubric, build, []),
                  durations=Durations(unpack_s=round(unpack_s, 3)))


def _fingerprint_peers(peer_paths: list[Path], workdir: Path, limits: Limits) -> tuple[list[Fingerprinted],
                                                                                       list[Fingerprinted]]:
    peers, templates = [], []
    for idx, path in enumerate(peer_paths):
        ident = path.name.split(".")[0]
        try:
            up = unpack(path, workdir / f"peer{idx}", limits)
        except UnpackError:
            continue
        fp = fingerprint_tree(ident, up.root, up.files, keep_hashes=ident.startswith("_"))
        (templates if ident.startswith("_") else peers).append(fp)
    return peers, templates


def analyse(task_id: str, submission: Path, peer_paths: list[Path] | None = None, build: bool = False,
            sandbox: SandboxConfig | None = None, runner: Runner | None = None,
            limits: Limits | None = None) -> Report:
    spec = load_spec(task_id)
    limits = limits or Limits()
    with tempfile.TemporaryDirectory(prefix="checker-") as tmp:
        work = Path(tmp)
        t0 = time.monotonic()
        try:
            up = unpack(Path(submission), work / "submission", limits)
        except UnpackError as exc:
            return error_report(task_id, Path(submission), str(exc), unpack_s=time.monotonic() - t0)
        t1 = time.monotonic()
        sub = Submission(up)
        checks = [run_check(c.id, c.title, c.kind, sub, c.params, c.optional) for c in spec.checks]
        t2 = time.monotonic()
        if build:
            pkg_dir = up.root / up.package_roots[0] if up.package_roots else None
            build_result = run_build(pkg_dir, up.package_name, sandbox, runner)
        else:
            build_result = BuildResult(status="skipped", reason="build not requested")
        t3 = time.monotonic()
        peers, templates = _fingerprint_peers(list(peer_paths or []), work, limits)
        similarity = compare(fingerprint_tree("submission", up.root, up.files), peers, templates)
        t4 = time.monotonic()
    info = _submission_info(up)
    rubric = answer_rubric(spec, checks, build_result)
    return Report(
        checker_version=__version__, task_id=task_id, submission=info, checks=checks, rubric=rubric,
        build=build_result, similarity=similarity,
        summary_markdown=summary_markdown(_heading(spec), info, checks, rubric, build_result, similarity),
        durations=Durations(unpack_s=round(t1 - t0, 3), static_s=round(t2 - t1, 3), build_s=round(t3 - t2, 3),
                            similarity_s=round(t4 - t3, 3)),
    )
