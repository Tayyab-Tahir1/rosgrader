"""Task specs (`tasks/<task-id>.yaml`) and Google Form fixtures (`fixtures/forms/<task-id>.json`)."""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any, Literal

import yaml
from pydantic import BaseModel, ConfigDict, Field, model_validator

from .models import Basis, CheckStatus

REPO_ROOT = Path(__file__).resolve().parents[3]
GRID, CHOICE, DROPDOWN = 7, 2, 3
ANSWERABLE_TYPES = {GRID, CHOICE, DROPDOWN}


def tasks_dir() -> Path:
    return Path(os.environ.get("CHECKER_TASKS_DIR", REPO_ROOT / "tasks"))


def forms_dir() -> Path:
    return Path(os.environ.get("CHECKER_FORMS_DIR", REPO_ROOT / "fixtures" / "forms"))


class SpecError(ValueError):
    pass


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class CheckSpec(_Strict):
    id: str
    kind: str
    title: str
    params: dict[str, Any] = Field(default_factory=dict)
    optional: bool = False  # bonus items: a failure is not listed as a problem


class AnswerRule(_Strict):
    answer: str | None
    confidence: float = Field(ge=0.0, le=1.0)
    basis: Basis = "auto"


class Band(_Strict):
    max: int
    answer: str
    confidence: float = Field(ge=0.0, le=1.0)
    basis: Basis = "auto"


class Bands(_Strict):
    check: str
    field: str
    bands: list[Band]


class RowSpec(_Strict):
    row: str | None = None
    checks: list[str] = Field(default_factory=list)
    on: dict[CheckStatus, AnswerRule] = Field(default_factory=dict)
    bands: Bands | None = None
    note: str = ""

    def answers(self) -> list[str]:
        out = [r.answer for r in self.on.values() if r.answer is not None]
        return out + ([b.answer for b in self.bands.bands] if self.bands else [])


class ItemSpec(_Strict):
    item: str
    kind: Literal["grid", "choice", "ignore"]
    options: list[str] = Field(default_factory=list)
    rows: list[RowSpec] = Field(default_factory=list)
    reason: str = ""

    @model_validator(mode="after")
    def _answers_are_options(self) -> "ItemSpec":
        for row in self.rows:
            bad = [a for a in row.answers() if a not in self.options]
            if bad:
                raise ValueError(f"{self.item!r} [{row.row}]: answers {bad} not in options {self.options}")
        return self


class TaskSpec(_Strict):
    task_id: str
    title: str
    checks: list[CheckSpec]
    items: list[ItemSpec]

    @model_validator(mode="after")
    def _references_resolve(self) -> "TaskSpec":
        ids = [c.id for c in self.checks]
        if len(ids) != len(set(ids)):
            raise ValueError(f"{self.task_id}: duplicate check ids")
        known = set(ids) | {"build"}
        for item in self.items:
            for row in item.rows:
                missing = [c for c in row.checks if c not in known]
                if row.bands and row.bands.check not in known:
                    missing.append(row.bands.check)
                if missing:
                    raise ValueError(f"{self.task_id}: row {row.row!r} references unknown checks {missing}")
        return self

    def check_by_id(self) -> dict[str, CheckSpec]:
        return {c.id: c for c in self.checks}


def available_tasks() -> list[str]:
    return sorted(p.stem for p in tasks_dir().glob("*.yaml"))


@lru_cache(maxsize=32)
def load_spec(task_id: str) -> TaskSpec:
    if task_id not in available_tasks():
        raise SpecError(f"unknown task '{task_id}'")
    data = yaml.safe_load((tasks_dir() / f"{task_id}.yaml").read_text(encoding="utf-8"))
    try:
        return TaskSpec.model_validate(data)
    except ValueError as exc:
        raise SpecError(str(exc)) from exc


@dataclass
class FormItem:
    title: str
    type: int
    options: list[str]
    rows: list[str]


def load_form(task_id: str) -> list[FormItem]:
    """Parse FB_PUBLIC_LOAD_DATA_: data[1][1] = items `[id, title, desc, type, parts, ...]`."""
    raw = json.loads((forms_dir() / f"{task_id}.json").read_text(encoding="utf-8"))
    data = raw.get("fbPublicLoadData", raw) if isinstance(raw, dict) else raw
    items: list[FormItem] = []
    for entry in data[1][1]:
        title, typ = entry[1], entry[3]
        parts = entry[4] if len(entry) > 4 and entry[4] else []
        options: list[str] = []
        rows: list[str] = []
        for part in parts:
            if len(part) > 1 and part[1]:
                options = options or [o[0] for o in part[1] if o and o[0] != ""]
            if typ == GRID and len(part) > 3 and part[3]:
                rows.append(part[3][0])
        items.append(FormItem(title, typ, options, rows))
    return items


def row_key(item_title: str, row: str | None) -> str:
    return f"{item_title} [{row}]" if row is not None else item_title
