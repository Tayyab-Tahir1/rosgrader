"""rclpy node checks based on static AST facts (see `pyast.py`)."""

from __future__ import annotations

import ast
import re
from typing import Any, Iterable

from ..looprate import loop_rate
from ..pyast import (Endpoint, ModuleFacts, dotted, functions_reachable, normalise_msg_type, resolve_name,
                     safe_eval)
from ..rosmsgs import KNOWN_MSGS, package_of
from ..submission import Submission
from . import Outcome, ev, register

VELOCITY_HINT = re.compile(r"vel|speed|twist|linear", re.IGNORECASE)
DT_HINT = re.compile(r"dt|delta|elapsed|duration|period|time|stamp|now|last", re.IGNORECASE)
POSITION_HINT = re.compile(r"(^|[._])(x|y|pos|position)($|[._])", re.IGNORECASE)
TIME_CALLS = ("time.time", "time.time_ns", "get_clock().now", "datetime.now", "time.monotonic")


class _Missing(Exception):
    def __init__(self, outcome: Outcome) -> None:
        super().__init__(outcome.summary)
        self.outcome = outcome


def _load(sub: Submission, params: dict[str, Any]) -> tuple[str, ModuleFacts]:
    fname = params["file"]
    rel, how = sub.find_python(fname, params.get("node"))
    if rel is None:
        raise _Missing(Outcome("fail", f"{fname} not found in the submission.", details={"file": None}))
    facts = sub.py(rel)
    if facts.tree is None:
        raise _Missing(Outcome("fail", f"{rel} cannot be parsed ({facts.error}).", [ev(rel)],
                               {"file": rel, "error": facts.error}))
    return rel, facts


def guarded(fn: Any) -> Any:
    def wrapper(sub: Submission, params: dict[str, Any]) -> Outcome:
        try:
            return fn(sub, params)
        except _Missing as missing:
            return missing.outcome

    wrapper.__doc__ = fn.__doc__
    return wrapper


def topic_match(found: str | None, expected: str) -> str | None:
    if found is None:
        return None
    if found == expected:
        return "exact"
    if found.lstrip("/") == expected.lstrip("/"):
        return "relative"
    return None


def _endpoints(facts: ModuleFacts, kind: str, topic: str) -> list[Endpoint]:
    return [e for e in facts.endpoints if e.kind == kind and topic_match(e.topic, topic)]


def _require(facts: ModuleFacts, kind: str, topic: str) -> list[Endpoint]:
    """Endpoints on `topic`; if none match but some topic is not statically known -> warn (never a fail)."""
    hits = _endpoints(facts, kind, topic)
    unresolved = [e for e in facts.endpoints if e.kind == kind and e.topic is None]
    if not hits and unresolved:
        srcs = ", ".join(f"`{e.topic_src}`" for e in unresolved)
        raise _Missing(Outcome("warn", f"{kind.capitalize()} topic given as {srcs} cannot be resolved "
                                       f"statically; check whether it is {topic}.",
                               [_ev(facts, e.line) for e in unresolved],
                               {"file": facts.path, "unresolved_topics": [e.topic_src for e in unresolved]}))
    return hits


def _ev(facts: ModuleFacts, line: int) -> Any:
    return ev(facts.path, line, facts.excerpt(line))


@register("ros.node_name")
@guarded
def node_name(sub: Submission, params: dict[str, Any]) -> Outcome:
    """The node is created with the expected name."""
    rel, facts = _load(sub, params)
    expected = params["node"]
    names = facts.node_names
    unresolved = facts.unresolved_node_names
    evidence = [_ev(facts, site.line) for _name, site in names + unresolved]
    details = {"file": rel, "node_names": [n for n, _ in names], "unresolved": [s for s, _ in unresolved]}
    if any(name == expected for name, _ in names):
        return Outcome("pass", f"Node is named '{expected}' in {rel}.", evidence, details)
    if unresolved:
        return Outcome("warn", f"Node name given as `{unresolved[0][0]}` cannot be resolved statically.",
                       evidence, details)
    if names:
        return Outcome("fail", f"Node name is '{names[0][0]}', expected '{expected}'.", evidence, details)
    return Outcome("fail", f"No Node(...)/super().__init__('...') name found in {rel}.", [ev(rel)], details)


