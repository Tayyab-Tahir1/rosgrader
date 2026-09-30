"""FastAPI service (bind to 127.0.0.1 only). Paths must resolve inside CHECKER_DATA_ROOT."""

from __future__ import annotations

import os
from pathlib import Path

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from . import __version__
from .analyse import analyse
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
    """Resolve `raw` (absolute or relative to root) and require it to stay inside `root`."""
    candidate = Path(raw)
    resolved = (candidate if candidate.is_absolute() else root / candidate).resolve()
    if resolved != root and root not in resolved.parents:
        raise HTTPException(status_code=400, detail=f"path outside data root: {raw}")
    if not resolved.exists():
        raise HTTPException(status_code=404, detail=f"path not found: {raw}")
    return resolved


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
        return analyse(req.task_id, submission, peers, build=req.build)
    except SpecError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
