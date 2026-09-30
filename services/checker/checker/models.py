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


class RubricAnswer(_Model):
    item_title: str = Field(description="Form item title, original whitespace kept")
    row: str | None = Field(description="Grid row text; null for non-grid choice items")
    row_key: str = Field(description="'<item title> [<row>]' as Google Sheets names the column")
    answer: str | None = Field(description="One of the item's option strings exactly, or null")
    confidence: float = Field(ge=0.0, le=1.0)
    basis: Basis
    check_ids: list[str] = Field(default_factory=list)
    explanation: str = ""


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


class SimilarityMatch(_Model):
    peer_id: str
    score: float = Field(ge=0.0, le=1.0)
    shared_files: list[str] = Field(default_factory=list)


class Durations(_Model):
    unpack_s: float = 0.0
    static_s: float = 0.0
    build_s: float = 0.0
    similarity_s: float = 0.0


class Report(_Model):
    checker_version: str
    task_id: str
    submission: SubmissionInfo
    checks: list[CheckResult]
    rubric: list[RubricAnswer]
    build: BuildResult
    similarity: list[SimilarityMatch]
    summary_markdown: str
    durations: Durations