@register("ros.endpoint")
@guarded
def endpoint(sub: Submission, params: dict[str, Any]) -> Outcome:
    """A publisher/subscription exists on the topic (optionally with the expected message type)."""
    rel, facts = _load(sub, params)
    kind, topic = params["kind"], params["topic"]
    want_type = params.get("msg_type")
    hits = _require(facts, kind, topic)
    others = [e for e in facts.endpoints if e.kind == kind]
    details = {"file": rel, "found": [{"topic": e.topic, "msg_type": e.msg_type, "line": e.line} for e in others]}
    verb = "Publishes to" if kind == "publisher" else "Subscribes to"
    if not hits:
        seen = ", ".join(sorted({str(e.topic) for e in others})) or "none"
        return Outcome("fail", f"No {kind} on {topic} in {rel} (found: {seen}).",
                       [_ev(facts, e.line) for e in others], details)
    hit = hits[0]
    evidence = [_ev(facts, h.line) for h in hits]
    if want_type:
        norm = normalise_msg_type(want_type)
        if hit.msg_type is None:
            return Outcome("warn", f"Message type of {topic} cannot be resolved statically "
                                   f"(star import or alias?).", evidence, details)
        if hit.msg_type != norm:
            return Outcome("fail", f"{topic} uses type {hit.msg_type}, expected {norm}.", evidence, details)
        return Outcome("pass", f"{topic} uses {norm} ({rel}:{hit.line}).", evidence, details)
    if topic_match(hit.topic, topic) == "relative":
        return Outcome("pass", f"{verb} '{hit.topic}' (relative name, resolves to {topic}).", evidence, details)
    return Outcome("pass", f"{verb} {topic} ({rel}:{hit.line}).", evidence, details)


def _publish_sites(facts: ModuleFacts, topic: str) -> list[Any]:
    vars_ = {p.var for p in _require(facts, "publisher", topic) if p.var}
    return [site for owner, site in facts.publishes if owner in vars_]


def _publishing_functions(facts: ModuleFacts, topic: str) -> set[str]:
    return {site.function for site in _publish_sites(facts, topic) if site.function}


def _topic_functions(facts: ModuleFacts, topic: str, role: str) -> set[str]:
    """Functions involved in handling `topic`: publisher side or subscription callback side."""
    if role == "subscription":
        starts = {e.callback for e in _require(facts, "subscription", topic) if e.callback}
        return set().union(*(functions_reachable(facts, s) for s in starts)) if starts else set()
    publishing = _publishing_functions(facts, topic)
    related = set(publishing)
    for timer in facts.timers:
        reach = functions_reachable(facts, timer.callback)
        if reach & publishing:
            related |= reach
    return related


@register("ros.publish_rate")
@guarded
def publish_rate(sub: Submission, params: dict[str, Any]) -> Outcome:
    """The timer driving the topic's publish() has the expected frequency (period -> Hz)."""
    rel, facts = _load(sub, params)
    topic, want = params["topic"], float(params["hz"])
    tol = float(params.get("tolerance", 0.05))
    publishing = _publishing_functions(facts, topic)
    timers = [t for t in facts.timers if functions_reachable(facts, t.callback) & publishing]
    note = ""
    if not timers and len(facts.timers) == 1 and _endpoints(facts, "publisher", topic):
        timers, note = facts.timers, " (only timer in file; publish call not traced)"
    details: dict[str, Any] = {"file": rel, "timers": [{"period": t.period, "expr": t.period_src,
                                                        "line": t.line} for t in facts.timers]}
    if not timers:
        return _rate_without_timer(facts, topic, want, tol, details)
    timer = timers[0]
    evidence = [_ev(facts, timer.line)]
    if timer.period is None or timer.period <= 0:
        return Outcome("warn", f"Timer period '{timer.period_src}' could not be evaluated statically.",
                       evidence, details)
    hz = 1.0 / timer.period
    details["hz"] = round(hz, 4)
    msg = f"{topic} timer period {timer.period_src} = {timer.period:g} s -> {hz:g} Hz{note}."
    status = "pass" if abs(hz - want) <= tol * want else "fail"
    if status == "pass" and note:
        status = "warn"
    return Outcome(status, msg if status != "fail" else f"{msg[:-1]}, expected {want:g} Hz.", evidence, details)


