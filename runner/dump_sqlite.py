#!/usr/bin/env python3
"""Read-only UTF-8 exporter for runner SQLite databases."""

from __future__ import annotations

import argparse
import json
import sqlite3
import sys
from pathlib import Path


def _rows(conn: sqlite3.Connection, sql: str, params: tuple = ()) -> list[dict]:
    return [dict(row) for row in conn.execute(sql, params).fetchall()]


def _parse_shots(row: dict) -> dict:
    raw = row.get("shots_json") or "[]"
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError:
        parsed = []
    row["shots"] = parsed if isinstance(parsed, list) else []
    row.pop("shots_json", None)
    return row


def _parse_run(row: dict) -> dict:
    _parse_shots(row)
    raw = row.pop("metrics_json", "{}")
    try:
        parsed = json.loads(raw or "{}")
    except (TypeError, json.JSONDecodeError):
        parsed = {}
    row["metrics"] = parsed if isinstance(parsed, dict) else {}
    return row


def _parse_json_fields(row: dict, keys: tuple[str, ...]) -> dict:
    for key in keys:
        raw = row.get(key) or "{}"
        try:
            parsed = json.loads(raw)
        except (TypeError, json.JSONDecodeError):
            parsed = {}
        row[key] = parsed if isinstance(parsed, dict) else {}
    return row


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8")

    parser = argparse.ArgumentParser()
    parser.add_argument("--db", required=True)
    parser.add_argument("--mode", choices=["cases", "batch"], default="cases")
    parser.add_argument("--batch", default="")
    args = parser.parse_args()

    db_path = Path(args.db)
    if not db_path.is_file():
        print(f"SQLite DB not found: {db_path}", file=sys.stderr)
        return 2

    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    try:
        if args.mode == "cases":
            payload = {
                "cases": _rows(
                    conn,
                    """
                    SELECT seq, content, capability, instr_type, category, history_result,
                           note, attachment, write_spec, fact_spec, fingerprint,
                           risk_level, evidence_mode, status, source, active
                    FROM cases
                    ORDER BY seq
                    """,
                )
            }
        else:
            if not args.batch:
                print("--batch is required for batch mode", file=sys.stderr)
                return 2
            batch_rows = _rows(conn, "SELECT * FROM batches WHERE id = ?", (args.batch,))
            if not batch_rows:
                print(f"Batch not found: {args.batch}", file=sys.stderr)
                return 3
            run_rows = _rows(
                conn,
                "SELECT * FROM runs WHERE batch_id = ? ORDER BY seq",
                (args.batch,),
            )
            seqs = [int(row["seq"]) for row in run_rows]
            case_rows: list[dict] = []
            if seqs:
                placeholders = ",".join("?" for _ in seqs)
                case_rows = _rows(
                    conn,
                    f"SELECT * FROM cases WHERE seq IN ({placeholders}) ORDER BY seq",
                    tuple(seqs),
                )
            judgment_rows = _rows(
                conn,
                """
                SELECT j.*
                FROM judgments j
                JOIN runs r ON r.id = j.run_id
                WHERE r.batch_id = ?
                ORDER BY j.seq
                """,
                (args.batch,),
            )
            try:
                readback_rows = _rows(
                    conn,
                    "SELECT * FROM readbacks WHERE batch_id = ? ORDER BY seq, phase",
                    (args.batch,),
                )
            except sqlite3.OperationalError:
                readback_rows = []
            for row in readback_rows:
                _parse_shots(row)
                _parse_json_fields(row, ("telemetry", "fact_check"))
            payload = {
                "batch": batch_rows[0],
                "cases": case_rows,
                "runs": [_parse_run(row) for row in run_rows],
                "judgments": judgment_rows,
                "readbacks": readback_rows,
            }
        print(json.dumps(payload, ensure_ascii=False))
        return 0
    finally:
        conn.close()


if __name__ == "__main__":
    raise SystemExit(main())
