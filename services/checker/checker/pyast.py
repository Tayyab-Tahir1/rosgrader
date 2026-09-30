"""Static facts about an rclpy module, extracted with `ast` only (student code is never imported)."""

from __future__ import annotations

import ast
import operator
from dataclasses import dataclass, field
from typing import Any

MAX_MAGNITUDE = 1e12  # constants beyond this are never timer periods/topics; stops 9**64**64 chains
LOG_METHODS = {"info", "warn", "warning", "error", "debug", "fatal"}
_BINOPS = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
    ast.FloorDiv: operator.floordiv,
    ast.Pow: operator.pow,
}


@dataclass
class Site:
    line: int
    function: str | None


@dataclass
class Endpoint(Site):
    kind: str  # "publisher" | "subscription"
    topic: str | None
    msg_type: str | None
    var: str | None = None  # attribute/variable the publisher is stored in
    callback: str | None = None


@dataclass
class Timer(Site):
    period: float | None
    period_src: str
    callback: str | None


@dataclass
class CallSite(Site):
    name: str  # dotted callee, e.g. "random.choice", "self.get_logger().info"
    node: ast.Call


@dataclass
class ModuleFacts:
    path: str
    lines: list[str]
    tree: ast.Module | None
    error: str | None = None
    imports: dict[str, str] = field(default_factory=dict)
    constants: dict[str, Any] = field(default_factory=dict)
    node_names: list[tuple[str, Site]] = field(default_factory=list)
    endpoints: list[Endpoint] = field(default_factory=list)
    timers: list[Timer] = field(default_factory=list)
    publishes: list[tuple[str | None, Site]] = field(default_factory=list)
    logs: list[CallSite] = field(default_factory=list)
    calls: list[CallSite] = field(default_factory=list)
    functions: dict[str, ast.FunctionDef] = field(default_factory=dict)

    def excerpt(self, line: int) -> str:
        if 1 <= line <= len(self.lines):
            return self.lines[line - 1].strip()[:160]
        return ""


def dotted(node: ast.AST) -> str:
    """Best-effort dotted name for Name/Attribute/Call chains (`self.get_logger().info`)."""
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        return f"{dotted(node.value)}.{node.attr}"
    if isinstance(node, ast.Call):
        return f"{dotted(node.func)}()"
    return "?"


def normalise_msg_type(name: str | None) -> str | None:
    """`geometry_msgs.msg.Vector3` / `geometry_msgs/msg/Vector3` -> `geometry_msgs/Vector3`."""
    if not name:
        return None
    parts = [p for p in name.replace("/", ".").split(".") if p and p != "msg"]
    return "/".join(parts[-2:]) if len(parts) >= 2 else parts[-1] if parts else None


def safe_eval(node: ast.AST, env: dict[str, Any]) -> Any:
    """Evaluate constant arithmetic (numbers, strings, + - * / ** and known names). Raises ValueError."""
    if isinstance(node, ast.Constant) and isinstance(node.value, (int, float, str)):
        return node.value
    if isinstance(node, ast.Name) and node.id in env:
        return env[node.id]
    if isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name) and node.value.id == "self":
        if node.attr in env:
            return env[node.attr]
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.USub, ast.UAdd)):
        value = safe_eval(node.operand, env)
        return -value if isinstance(node.op, ast.USub) else value
    if isinstance(node, ast.BinOp) and type(node.op) in _BINOPS:
        left, right = safe_eval(node.left, env), safe_eval(node.right, env)
        if isinstance(left, (int, float)) and isinstance(right, (int, float)):
            if isinstance(node.op, ast.Pow) and abs(right) > 64:
                raise ValueError("exponent too large")
            try:
                value = _BINOPS[type(node.op)](left, right)
            except (ZeroDivisionError, OverflowError) as exc:
                raise ValueError(f"not evaluable: {exc}") from exc
            if isinstance(value, complex) or abs(value) > MAX_MAGNITUDE:
                raise ValueError("value out of range")
            return value
    raise ValueError(f"not a constant: {ast.dump(node)[:60]}")


def _callback_name(node: ast.AST | None) -> str | None:
    if isinstance(node, ast.Attribute):
        return node.attr
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Lambda):
        return "<lambda>"
    return None


def _arg(call: ast.Call, index: int, keyword: str) -> ast.AST | None:
    for kw in call.keywords:
        if kw.arg == keyword:
            return kw.value
    return call.args[index] if len(call.args) > index else None