def _rate_without_timer(facts: ModuleFacts, topic: str, want: float, tol: float,
                        details: dict[str, Any]) -> Outcome:
    """No timer drives the topic: look for a sleep/rate loop; unresolved -> warn, missing publisher -> fail."""
    if not _endpoints(facts, "publisher", topic):
        return Outcome("fail", f"No publisher on {topic}, so no publishing rate.", [ev(facts.path)], details)
    sites = _publish_sites(facts, topic)
    loop = loop_rate(facts, {s.function for s in sites if s.function}, {s.line for s in sites})
    if loop is None:
        return Outcome("warn", f"{topic} is published without a create_timer or recognisable sleep/rate loop.",
                       [ev(facts.path)], details)
    evidence = [_ev(facts, loop.line)]
    if loop.hz is None:
        return Outcome("warn", f"Loop rate `{loop.src}` could not be evaluated statically.", evidence, details)
    details["hz"] = round(loop.hz, 4)
    ok = abs(loop.hz - want) <= tol * want
    return Outcome("pass" if ok else "fail", f"{topic} published in a loop with {loop.src} -> {loop.hz:g} Hz"
                                             f"{'' if ok else f', expected {want:g} Hz'}.", evidence, details)


@register("ros.logs_for_topic")
@guarded
def logs_for_topic(sub: Submission, params: dict[str, Any]) -> Outcome:
    """A get_logger().info/print call runs where the topic is published / received."""
    rel, facts = _load(sub, params)
    topic, role = params["topic"], params.get("role", "publisher")
    funcs = _topic_functions(facts, topic, role)
    near = [log for log in facts.logs if log.function in funcs]
    details = {"file": rel, "functions": sorted(funcs), "log_calls": len(facts.logs)}
    if near:
        return Outcome("pass", f"Logs in {', '.join(sorted({str(l.function) for l in near}))}() "
                               f"which handles {topic}.", [_ev(facts, l.line) for l in near[:3]], details)
    if facts.logs:
        return Outcome("warn", f"Log calls exist but not traced to the {topic} handler.",
                       [_ev(facts, l.line) for l in facts.logs[:3]], details)
    return Outcome("fail", f"No get_logger().info()/print() calls in {rel}.", [ev(rel)], details)


def _resolved_call(facts: ModuleFacts, name: str) -> str:
    return resolve_name(facts, name)


def _list_values(facts: ModuleFacts, node: ast.AST, depth: int = 0) -> list[Any] | None:
    """Literal values of a list/tuple/set/range, following a name or `self.<attr>` bound exactly once."""
    if isinstance(node, (ast.Name, ast.Attribute)) and facts.tree is not None:
        key = node.id if isinstance(node, ast.Name) else node.attr
        if depth > 5 or (isinstance(node, ast.Attribute) and dotted(node.value) not in ("self", "cls")):
            return None
        values = [a.value for a in ast.walk(facts.tree) if isinstance(a, ast.Assign)
                  for t in a.targets if isinstance(t, (ast.Name, ast.Attribute))
                  and (t.id if isinstance(t, ast.Name) else t.attr) == key]
        return _list_values(facts, values[0], depth + 1) if len(values) == 1 else None
    if isinstance(node, (ast.List, ast.Tuple, ast.Set)):
        try:
            return [safe_eval(e, facts.constants) for e in node.elts]
        except ValueError:
            return None
    if isinstance(node, ast.Call) and dotted(node.func) == "range":
        try:
            return list(range(*[int(safe_eval(a, facts.constants)) for a in node.args]))
        except (ValueError, TypeError):
            return None
    return None


def _call_ints(facts: ModuleFacts, call: ast.Call) -> list[Any]:
    out = []
    for arg in call.args:
        try:
            out.append(safe_eval(arg, facts.constants))
        except ValueError:
            out.append(None)
    return out


