"""Check registry. A check kind is a function `(Submission, params) -> Outcome`."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Callable

from ..models import CheckResult, CheckStatus, Evidence
from ..submission import Submission


@dataclass
class Outcome:
    status: CheckStatus
    summary: str
    evidence: list[Evidence] = field(default_factory=list)
    details: dict[str, Any] = field(default_factory=dict)


CheckFn = Callable[[Submission, dict[str, Any]], Outcome]
REGISTRY: dict[str, CheckFn] = {}


def register(kind: str) -> Callable[[CheckFn], CheckFn]:
    def wrap(fn: CheckFn) -> CheckFn:
        if kind in REGISTRY:
            raise ValueError(f"duplicate check kind {kind}")
        REGISTRY[kind] = fn
        return fn

    return wrap


def ev(path: str, line: int | None = None, excerpt: str = "") -> Evidence:
    return Evidence(path=path, line=line, excerpt=excerpt[:200])


def worst(statuses: list[CheckStatus]) -> CheckStatus:
    order = ["error", "fail", "warn", "skip", "pass"]
    return min(statuses, key=order.index) if statuses else "skip"


def run_check(check_id: str, title: str, kind: str, sub: Submission, params: dict[str, Any],
              optional: bool = False) -> CheckResult:
    fn = REGISTRY.get(kind)
    if fn is None:
        return CheckResult(id=check_id, title=title, status="error", summary=f"Unknown check kind '{kind}'.")
    try:
        out = fn(sub, params)
    except Exception as exc:  # noqa: BLE001 - one broken check must not sink the report
        return CheckResult(id=check_id, title=title, status="error",
                           summary=f"Check crashed: {type(exc).__name__}: {exc}")
    details = {**out.details, "optional": True} if optional else out.details
    return CheckResult(id=check_id, title=title, status=out.status, summary=out.summary,
                       evidence=out.evidence, details=details)


def load_all() -> None:
    """Import check modules so their kinds register."""
    from . import files, mujoco, package, rosnodes  # noqa: F401
