"""FastAPI service (bind to 127.0.0.1 only). Paths must resolve inside CHECKER_DATA_ROOT."""

from __future__ import annotations

import multiprocessing
import os
from multiprocessing.connection import Connection
from pathlib import Path

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from . import __version__
from .analyse import analyse, error_report
from .models import Report
from .sandbox import SandboxConfig, availability
from .spec import SpecError, available_tasks, load_form, load_spec

app = FastAPI(title="ROSGrader checker", version=__version__)


class AnalyseRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    task_id: str
    submission_path: str
    peer_paths: list[str] = Field(default_factory=list)
    build: bool = False


def data_root() -> Path:
    raw = os.environ.get("CHECKER_DATA_ROOT")
    if not raw:
        raise HTTPException(status_code=500, detail="CHECKER_DATA_ROOT is not configured")
    return Path(raw).resolve()


def inside_root(raw: str, root: Path) -> Path:
    """Resolve `raw` (absolute or relative to root) to a file or directory strictly inside `root`."""
    try:
        candidate = Path(raw)
        resolved = (candidate if candidate.is_absolute() else root / candidate).resolve()
        exists = resolved.exists()
    except (ValueError, OSError) as exc:  # embedded NUL, name too long, loops
        raise HTTPException(status_code=400, detail=f"invalid path: {exc}") from exc
    if root not in resolved.parents:  # also rejects "" / "." (= the root itself)
        raise HTTPException(status_code=400, detail=f"path outside data root: {raw!r}")
    if not exists:
        raise HTTPException(status_code=404, detail=f"path not found: {raw}")
    if not (resolved.is_file() or resolved.is_dir()):
        raise HTTPException(status_code=400, detail=f"not a regular file or directory: {raw}")
    return resolved


def analyse_timeout() -> float:
    try:
        return float(os.environ.get("CHECKER_ANALYSE_TIMEOUT_S", "180"))
    except ValueError:
        return 180.0


def _child(conn: Connection, task_id: str, submission: str, peers: list[str], build: bool) -> None:
    try:
        report = analyse(task_id, Path(submission), [Path(p) for p in peers], build=build)
        conn.send(report.model_dump_json())
    except BaseException as exc:  # noqa: BLE001 - reported to the parent as an error report
        conn.send(f"ERROR {type(exc).__name__}: {exc}"[:500])
    finally:
        conn.close()


def analyse_isolated(task_id: str, submission: Path, peers: list[Path], build: bool,
                     timeout: float | None = None) -> Report:
    """Run one analysis in a spawned child process with a wall-clock limit (a hang can't pin the API)."""
    timeout = analyse_timeout() if timeout is None else timeout
    ctx = multiprocessing.get_context("spawn")
    parent, child = ctx.Pipe(duplex=False)
    proc = ctx.Process(target=_child, args=(child, task_id, str(submission), [str(p) for p in peers], build),
                       daemon=True)
    proc.start()
    child.close()
    try:
        payload = parent.recv() if parent.poll(timeout) else None
    except EOFError:
        payload = "ERROR child exited without a report"
    finally:
        if proc.is_alive():
            proc.kill()
        proc.join(5)
        parent.close()
    if payload is None:
        return error_report(task_id, submission, "timeout", "analysis.timeout",
                            f"Analysis exceeded {timeout:g} s")
    if payload.startswith("ERROR "):
        return error_report(task_id, submission, payload[6:], "analysis.crash", "Analysis crashed")
    return Report.model_validate_json(payload)


@app.get("/health")
def health() -> dict[str, object]:
    cfg = SandboxConfig()
    ok, reason = availability(cfg)
    return {"status": "ok", "version": __version__, "bwrap": bool(cfg.bwrap),
            "ros": cfg.ros_setup.exists(), "build_available": ok, "build_reason": reason}


@app.get("/tasks")
def tasks() -> list[dict[str, object]]:
    out = []
    for task_id in available_tasks():
        spec = load_spec(task_id)
        rows = [r for i in spec.items if i.kind != "ignore" for r in i.rows]
        mapped = [r for r in rows if r.checks or r.bands]
        try:
            form_items = len([i for i in load_form(task_id) if i.type in (2, 3, 7)])
        except FileNotFoundError:
            form_items = None
        out.append({"task_id": task_id, "title": spec.title, "rubric_rows": len(rows),
                    "rows_with_checks": len(mapped), "form_answerable_items": form_items,
                    "checks": len(spec.checks)})
    return out


@app.post("/analyse", response_model=Report)
def analyse_endpoint(req: AnalyseRequest) -> Report:
    root = data_root()
    submission = inside_root(req.submission_path, root)
    peers = [inside_root(p, root) for p in req.peer_paths]
    try:
        load_spec(req.task_id)
    except SpecError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return analyse_isolated(req.task_id, submission, peers, req.build)
