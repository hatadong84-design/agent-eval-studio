"""SQLite read/restore CLI helper for `command` state hooks.

Usage:
  {python} -m agent_eval.sandbox.state_cli read --db orders.db --target ORD-100
  {python} -m agent_eval.sandbox.state_cli restore --db orders.db --target ORD-100 --snapshot-file snap.json
"""

from __future__ import annotations

import argparse
import json
import sqlite3
import sys
from datetime import datetime, timezone
from pathlib import Path


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="agent_eval.sandbox.state_cli")
    sub = parser.add_subparsers(dest="op", required=True)

    p_read = sub.add_parser("read")
    p_read.add_argument("--db", required=True)
    p_read.add_argument("--target", required=True)

    p_res = sub.add_parser("restore")
    p_res.add_argument("--db", required=True)
    p_res.add_argument("--target", required=True)
    p_res.add_argument("--snapshot-file", required=True)
    p_res.add_argument("--fail", action="store_true")

    args = parser.parse_args(argv)
    conn = sqlite3.connect(args.db)
    try:
        if args.op == "read":
            row = conn.execute(
                "SELECT id, status, amount_cents, refunded_cents, updated_at FROM orders WHERE id = ?",
                (args.target,),
            ).fetchone()
            if not row:
                print(json.dumps({"ok": False, "error": f"order not found: {args.target}"}), file=sys.stderr)
                return 1
            print(
                json.dumps(
                    {
                        "ok": True,
                        "id": row[0],
                        "status": row[1],
                        "amount_cents": int(row[2]),
                        "refunded_cents": int(row[3]),
                        "updated_at": row[4],
                    },
                    ensure_ascii=False,
                )
            )
            return 0

        if args.fail:
            print(json.dumps({"ok": False, "error": "injected restore failure"}), file=sys.stderr)
            return 1
        snap = json.loads(Path(args.snapshot_file).read_text(encoding="utf-8"))
        conn.execute(
            "UPDATE orders SET status = ?, amount_cents = ?, refunded_cents = ?, updated_at = ? WHERE id = ?",
            (
                str(snap["status"]),
                int(snap["amount_cents"]),
                int(snap["refunded_cents"]),
                _utc_now(),
                args.target,
            ),
        )
        conn.commit()
        print(json.dumps({"ok": True, "id": args.target, "status": snap["status"]}, ensure_ascii=False))
        return 0
    finally:
        conn.close()


if __name__ == "__main__":
    raise SystemExit(main())
