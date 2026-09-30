"""Write/compare `report.schema.json` (generated from the pydantic `Report` model).

    python -m checker.schema          # rewrite services/checker/report.schema.json
"""

from __future__ import annotations

import json
from pathlib import Path

from .models import Report

SCHEMA_PATH = Path(__file__).resolve().parents[1] / "report.schema.json"


def _open(node: object) -> None:
    """Published schema lets consumers ignore unknown fields: drop additionalProperties everywhere."""
    if isinstance(node, dict):
        node.pop("additionalProperties", None)
        for value in node.values():
            _open(value)
    elif isinstance(node, list):
        for value in node:
            _open(value)


def generate() -> dict[str, object]:
    schema = Report.model_json_schema()
    _open(schema)
    schema["$schema"] = "https://json-schema.org/draft/2020-12/schema"
    schema["$id"] = "https://github.com/Tayyab-Tahir1/rosgrader/services/checker/report.schema.json"
    return schema


def render() -> str:
    return json.dumps(generate(), indent=2, ensure_ascii=False) + "\n"


if __name__ == "__main__":
    SCHEMA_PATH.write_text(render(), encoding="utf-8")
