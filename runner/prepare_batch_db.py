#!/usr/bin/env python3
"""Prepare an isolated per-batch SQLite database from the runtime case store."""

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
    parser.add_argument("--source", required=True)
    parser.add_argument("--target", required=True)
    parser.add_argument("--seqs", default="")
    parser.add_argument("--batch-id", required=True)
    parser.add_argument("--resume", action="store_true")
    args = parser.parse_args()

    src_conn = open_db(args.source)
    dst_conn = open_db(args.target)
    try:
        seq_list = [int(s.strip()) for s in args.seqs.split(",") if s.strip().isdigit()]
        if seq_list:
            placeholders = ",".join("?" for _ in seq_list)
            rows = src_conn.execute(
                f"SELECT * FROM cases WHERE seq IN ({placeholders}) ORDER BY seq",
                tuple(seq_list),
            ).fetchall()
        else:
            rows = src_conn.execute("SELECT * FROM cases ORDER BY seq").fetchall()

        for row in rows:
            upsert_case(dst_conn, dict(row))
        dst_conn.commit()
        print(
            json.dumps(
                {
                    "ok": True,
                    "batch_id": args.batch_id,
                    "cases": len(rows),
                    "resume": bool(args.resume),
                },
                ensure_ascii=False,
            )
        )
        return 0
    finally:
        src_conn.close()
        dst_conn.close()


if __name__ == "__main__":
    raise SystemExit(main())
