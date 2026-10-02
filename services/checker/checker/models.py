"""Report contract (pydantic v2). `report.schema.json` is generated from `Report`."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

CheckStatus = Literal["pass", "fail", "warn", "skip", "error"]
BuildStatus = Literal["ok", "failed", "timeout", "skipped", "error"]
Basis = Literal["auto", "needs_human"]


class _Model(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Evidence(_Model):
    path: str = Field(description="Path relative to the submission root")
    line: int | None = Field(default=None, description="1-based line number, if known")
    excerpt: str = Field(default="", description="Short source excerpt or observation")


class CheckResult(_Model):
    id: str
    title: str
    status: CheckStatus
    summary: str = Field(description="One human-readable sentence")
    evidence: list[Evidence] = Field(default_factory=list)
    details: dict[str, Any] = Field(default_factory=dict)


def norm_ws(text: str) -> str:
    """Collapse runs of whitespace and strip (form titles carry trailing '  \\n' etc.)."""
    return " ".join(text.split())


class RubricAnswer(_Model):
    item_title: str = Field(description="Form item title, original whitespace kept")
    row: str | None = Field(description="Grid row text; null for non-grid choice items")
    row_key: str = Field(description="'<item title> [<row>]' as Google Sheets names the column (exact)")
    row_key_norm: str = Field(default="", description="row_key with whitespace collapsed + stripped; match on this")
    answer: str | None = Field(description="One of the item's option strings exactly, or null")
    confidence: float = Field(ge=0.0, le=1.0)
    basis: Basis
    check_ids: list[str] = Field(default_factory=list)
    explanation: str = ""

    def model_post_init(self, _context: Any) -> None:
        if not self.row_key_norm:
            self.row_key_norm = norm_ws(self.row_key)


class SubmissionInfo(_Model):
    sha256: str
    archive_name: str
    files_count: int
    total_bytes: int
    package_name: str | None
    detected_student_code: str | None
    tree: list[str]
    flags: list[str] = Field(default_factory=list, description="Unpack observations")


class BuildResult(_Model):
    status: BuildStatus
    reason: str = ""
    duration_s: float = 0.0
    log_tail: str = ""
    details: dict[str, Any] = Field(default_factory=dict, description="e.g. {cgroup: bool, cgroup_note}")


class SimilarityRegion(_Model):
    file: str = Field(description="This submission's file (path relative to the submission root)")
    lines: tuple[int, int] = Field(description="1-based inclusive [start, end] line range in `file`")
    peer_file: str = Field(description="The peer's file holding the same code")
    peer_lines: tuple[int, int] = Field(description="1-based inclusive [start, end] line range in `peer_file`")
    tokens: int = Field(ge=1, description="Matched normalised tokens in the range")


class SimilarityMatch(_Model):
    peer_id: str
    score: float = Field(ge=0.0, le=1.0)
    shared_files: list[str] = Field(default_factory=list)
    regions: list[SimilarityRegion] = Field(
        default_factory=list,
        description="Matched line ranges, sorted by file and start line, at most 50 per peer (additive, since 0.2.0)")


class Durations(_Model):
    unpack_s: float = 0.0
    static_s: float = 0.0
    build_s: float = 0.0
    similarity_s: float = 0.0


SCHEMA_VERSION = "1"


class Report(_Model):
    schema_version: str = Field(default=SCHEMA_VERSION, description="Additive changes keep it; breaking ones bump it")
    status: Literal["ok", "error"] = Field(default="ok", description="error = rejected / timed out / crashed")
    reason: str = Field(default="", description="Why status is error, e.g. 'timeout'")
    checker_version: str
    task_id: str
    submission: SubmissionInfo
    checks: list[CheckResult]
    rubric: list[RubricAnswer]
    build: BuildResult
    similarity: list[SimilarityMatch]
    summary_markdown: str
    durations: Durations
