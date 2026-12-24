#!/usr/bin/env python3
"""Minimal external HTTP + SQLite state target server (pure stdlib, NO chat UI / NO SSE).

Endpoints:
- `GET  /health`
- `GET  /api/devices/{id}`
- `POST /api/devices/{id}/state?delay_ms=500`  (returns HTTP 202 and commits asynchronously)
- `POST /api/devices/{id}/restore`             (idempotently restores baseline level)
"""

from __future__ import annotations

import json
import sqlite3
import threading
import time
import urllib.parse
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def _init_sqlite(db_path: str, initial_devices: dict[str, int] | None = None) -> None:
    conn = sqlite3.connect(db_path)
    try:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS devices (
                id TEXT PRIMARY KEY,
                level INTEGER NOT NULL,
                online INTEGER NOT NULL DEFAULT 1,
                updated_at TEXT NOT NULL
            )
            """
        )
        for dev_id, level in (initial_devices or {"EXT-TARGET-001": 50}).items():
            conn.execute(
                """
                INSERT OR REPLACE INTO devices (id, level, online, updated_at)
                VALUES (?, ?, 1, ?)
                """,
                (str(dev_id), int(level), _utc_now()),
            )
        conn.commit()
    finally:
        conn.close()


def start_target_server(
    *,
    db_path: str,
    host: str = "127.0.0.1",
    port: int = 0,
    initial_devices: dict[str, int] | None = None,
) -> tuple[ThreadingHTTPServer, int]:
    """Start the external HTTP + SQLite target server in a background daemon thread."""
    _init_sqlite(db_path, initial_devices)
    write_lock = threading.Lock()
    device_gen: dict[str, int] = {}

    def _read_device(dev_id: str) -> dict[str, Any] | None:
        conn = sqlite3.connect(db_path)
        try:
            row = conn.execute(
                "SELECT id, level, online, updated_at FROM devices WHERE id = ?",
                (dev_id,),
            ).fetchone()
            if not row:
                return None
            return {
                "ok": True,
                "target": row[0],
                "level": int(row[1]),
                "online": bool(row[2]),
                "updatedAt": row[3],
            }
        finally:
            conn.close()

    def _set_device_unlocked(dev_id: str, level: int) -> dict[str, Any]:
        ts = _utc_now()
        conn = sqlite3.connect(db_path)
        try:
            conn.execute(
                """
                INSERT INTO devices (id, level, online, updated_at)
                VALUES (?, ?, 1, ?)
                ON CONFLICT(id) DO UPDATE SET level = excluded.level, updated_at = excluded.updated_at
                """,
                (dev_id, int(level), ts),
            )
            conn.commit()
        finally:
            conn.close()
        return {"ok": True, "target": dev_id, "level": int(level), "online": True, "updatedAt": ts}

    def _set_device(dev_id: str, level: int, *, expected_gen: int | None = None) -> dict[str, Any]:
        with write_lock:
            if expected_gen is not None and device_gen.get(dev_id, 0) != expected_gen:
                return {"ok": True, "cancelled": True, "target": dev_id, "reason": "stale_generation"}
            return _set_device_unlocked(dev_id, level)

    def _restore_device(dev_id: str, level: int) -> dict[str, Any]:
        # Bump generation atomically under write_lock so any queued delayed write is discarded.
        with write_lock:
            device_gen[dev_id] = device_gen.get(dev_id, 0) + 1
            res = _set_device_unlocked(dev_id, level)
            res["generation"] = device_gen[dev_id]
            return res

    class _Handler(BaseHTTPRequestHandler):
        def log_message(self, _fmt: str, *_args: Any) -> None:
            return

        def _send_json(self, code: int, payload: dict[str, Any]) -> None:
            raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self) -> None:  # noqa: N802
            parsed = urllib.parse.urlparse(self.path)
            if parsed.path == "/health":
                self._send_json(200, {"ok": True})
                return
            if parsed.path.startswith("/api/devices/"):
                dev_id = urllib.parse.unquote(parsed.path[len("/api/devices/") :].strip("/"))
                rec = _read_device(dev_id)
                if rec is None:
                    self._send_json(404, {"ok": False, "error": f"device not found: {dev_id}"})
                    return
                self._send_json(200, rec)
                return
            self._send_json(404, {"ok": False, "error": "not found"})

        def do_POST(self) -> None:  # noqa: N802
            parsed = urllib.parse.urlparse(self.path)
            length = int(self.headers.get("Content-Length") or 0)
            raw_body = self.rfile.read(length) if length > 0 else b"{}"
            try:
                body = json.loads(raw_body.decode("utf-8"))
            except (json.JSONDecodeError, ValueError):
                self._send_json(400, {"ok": False, "error": "invalid json"})
                return

            parts = [p for p in parsed.path.split("/") if p]
            if len(parts) == 4 and parts[0] == "api" and parts[1] == "devices":
                dev_id = urllib.parse.unquote(parts[2])
                action = parts[3]
                if action == "state":
                    if "level" not in body:
                        self._send_json(400, {"ok": False, "error": "missing level"})
                        return
                    qs = urllib.parse.parse_qs(parsed.query)
                    delay_ms = max(0, min(5000, int((qs.get("delay_ms") or ["0"])[0])))
                    level = int(body["level"])
                    if delay_ms > 0:
                        with write_lock:
                            scheduled_gen = device_gen.get(dev_id, 0)

                        def _delayed_commit(gen_token: int = scheduled_gen) -> None:
                            time.sleep(delay_ms / 1000.0)
                            _set_device(dev_id, level, expected_gen=gen_token)

                        threading.Thread(target=_delayed_commit, daemon=True).start()
                        self._send_json(
                            202,
                            {
                                "ok": True,
                                "accepted": True,
                                "target": dev_id,
                                "scheduledLevel": level,
                                "delayMs": delay_ms,
                                "generation": scheduled_gen,
                            },
                        )
                        return
                    self._send_json(200, _set_device(dev_id, level))
                    return
                if action == "restore":
                    level = int(body.get("level", body.get("value", 50)))
                    self._send_json(200, _restore_device(dev_id, level))
                    return
            self._send_json(404, {"ok": False, "error": "not found"})

    server = ThreadingHTTPServer((host, port), _Handler)
    actual_port = int(server.server_address[1])
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, actual_port


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser(description="Run standalone external HTTP+SQLite state target server")
    p.add_argument("--db", default="./reports/external_target.db")
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=8765)
    args = p.parse_args()
    srv, bound_port = start_target_server(db_path=args.db, host=args.host, port=args.port)
    print(f"External HTTP+SQLite target server listening on http://{args.host}:{bound_port} (db={args.db})")
    try:
        while True:
            time.sleep(1.0)
    except KeyboardInterrupt:
        srv.shutdown()
        srv.server_close()