def _random_draw(facts: ModuleFacts, call: ast.Call) -> tuple[int, list[Any] | None, str] | None:
    """(draws, value set, kind) with kind `set` | `continuous` | `unresolved`; None if not a random call."""
    name = _resolved_call(facts, dotted(call.func))
    ints = _call_ints(facts, call)
    if name.endswith(("random.choice", "random.choices", "random.sample")) and call.args:
        values = _list_values(facts, call.args[0])
        k = next((kw.value for kw in call.keywords if kw.arg == "k"), None)
        count = int(k.value) if isinstance(k, ast.Constant) and isinstance(k.value, int) else 1
        return count, values, "set" if values is not None else "unresolved"
    if name.endswith("random.randint"):
        if len(ints) != 2 or None in ints:
            return 1, None, "unresolved"
        high = ints[1] if name.startswith("random.") else ints[1] - 1  # numpy upper bound is exclusive
        return 1, list(range(int(ints[0]), int(high) + 1)), "set"
    if name.endswith("random.randrange"):
        if not ints or None in ints:
            return 1, None, "unresolved"
        return 1, list(range(*[int(i) for i in ints])), "set"
    if name.endswith(("random.uniform", "random.random", "random.rand")):
        return 1, None, "continuous"
    return None


def _apply_offset(facts: ModuleFacts, call: ast.Call, parents: dict[int, ast.AST],
                  values: list[Any]) -> list[Any] | None:
    """`random.randint(0, 2) - 1` -> shift the value set; a non-constant offset -> None (unresolved)."""
    node: ast.AST = call
    parent = parents.get(id(node))
    while isinstance(parent, ast.Call) and dotted(parent.func) in ("float", "int"):  # float(random.x(...)) - 1
        node, parent = parent, parents.get(id(parent))
    if not (isinstance(parent, ast.BinOp) and isinstance(parent.op, (ast.Add, ast.Sub))):
        return values
    other = parent.right if parent.left is node else parent.left
    try:
        offset = safe_eval(other, facts.constants)
    except ValueError:
        return None
    if not isinstance(offset, (int, float)):
        return None
    if isinstance(parent.op, ast.Sub) and parent.left is node:
        return [v - offset for v in values]
    if isinstance(parent.op, ast.Sub):
        return [offset - v for v in values]
    return [v + offset for v in values]


def _classify_draws(facts: ModuleFacts, want: list[Any]) -> tuple[int, list[int], list[int], list[int]]:
    parents = {id(child): node for node in ast.walk(facts.tree) for child in ast.iter_child_nodes(node)} \
        if facts.tree else {}
    draws, wrong, unresolved, lines = 0, [], [], []
    for call in facts.calls:
        found = _random_draw(facts, call.node)
        if found is None:
            continue
        count, values, kind = found
        lines.append(call.line)
        if values is not None:
            values = _apply_offset(facts, call.node, parents, values)
            kind = kind if values is not None else "unresolved"
        if kind == "unresolved":
            unresolved.append(call.line)
        elif values is not None and sorted(set(values)) == want:
            draws += count
        else:
            wrong.append(call.line)
    return draws, wrong, unresolved, lines


@register("ros.random_values")
@guarded
def random_values(sub: Submission, params: dict[str, Any]) -> Outcome:
    """x and y get random values from the expected set (choice/randint/randrange/numpy, offsets)."""
    rel, facts = _load(sub, params)
    want = sorted(params.get("values", [-1, 0, 1]))
    draws, wrong, unresolved, lines = _classify_draws(facts, want)
    evidence = [_ev(facts, line) for line in lines]
    details = {"file": rel, "draws": draws, "other_random_calls": wrong, "unresolved_random_calls": unresolved,
               "expected": want}
    if draws >= 2 and not wrong and not unresolved:
        return Outcome("pass", f"{draws} random draws from {set(want)} (x and y).", evidence, details)
    if draws >= 1 or unresolved:
        what = f"{len(unresolved)} random call(s) with values not statically known" if unresolved else \
            f"{draws} draw(s) from {set(want)}; x/y independence or extra random calls"
        return Outcome("warn", f"{what} need a look.", evidence, details)
    if wrong:
        return Outcome("fail", f"Random values found but not from {set(want)}.", evidence, details)
    return Outcome("fail", "No random value generation found.", [ev(rel)], details)


def _nodes_in(facts: ModuleFacts, funcs: set[str]) -> Iterable[ast.AST]:
    roots = [facts.functions[f] for f in funcs if f in facts.functions] or ([facts.tree] if facts.tree else [])
    for root in roots:
        yield from ast.walk(root)


