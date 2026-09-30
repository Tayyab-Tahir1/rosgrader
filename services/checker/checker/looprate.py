"""Publish rates driven by loops instead of timers: `while rclpy.ok(): ...; time.sleep(0.5)` or
`rate = node.create_rate(2)` ... `rate.sleep()`."""

from __future__ import annotations

import ast
from dataclasses import dataclass

from .pyast import ModuleFacts, _callback_name, dotted, functions_reachable, resolve_name, safe_eval


@dataclass
class LoopRate:
    hz: float | None  # None = rate expression not statically resolvable
    src: str
    line: int


def _rate_vars(facts: ModuleFacts) -> dict[str, tuple[float | None, str]]:
    """Variables holding `create_rate(hz)` objects -> (hz, source)."""
    out: dict[str, tuple[float | None, str]] = {}
    for node in ast.walk(facts.tree) if facts.tree else []:
        if isinstance(node, ast.Assign) and isinstance(node.value, ast.Call) \
                and dotted(node.value.func).endswith("create_rate") and node.value.args:
            arg = node.value.args[0]
            try:
                hz: float | None = float(safe_eval(arg, facts.constants))
            except (ValueError, TypeError):
                hz = None
            name = _callback_name(node.targets[0])
            if name:
                out[name] = (hz, ast.unparse(arg))
    return out


def _loop_publishes(facts: ModuleFacts, loop: ast.AST, lines: set[int], publishing: set[str]) -> bool:
    end = getattr(loop, "end_lineno", 0) or 0
    if any(loop.lineno <= line <= end for line in lines):  # type: ignore[attr-defined]
        return True
    for node in ast.walk(loop):
        if isinstance(node, ast.Call):
            callee = _callback_name(node.func)
            if callee in facts.functions and functions_reachable(facts, callee) & publishing:
                return True
    return False


def _sleep_rate(facts: ModuleFacts, loop: ast.AST, rates: dict[str, tuple[float | None, str]]) -> LoopRate | None:
    for node in ast.walk(loop):
        if not isinstance(node, ast.Call):
            continue
        name = resolve_name(facts, dotted(node.func))
        if name == "time.sleep" and node.args:
            src = ast.unparse(node.args[0])
            try:
                period = float(safe_eval(node.args[0], facts.constants))
            except (ValueError, TypeError):
                return LoopRate(None, f"time.sleep({src})", node.lineno)
            return LoopRate(1.0 / period if period > 0 else None, f"time.sleep({src})", node.lineno)
        owner = _callback_name(node.func.value) if isinstance(node.func, ast.Attribute) else None
        if name.endswith(".sleep") and owner in rates:
            hz, src = rates[owner]
            return LoopRate(hz, f"create_rate({src})", node.lineno)
    return None


def loop_rate(facts: ModuleFacts, publishing: set[str], lines: set[int]) -> LoopRate | None:
    """Rate of the first loop that (directly or via a call) publishes and sleeps; None if no such loop."""
    if facts.tree is None:
        return None
    rates = _rate_vars(facts)
    for loop in ast.walk(facts.tree):
        if isinstance(loop, (ast.While, ast.For)) and _loop_publishes(facts, loop, lines, publishing):
            found = _sleep_rate(facts, loop, rates)
            if found is not None:
                return found
    return None
