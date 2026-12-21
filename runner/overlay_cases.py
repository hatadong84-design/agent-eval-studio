#!/usr/bin/env python3
"""Overlay case records from PostgreSQL JSON payload into runtime SQLite."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

RUNNER_DIR = Path(__file__).resolve().parent
REPO_ROOT = RUNNER_DIR.parent
for candidate in (str(REPO_ROOT), str(RUNNER_DIR)):
    if candidate not in sys.path:
        sys.path.insert(0, candidate)

from core.db import open_db, upsert_case  # noqa: E402


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser()
    parser.add_argument("--db", required=True)
    parser.add_argument("--cases-json", required=True)
    args = parser.parse_args()

    items = json.loads(Path(args.cases_json).read_text(encoding="utf-8"))
    conn = open_db(args.db)
    try:
        count = 0
        for row in items:
            if isinstance(row, dict) and "seq" in row:
                upsert_case(conn, row)
                count += 1
        conn.commit()
        print(json.dumps({"ok": True, "overlaid": count}, ensure_ascii=False))
        return 0
    finally:
        conn.close()


if __name__ == "__main__":
    raise SystemExit(main())