def _has_comma_format(nodes: list[ast.AST]) -> int | None:
    for node in nodes:
        if isinstance(node, ast.Constant) and isinstance(node.value, str) and "," in node.value:
            return getattr(node, "lineno", 0)
    return None


def _time_call_line(facts: ModuleFacts, nodes: list[ast.AST]) -> int | None:
    for node in nodes:
        if isinstance(node, ast.Call):
            name = _resolved_call(facts, dotted(node.func)).replace("()", "")
            if any(name.endswith(t.replace("()", "")) for t in TIME_CALLS):
                return node.lineno
    return None


def _codes_in(nodes: list[ast.AST]) -> list[tuple[str, int]]:
    out = []
    for node in nodes:
        if isinstance(node, ast.Constant) and isinstance(node.value, (str, int)):
            for code in re.findall(r"(?<!\d)(\d{6})(?!\d)", str(node.value)):
                out.append((code, getattr(node, "lineno", 0)))
    return out


@register("ros.name_and_time_format")
@guarded
def name_and_time_format(sub: Submission, params: dict[str, Any]) -> Outcome:
    """Message = '<student code>,<timestamp>' built with a comma and a time call."""
    rel, facts = _load(sub, params)
    nodes = list(_nodes_in(facts, _topic_functions(facts, params["topic"], "publisher")))
    comma, clock = _has_comma_format(nodes), _time_call_line(facts, nodes)
    codes = _codes_in(list(ast.walk(facts.tree))) if facts.tree else []
    expected = sub.unpacked.student_code
    evidence = [_ev(facts, line) for line in (comma, clock) if line] + [_ev(facts, l) for _c, l in codes[:2]]
    details = {"file": rel, "comma_line": comma, "time_line": clock, "codes": sorted({c for c, _ in codes}),
               "package_code": expected}
    if not (comma and clock):
        missing = [w for w, ok in (("a comma", comma), ("time.time()/get_clock().now()", clock)) if not ok]
        return Outcome("fail", f"Message format lacks {' and '.join(missing)}.", evidence, details)
    code_ok = any(c == expected for c, _ in codes) if expected else bool(codes)
    if code_ok:
        return Outcome("pass", "Message is '<code>,<timestamp>' (comma + time call + student code).",
                       evidence, details)
    return Outcome("warn", "Comma and timestamp found, but the student code "
                           f"{'does not match ' + expected if expected and codes else 'was not found'}.",
                   evidence, details)


def _log_text(call: ast.Call) -> str:
    parts = []
    for node in ast.walk(call):
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            parts.append(node.value)
    return " ".join(parts)


@register("ros.split_and_display")
@guarded
def split_and_display(sub: Submission, params: dict[str, Any]) -> Outcome:
    """The subscriber splits the message on ',' and logs the 'Student ... contacted me' sentence."""
    rel, facts = _load(sub, params)
    sep, phrase = params.get("sep", ","), params.get("phrase", "contacted me").lower()
    splits = [c for c in facts.calls if c.name.endswith(".split") and c.node.args
              and isinstance(c.node.args[0], ast.Constant) and c.node.args[0].value == sep]
    phrased = [l for l in facts.logs if phrase in _log_text(l.node).lower()]
    evidence = [_ev(facts, c.line) for c in splits[:2] + phrased[:2]]
    details = {"file": rel, "split_lines": [c.line for c in splits], "phrase_lines": [l.line for l in phrased]}
    if splits and phrased:
        return Outcome("pass", f"split('{sep}') and '{phrase}' log message found.", evidence, details)
    if splits or phrased:
        what = f"split('{sep}')" if splits else f"'{phrase}' message"
        return Outcome("warn", f"Only the {what} was found.", evidence, details)
    return Outcome("fail", f"No split('{sep}') and no '{phrase}' message.", [ev(rel)], details)


def _mentions(node: ast.AST, pattern: re.Pattern[str], params: set[str]) -> bool:
    for sub_node in ast.walk(node):
        text = dotted(sub_node) if isinstance(sub_node, (ast.Name, ast.Attribute)) else ""
        if text and pattern.search(text):
            return True
        if isinstance(sub_node, ast.Attribute) and sub_node.attr in ("x", "y") and dotted(sub_node.value) in params:
            return pattern is VELOCITY_HINT
    return False


