"""Command line: `python -m checker.cli analyse --task task-2 <path> [--peer P ...] [--build] [--json]`."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from .analyse import analyse
from .spec import SpecError


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m checker.cli")
    sub = parser.add_subparsers(dest="command", required=True)
    run = sub.add_parser("analyse", help="analyse one submission and print the summary")
    run.add_argument("--task", required=True, help="task id, e.g. task-2")
    run.add_argument("path", type=Path, help="submission archive or directory")
    run.add_argument("--peer", type=Path, action="append", default=[], help="peer submission (repeatable)")
    run.add_argument("--build", action="store_true", help="run colcon build in the sandbox")
    run.add_argument("--json", action="store_true", help="print the full JSON report instead")
    args = parser.parse_args(argv)
    try:
        report = analyse(args.task, args.path, args.peer, build=args.build)
    except SpecError as exc:
        parser.error(str(exc))
    sys.stdout.write(report.model_dump_json(indent=2) + "\n" if args.json else report.summary_markdown)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
