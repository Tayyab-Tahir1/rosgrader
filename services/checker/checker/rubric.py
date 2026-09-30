"""Turn check results into rubric answers using the task spec's answer rules."""

from __future__ import annotations

from .checks import worst
from .models import BuildResult, CheckResult, CheckStatus, RubricAnswer
from .spec import ExactTexts, ItemSpec, RowSpec, TaskSpec, exact_texts, row_key

BUILD_STATUS: dict[str, CheckStatus] = {"ok": "pass", "failed": "fail", "timeout": "fail",
                                        "skipped": "skip", "error": "error"}


def build_as_check(build: BuildResult) -> CheckResult:
    return CheckResult(id="build", title="colcon build in sandbox", status=BUILD_STATUS[build.status],
                       summary=f"colcon build: {build.status}" + (f" ({build.reason})" if build.reason else ""))


def _explain(results: list[CheckResult], note: str) -> str:
    parts = [f"{r.summary}" + (f" [{r.evidence[0].path}:{r.evidence[0].line}]"
                               if r.evidence and r.evidence[0].line else "") for r in results]
    if note:
        parts.append(note)
    return " ".join(parts)


def _from_bands(row: RowSpec, by_id: dict[str, CheckResult]) -> tuple[str | None, float, str]:
    assert row.bands is not None
    result = by_id.get(row.bands.check)
    value = result.details.get(row.bands.field) if result else None
    if not isinstance(value, int) or (result is not None and result.status == "error"):
        return None, 0.0, "needs_human"
    for band in row.bands.bands:
        if value <= band.max:
            return band.answer, band.confidence, band.basis
    return None, 0.0, "needs_human"


def answer_row(item: ItemSpec, row: RowSpec, by_id: dict[str, CheckResult],
               texts: ExactTexts | None = None) -> RubricAnswer:
    ids = list(dict.fromkeys(row.checks + ([row.bands.check] if row.bands else [])))
    results = [by_id[c] for c in ids if c in by_id]
    if row.bands is not None:
        answer, confidence, basis = _from_bands(row, by_id)
    elif not results:
        answer, confidence, basis = None, 0.0, "needs_human"
    else:
        rule = row.on.get(worst([r.status for r in results]))
        answer, confidence, basis = (rule.answer, rule.confidence, rule.basis) if rule else (None, 0.0, "needs_human")
    if answer is None:
        basis, confidence = "needs_human", 0.0
    texts = texts or ExactTexts({}, {})
    title, row_text = texts.title(item.item), texts.row(item.item, row.row)
    return RubricAnswer(item_title=title, row=row_text, row_key=row_key(title, row_text), answer=answer,
                        confidence=round(confidence, 2), basis=basis, check_ids=ids,
                        explanation=_explain(results, row.note))


def answer_rubric(spec: TaskSpec, checks: list[CheckResult], build: BuildResult) -> list[RubricAnswer]:
    by_id = {c.id: c for c in checks}
    by_id["build"] = build_as_check(build)
    texts = exact_texts(spec.task_id)
    return [answer_row(item, row, by_id, texts) for item in spec.items if item.kind != "ignore" for row in item.rows]
