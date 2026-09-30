"""Human-readable markdown summary of a report."""

from __future__ import annotations

from .models import BuildResult, CheckResult, RubricAnswer, SimilarityMatch, SubmissionInfo

STATUS_TAG = {"fail": "FAIL", "warn": "WARN", "error": "ERROR"}


def _where(check: CheckResult) -> str:
    for evidence in check.evidence:
        if evidence.line:
            return f" (`{evidence.path}:{evidence.line}`)"
    return ""


def _size(num: int) -> str:
    return f"{num / 1024:.1f} kB" if num < 1024 * 1024 else f"{num / 1024 / 1024:.1f} MB"


def summary_markdown(heading: str, sub: SubmissionInfo, checks: list[CheckResult], rubric: list[RubricAnswer],
                     build: BuildResult, similarity: list[SimilarityMatch]) -> str:
    auto = [r for r in rubric if r.basis == "auto"]
    human = [r for r in rubric if r.basis == "needs_human"]
    counts = {s: sum(1 for c in checks if c.status == s) for s in ("pass", "warn", "fail", "skip", "error")}
    code = f" (student code {sub.detected_student_code})" if sub.detected_student_code else " (no student code found)"
    lines = [
        f"## {heading} — auto-analysis",
        f"- Package `{sub.package_name or 'not found'}`{code} · {sub.files_count} files · {_size(sub.total_bytes)}",
        f"- {len(auto)}/{len(rubric)} rubric rows answered automatically, {len(human)} need a human",
        "- Checks: " + " · ".join(f"{n} {s}" for s, n in counts.items() if n),
        f"- Build: {build.status}" + (f" — {build.reason}" if build.reason else ""),
    ]
    if similarity:
        top = ", ".join(f"{m.peer_id} {m.score:.0%}" for m in similarity)
        lines.append(f"- Similarity: {top}")
    problems = [c for c in checks if c.status in STATUS_TAG and not c.details.get("optional")]
    optional_missed = [c.title for c in checks if c.details.get("optional") and c.status != "pass"]
    if optional_missed:
        lines.append(f"- Optional/bonus not met: {', '.join(optional_missed)}")
    if problems:
        lines += ["", "### Problems found"]
        lines += [f"- **{STATUS_TAG[c.status]}** {c.title}: {c.summary}{_where(c)}" for c in problems]
    if human:
        lines += ["", "### Needs a human"]
        for row in human:
            label = row.row if row.row is not None else row.item_title.strip()
            hint = f" — suggested: {row.answer}" if row.answer else ""
            lines.append(f"- {label.strip()}{hint}")
    if sub.flags:
        lines += ["", "### Unpack notes"] + [f"- {flag}" for flag in sub.flags]
    return "\n".join(lines) + "\n"
