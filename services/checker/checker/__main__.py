"""`python -m checker` runs the API on 127.0.0.1 (port from CHECKER_PORT, default 7790)."""

from __future__ import annotations

import os

import uvicorn


def main() -> None:
    uvicorn.run("checker.app:app", host="127.0.0.1", port=int(os.environ.get("CHECKER_PORT", "7790")))


if __name__ == "__main__":
    main()
