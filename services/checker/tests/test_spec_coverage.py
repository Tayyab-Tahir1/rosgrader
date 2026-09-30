"""Every answerable item (grid row / choice / dropdown) of every form fixture must be mapped by its spec."""

from __future__ import annotations

import pytest

from checker.checks import REGISTRY, load_all
from checker.models import norm_ws
from checker.spec import ANSWERABLE_TYPES, GRID, available_tasks, forms_dir, load_form, load_spec

load_all()
FORM_TASKS = sorted(p.stem for p in forms_dir().glob("*.json"))


def test_every_form_has_a_spec() -> None:
    assert FORM_TASKS == ["task-1", "task-2", "task-3.1", "task-3.2"]
    assert set(FORM_TASKS) <= set(available_tasks())


@pytest.mark.parametrize("task_id", FORM_TASKS)
def test_every_answerable_item_and_row_is_covered(task_id: str) -> None:
    spec = load_spec(task_id)
    specs = {norm_ws(i.item): i for i in spec.items}
    form_items = [i for i in load_form(task_id) if i.type in ANSWERABLE_TYPES]
    assert [norm_ws(i.item) for i in spec.items] == [norm_ws(i.title) for i in form_items], "items must match"
    for form_item in form_items:
        item = specs[norm_ws(form_item.title)]
        assert item.options == form_item.options, form_item.title
        if item.kind == "ignore":
            assert item.reason, f"ignored item needs a reason: {form_item.title!r}"
            continue
        if form_item.type == GRID:
            assert item.kind == "grid", form_item.title
            assert [norm_ws(str(r.row)) for r in item.rows] == [norm_ws(r) for r in form_item.rows], form_item.title
        else:
            assert item.kind == "choice" and [r.row for r in item.rows] == [None], form_item.title


@pytest.mark.parametrize("task_id", FORM_TASKS)
def test_check_kinds_exist_and_answers_are_options(task_id: str) -> None:
    spec = load_spec(task_id)
    assert all(c.kind in REGISTRY for c in spec.checks)
    for item in spec.items:
        for row in item.rows:
            assert set(row.answers()) <= set(item.options)
            assert row.checks or row.bands, f"row without evidence: {row.row!r}"


def test_expected_row_counts() -> None:
    counts = {t: sum(len(i.rows) for i in load_spec(t).items if i.kind != "ignore") for t in FORM_TASKS}
    assert counts == {"task-1": 1, "task-2": 30, "task-3.1": 25, "task-3.2": 11}