class _Collector(ast.NodeVisitor):
    def __init__(self, facts: ModuleFacts) -> None:
        self.facts = facts
        self.stack: list[str] = []
        self.assign_target: str | None = None

    @property
    def function(self) -> str | None:
        return self.stack[-1] if self.stack else None

    def site(self, node: ast.AST) -> Site:
        return Site(getattr(node, "lineno", 0), self.function)

    def visit_Import(self, node: ast.Import) -> None:
        for alias in node.names:
            self.facts.imports[alias.asname or alias.name.split(".")[0]] = (
                alias.name if alias.asname else alias.name.split(".")[0]
            )

    def visit_ImportFrom(self, node: ast.ImportFrom) -> None:
        for alias in node.names:
            self.facts.imports[alias.asname or alias.name] = f"{node.module or ''}.{alias.name}"

    def visit_FunctionDef(self, node: ast.FunctionDef) -> None:
        self.facts.functions.setdefault(node.name, node)
        self.stack.append(node.name)
        self.generic_visit(node)
        self.stack.pop()

    visit_AsyncFunctionDef = visit_FunctionDef  # type: ignore[assignment]

    def visit_Assign(self, node: ast.Assign) -> None:
        target = node.targets[0] if len(node.targets) == 1 else None
        self.assign_target = _callback_name(target) if target is not None else None
        self._record_constant(target, node.value)
        self.visit(node.value)
        self.assign_target = None
        for tgt in node.targets:
            self.visit(tgt)

    def _record_constant(self, target: ast.AST | None, value: ast.AST) -> None:
        name = _callback_name(target)
        if name is None:
            return
        try:
            self.facts.constants.setdefault(name, safe_eval(value, self.facts.constants))
        except ValueError:
            return

    def visit_Call(self, node: ast.Call) -> None:
        name = dotted(node.func)
        site = self.site(node)
        self.facts.calls.append(CallSite(site.line, site.function, name, node))
        method = name.rsplit(".", 1)[-1]
        handler = getattr(self, f"_on_{method}", None)
        if handler is not None:
            handler(node, site)
        if (method in LOG_METHODS and "get_logger()" in name) or name == "print":
            self.facts.logs.append(CallSite(site.line, site.function, name, node))
        self.generic_visit(node)

    def _resolve_type(self, node: ast.AST | None) -> str | None:
        if node is None:
            return None
        raw = dotted(node)
        head, _, rest = raw.partition(".")
        base = self.facts.imports.get(head, head)
        return normalise_msg_type(f"{base}.{rest}" if rest else base)

    def _resolve_str(self, node: ast.AST | None) -> str | None:
        try:
            value = safe_eval(node, self.facts.constants) if node is not None else None
        except ValueError:
            return None
        return value if isinstance(value, str) else None

    def _on_create_publisher(self, node: ast.Call, site: Site) -> None:
        self.facts.endpoints.append(Endpoint(
            site.line, site.function, "publisher",
            self._resolve_str(_arg(node, 1, "topic")), self._resolve_type(_arg(node, 0, "msg_type")),
            var=self.assign_target,
        ))

    def _on_create_subscription(self, node: ast.Call, site: Site) -> None:
        self.facts.endpoints.append(Endpoint(
            site.line, site.function, "subscription",
            self._resolve_str(_arg(node, 1, "topic")), self._resolve_type(_arg(node, 0, "msg_type")),
            var=self.assign_target, callback=_callback_name(_arg(node, 2, "callback")),
        ))

    def _on_create_timer(self, node: ast.Call, site: Site) -> None:
        period_node = _arg(node, 0, "timer_period_sec")
        try:
            period = float(safe_eval(period_node, self.facts.constants)) if period_node else None
        except (ValueError, TypeError):
            period = None
        src = ast.unparse(period_node) if period_node is not None else ""
        self.facts.timers.append(Timer(site.line, site.function, period, src,
                                       _callback_name(_arg(node, 1, "callback"))))

    def _on_publish(self, node: ast.Call, site: Site) -> None:
        func = node.func
        owner = _callback_name(func.value) if isinstance(func, ast.Attribute) else None
        self.facts.publishes.append((owner, site))

    def _on___init__(self, node: ast.Call, site: Site) -> None:
        callee = dotted(node.func)
        if callee.startswith("super()"):
            self._record_node_name(node, site, 0)
        elif callee.endswith("Node.__init__"):
            self._record_node_name(node, site, 1)

    def _on_Node(self, node: ast.Call, site: Site) -> None:
        self._record_node_name(node, site, 0)

    def _on_create_node(self, node: ast.Call, site: Site) -> None:
        self._record_node_name(node, site, 0)

    def _record_node_name(self, node: ast.Call, site: Site, index: int) -> None:
        value = self._resolve_str(_arg(node, index, "node_name"))
        if value is not None:
            self.facts.node_names.append((value, site))


def _collect_constants(tree: ast.Module, facts: ModuleFacts) -> None:
    """Pre-pass so constants defined after use in the file order (class bodies, __init__) resolve."""
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign) and len(node.targets) == 1:
            name = _callback_name(node.targets[0])
            if name is None:
                continue
            try:
                facts.constants.setdefault(name, safe_eval(node.value, facts.constants))
            except ValueError:
                continue


def analyse_source(path: str, text: str) -> ModuleFacts:
    lines = text.splitlines()
    try:
        tree = ast.parse(text, filename=path)
    except (SyntaxError, ValueError, RecursionError, MemoryError) as exc:  # hostile nesting
        return ModuleFacts(path, lines, None, error=f"syntax error: {exc}")
    facts = ModuleFacts(path, lines, tree)
    for _ in range(2):  # two passes resolve simple chains (A = 2; B = 1 / A)
        _collect_constants(tree, facts)
    _Collector(facts).visit(tree)
    return facts


def functions_reachable(facts: ModuleFacts, start: str | None) -> set[str]:
    """Functions called (as self.x()/x()) transitively from `start`, including itself."""
    seen: set[str] = set()
    todo = [start] if start else []
    while todo:
        name = todo.pop()
        if name in seen or name not in facts.functions:
            continue
        seen.add(name)
        for node in ast.walk(facts.functions[name]):
            if isinstance(node, ast.Call):
                callee = _callback_name(node.func)
                if callee in facts.functions:
                    todo.append(callee)
    return seen
