"""SQLite persistence layer for per-batch runner execution."""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS cases (
    seq INTEGER PRIMARY KEY,
    content TEXT NOT NULL DEFAULT '',
    capability TEXT NOT NULL DEFAULT '',
    instr_type TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT '',
    history_result TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    attachment TEXT NOT NULL DEFAULT '',
    write_spec TEXT NOT NULL DEFAULT '{}',
    fact_spec TEXT NOT NULL DEFAULT '{}',
    fingerprint TEXT NOT NULL DEFAULT '',
    prev_fingerprint TEXT NOT NULL DEFAULT '',
    risk_level TEXT NOT NULL DEFAULT 'Q',
    evidence_mode TEXT NOT NULL DEFAULT 'none',
    status TEXT NOT NULL DEFAULT 'pending',
    source TEXT NOT NULL DEFAULT 'seed',
    first_seen TEXT NOT NULL DEFAULT '',
    last_seen TEXT NOT NULL DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS batches (
    id TEXT PRIMARY KEY,
    status TEXT NOT NULL DEFAULT 'running',
    created_at TEXT NOT NULL DEFAULT '',
    finished_at TEXT NOT NULL DEFAULT '',
    meta_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    prev_seq INTEGER,
    status TEXT NOT NULL DEFAULT 'completed',
    answer TEXT NOT NULL DEFAULT '',
    answer_sec REAL NOT NULL DEFAULT 0,
    turns INTEGER NOT NULL DEFAULT 1,
    risk_level TEXT NOT NULL DEFAULT 'Q',
    evidence_mode TEXT NOT NULL DEFAULT 'none',
    shots_json TEXT NOT NULL DEFAULT '[]',
    error TEXT NOT NULL DEFAULT '',
    started_at TEXT NOT NULL DEFAULT '',
    finished_at TEXT NOT NULL DEFAULT '',
    login_reused INTEGER NOT NULL DEFAULT 0,
    context_switch INTEGER NOT NULL DEFAULT 0,
    state_changed INTEGER,
    state_before_sha TEXT NOT NULL DEFAULT '',
    state_after_sha TEXT NOT NULL DEFAULT '',
    metrics_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS judgments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id INTEGER NOT NULL UNIQUE,
    seq INTEGER NOT NULL,
    auto_verdict TEXT NOT NULL DEFAULT 'not_judged',
    auto_layer TEXT NOT NULL DEFAULT 'structural',
    auto_rule TEXT NOT NULL DEFAULT '',
    auto_reason TEXT NOT NULL DEFAULT '',
    judged_at TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS readbacks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    batch_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    phase TEXT NOT NULL DEFAULT 'after',
    target TEXT NOT NULL DEFAULT '',
    consistency TEXT NOT NULL DEFAULT 'unavailable',
    reason TEXT NOT NULL DEFAULT '',
    answer TEXT NOT NULL DEFAULT '',
    shots_json TEXT NOT NULL DEFAULT '[]',
    source TEXT NOT NULL DEFAULT 'api',
    captured_at TEXT NOT NULL DEFAULT '',
    telemetry TEXT NOT NULL DEFAULT '{}',
    fact_check TEXT NOT NULL DEFAULT '{}'
);
"""


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def open_db(db_path: str | Path) -> sqlite3.Connection:
    path = Path(db_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path))
    conn.row_factory = sqlite3.Row
    conn.executescript(SCHEMA_SQL)
    conn.commit()
    return conn


def upsert_case(conn: sqlite3.Connection, row: dict[str, Any]) -> None:
    now = utc_now_iso()
    conn.execute(
        """
        INSERT INTO cases (
            seq, content, capability, instr_type, category, history_result,
            note, attachment, write_spec, fact_spec, fingerprint, prev_fingerprint,
            risk_level, evidence_mode, status, source, first_seen, last_seen, active
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
        ON CONFLICT(seq) DO UPDATE SET
            content=excluded.content,
            capability=excluded.capability,
            instr_type=excluded.instr_type,
            category=excluded.category,
            history_result=excluded.history_result,
            note=excluded.note,
            attachment=excluded.attachment,
            write_spec=excluded.write_spec,
            fact_spec=excluded.fact_spec,
            fingerprint=excluded.fingerprint,
            prev_fingerprint=excluded.prev_fingerprint,
            risk_level=excluded.risk_level,
            evidence_mode=excluded.evidence_mode,
            source=excluded.source,
            last_seen=excluded.last_seen,
            active=1
        """,
        (
            int(row["seq"]),
            str(row.get("content") or ""),
            str(row.get("capability") or ""),
            str(row.get("instr_type") or ""),
            str(row.get("category") or ""),
            str(row.get("history_result") or ""),
            str(row.get("note") or ""),
            str(row.get("attachment") or ""),
            row["write_spec"]
            if isinstance(row.get("write_spec"), str)
            else json.dumps(row.get("write_spec") or {}, ensure_ascii=False),
            row["fact_spec"]
            if isinstance(row.get("fact_spec"), str)
            else json.dumps(row.get("fact_spec") or {}, ensure_ascii=False),
            str(row.get("fingerprint") or ""),
            str(row.get("prev_fingerprint") or ""),
            str(row.get("risk_level") or "Q"),
            str(row.get("evidence_mode") or "none"),
            str(row.get("status") or "pending"),
            str(row.get("source") or "overlay"),
            str(row.get("first_seen") or now),
            str(row.get("last_seen") or now),
        ),
    )