def _callback_params(facts: ModuleFacts, topic: str) -> set[str]:
    names: set[str] = set()
    for e in _endpoints(facts, "subscription", topic):
        fn = facts.functions.get(e.callback or "")
        if fn is not None:
            names |= {a.arg for a in fn.args.args if a.arg != "self"}
    return names


@register("ros.displacement")
@guarded
def displacement(sub: Submission, params: dict[str, Any]) -> Outcome:
    """Displacement = velocity * dt, with dt from timestamps (heuristic, medium confidence)."""
    rel, facts = _load(sub, params)
    topic = params.get("topic", "/velocity")
    funcs = _topic_functions(facts, topic, "subscription")
    msg_params = _callback_params(facts, topic)
    products = [n for n in _nodes_in(facts, funcs) if isinstance(n, ast.BinOp) and isinstance(n.op, ast.Mult)]
    with_dt, fixed = [], []
    for prod in products:
        if not (_mentions(prod.left, VELOCITY_HINT, msg_params) or _mentions(prod.right, VELOCITY_HINT, msg_params)):
            continue
        dt_side = _mentions(prod.left, DT_HINT, set()) or _mentions(prod.right, DT_HINT, set())
        (with_dt if dt_side else fixed).append(prod)
    details = {"file": rel, "functions": sorted(funcs)}
    if with_dt:
        return Outcome("pass", "velocity × dt product found.", [_ev(facts, p.lineno) for p in with_dt[:2]], details)
    if fixed:
        return Outcome("warn", "velocity × constant found (fixed dt assumed?).",
                       [_ev(facts, p.lineno) for p in fixed[:2]], details)
    return Outcome("fail", "No velocity × time product found.", [ev(rel)], details)


@register("ros.position_update")
@guarded
def position_update(sub: Submission, params: dict[str, Any]) -> Outcome:
    """The position accumulates the displacement (`pos += d` or `x = x + d`)."""
    rel, facts = _load(sub, params)
    funcs = _topic_functions(facts, params.get("topic", "/velocity"), "subscription")
    hits = []
    for node in _nodes_in(facts, funcs):
        if isinstance(node, ast.AugAssign) and isinstance(node.op, ast.Add) and POSITION_HINT.search(dotted(node.target)):
            hits.append(node)
        elif isinstance(node, ast.Assign) and isinstance(node.value, ast.BinOp) and isinstance(node.value.op, ast.Add):
            target = dotted(node.targets[0])
            if POSITION_HINT.search(target) and target in {dotted(n) for n in ast.walk(node.value)}:
                hits.append(node)
    details = {"file": rel, "lines": [h.lineno for h in hits]}
    evidence = [_ev(facts, h.lineno) for h in hits[:3]]
    if len(hits) >= 2:
        return Outcome("pass", f"Position accumulated in {len(hits)} statements.", evidence, details)
    if hits:
        return Outcome("warn", "Only one accumulation statement found (x and y?).", evidence, details)
    return Outcome("fail", "No position accumulation found.", [ev(rel)], details)


@register("ros.uses_msg")
@guarded
def uses_msg(sub: Submission, params: dict[str, Any]) -> Outcome:
    """A message type is imported and instantiated (star imports of known packages are resolved)."""
    rel, facts = _load(sub, params)
    want = normalise_msg_type(params["msg_type"])
    local = [name for name, full in facts.imports.items() if normalise_msg_type(full) == want]
    built = [c for c in facts.calls if normalise_msg_type(_resolved_call(facts, c.name)) == want]
    opaque = [m for m in facts.star_imports if package_of(m) not in KNOWN_MSGS]
    details = {"file": rel, "imported_as": local, "star_imports": facts.star_imports}
    if built:
        return Outcome("pass", f"{want} instantiated at {rel}:{built[0].line}.",
                       [_ev(facts, c.line) for c in built[:2]], details)
    if local:
        return Outcome("warn", f"{want} imported but never instantiated.", [ev(rel)], details)
    if opaque:
        return Outcome("warn", f"{want} not found, but `from {opaque[0]} import *` may provide it.", [ev(rel)],
                       details)
    return Outcome("fail", f"{want} is not used in {rel}.", [ev(rel)], details)
