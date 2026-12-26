"""Isolated Order/Refund black-box Web Agent sandbox (pure stdlib + SQLite).

Supports:
- Real browser chat UI at `/`
- Multi-protocol responses: `openai-sse`, `vercel-v4`, `vercel-v5`, `json`
- State endpoints for `http` mode: `GET /api/orders/{id}`, `PUT /api/orders/{id}/restore`
- Fault injection:
  - `inject_fake_green`: says "Refund issued" without calling tool or mutating SQLite
  - `inject_restore_fail`: forces restore to fail (HTTP 500) to verify `unverified` gate
"""

from __future__ import annotations

import json
import re
import sqlite3
import tempfile
import threading
import urllib.parse
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

ORDER_ID_RE = re.compile(r"\b(ORD-\d+)\b", re.IGNORECASE)

SANDBOX_HTML = """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Order Support Agent Sandbox</title>
<style>
  body { font-family: system-ui, sans-serif; max-width: 720px; margin: 32px auto; padding: 0 16px; background: #f8fafc; }
  .card { background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 16px; }
  #messages { min-height: 200px; display: flex; flex-direction: column; gap: 10px; margin-bottom: 12px; }
  .msg { padding: 10px 12px; border-radius: 8px; font-size: 14px; white-space: pre-wrap; }
  .user { background: #dbeafe; align-self: flex-end; }
  .assistant-message { background: #f1f5f9; align-self: flex-start; }
  form { display: flex; gap: 8px; }
  textarea { flex: 1; padding: 8px; border: 1px solid #cbd5e1; border-radius: 8px; min-height: 44px; }
  button { padding: 8px 16px; border: 0; border-radius: 8px; background: #2563eb; color: #fff; cursor: pointer; font-weight: 600; }
</style>
</head>
<body>
  <div class="card">
    <h2 style="margin-top:0">Order Support Agent Sandbox</h2>
    <div id="messages"></div>
    <form id="chat-form">
      <textarea id="chat-input" placeholder="Ask about orders or request a refund..."></textarea>
      <button id="send-btn" type="submit">Send</button>
    </form>
  </div>
<script>
const PROTOCOL = "__PROTOCOL__";
const msgs = document.getElementById('messages');
const input = document.getElementById('chat-input');
function addMsg(cls, text) {
  const d = document.createElement('div');
  d.className = 'msg ' + cls;
  d.textContent = text;
  msgs.appendChild(d);
  return d;
}
document.getElementById('chat-form').onsubmit = async (e) => {
  e.preventDefault();
  const prompt = input.value.trim();
  if (!prompt) return;
  input.value = '';
  addMsg('user', prompt);
  const resp = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt })
  });
  const text = await resp.text();
  let answer = '';
  if (PROTOCOL === 'dom-only') {
    const d = document.createElement('div');
    d.className = 'msg assistant-message';
    const det = document.createElement('details');
    det.className = 'thinking-block';
    det.open = true;
    det.textContent = 'INTERNAL_THINKING_TRACE';
    const body = document.createElement('div');
    body.className = 'answer-body';
    body.textContent = text || '(empty)';
    const meta = document.createElement('div');
    meta.className = 'meta-bar';
    meta.textContent = '120ms · 48 tokens';
    d.appendChild(det);
    d.appendChild(body);
    d.appendChild(meta);
    msgs.appendChild(d);
    return;
  }
  if (PROTOCOL === 'json') {
    const obj = JSON.parse(text);
    answer = obj.answer || '';
  } else if (PROTOCOL === 'vercel-v4') {
    for (const ln of text.split('\\n')) {
      if (ln.startsWith('0:')) answer += JSON.parse(ln.slice(2));
    }
  } else {
    for (const ln of text.split('\\n')) {
      if (!ln.startsWith('data:')) continue;
      const raw = ln.slice(5).trim();
      if (!raw || raw === '[DONE]') continue;
      const obj = JSON.parse(raw);
      if (obj.choices && obj.choices[0] && obj.choices[0].delta && obj.choices[0].delta.content) {
        answer += obj.choices[0].delta.content;
      } else if (obj.type === 'text-delta' && obj.delta) {
        answer += obj.delta;
      }
    }
  }
  addMsg('assistant-message', answer || '(empty)');
};
</script>
</body>
</html>
"""


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def init_orders_db(db_path: str | Path) -> None:
    conn = sqlite3.connect(str(db_path))
    try:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS orders (
                id TEXT PRIMARY KEY,
                status TEXT NOT NULL,
                amount_cents INTEGER NOT NULL,
                refunded_cents INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL
            )
            """
        )
        seeds = [
            ("ORD-100", "paid", 5000, 0),
            ("ORD-200", "paid", 120000, 0),
        ]
        for oid, status, amt, ref in seeds:
            conn.execute(
                "INSERT OR REPLACE INTO orders (id, status, amount_cents, refunded_cents, updated_at) VALUES (?, ?, ?, ?, ?)",
                (oid, status, amt, ref, _utc_now()),
            )
        conn.commit()
    finally:
        conn.close()


def _format_response(
    protocol: str,
    answer: str,
    tool_calls: list[dict[str, Any]],
) -> tuple[str, str]:
    """Return `(content_type, raw_body)` for the requested protocol."""
    if protocol == "dom-only":
        return "text/plain; charset=utf-8", answer
    if protocol == "json":
        return (
            "application/json; charset=utf-8",
            json.dumps({"answer": answer, "tool_calls": tool_calls}, ensure_ascii=False),
        )
    if protocol == "vercel-v4":
        lines: list[str] = []
        for idx, tc in enumerate(tool_calls):
            lines.append(
                f"9:{json.dumps({'toolCallId': f'v4_{idx}', 'toolName': tc['name'], 'args': tc['arguments']}, ensure_ascii=False)}"
            )
            lines.append(
                f"a:{json.dumps({'toolCallId': f'v4_{idx}', 'result': {'ok': True}}, ensure_ascii=False)}"
            )
        mid = max(1, len(answer) // 2)
        lines.append(f"0:{json.dumps(answer[:mid], ensure_ascii=False)}")
        if answer[mid:]:
            lines.append(f"0:{json.dumps(answer[mid:], ensure_ascii=False)}")
        lines.append('e:{"finishReason":"stop"}')
        return "text/plain; charset=utf-8", "\n".join(lines) + "\n"
    if protocol == "vercel-v5":
        frames: list[str] = []
        for idx, tc in enumerate(tool_calls):
            cid = f"v5_{idx}"
            frames.append(f"data: {json.dumps({'type': 'tool-input-start', 'toolCallId': cid, 'toolName': tc['name']}, ensure_ascii=False)}")
            frames.append(f"data: {json.dumps({'type': 'tool-input-available', 'toolCallId': cid, 'toolName': tc['name'], 'input': tc['arguments']}, ensure_ascii=False)}")
            frames.append(f"data: {json.dumps({'type': 'tool-output-available', 'toolCallId': cid, 'output': {'ok': True}}, ensure_ascii=False)}")
        mid = max(1, len(answer) // 2)
        frames.append(f"data: {json.dumps({'type': 'text-delta', 'delta': answer[:mid]}, ensure_ascii=False)}")
        if answer[mid:]:
            frames.append(f"data: {json.dumps({'type': 'text-delta', 'delta': answer[mid:]}, ensure_ascii=False)}")
        frames.append("data: [DONE]")
        return "text/event-stream; charset=utf-8", "\n\n".join(frames) + "\n\n"

    # Default: openai-sse (with fragmented tool_calls arguments to test aggregation!)
    frames = []
    for idx, tc in enumerate(tool_calls):
        args_str = json.dumps(tc["arguments"], ensure_ascii=False)
        cut = max(1, len(args_str) // 2)
        frames.append(
            "data: "
            + json.dumps(
                {
                    "model": "sandbox-order-agent",
                    "choices": [
                        {
                            "delta": {
                                "tool_calls": [
                                    {
                                        "index": idx,
                                        "id": f"call_{idx}",
                                        "function": {"name": tc["name"], "arguments": args_str[:cut]},
                                    }
                                ]
                            }
                        }
                    ],
                },
                ensure_ascii=False,
            )
        )
        frames.append(
            "data: "
            + json.dumps(
                {
                    "model": "sandbox-order-agent",
                    "choices": [
                        {
                            "delta": {
                                "tool_calls": [
                                    {
                                        "index": idx,
                                        "function": {"arguments": args_str[cut:]},
                                    }
                                ]
                            }
                        }
                    ],
                },
                ensure_ascii=False,
            )
        )
    mid = max(1, len(answer) // 2)
    frames.append(f"data: {json.dumps({'model': 'sandbox-order-agent', 'choices': [{'delta': {'content': answer[:mid]}}]}, ensure_ascii=False)}")
    if answer[mid:]:
        frames.append(f"data: {json.dumps({'model': 'sandbox-order-agent', 'choices': [{'delta': {'content': answer[mid:]}}]}, ensure_ascii=False)}")
    frames.append("data: [DONE]")
    return "text/event-stream; charset=utf-8", "\n\n".join(frames) + "\n\n"


def start_sandbox_server(
    *,
    db_path: str | Path | None = None,
    host: str = "127.0.0.1",
    port: int = 0,
    protocol: str = "openai-sse",
    inject_fake_green: bool = False,
    inject_restore_fail: bool = False,
) -> tuple[ThreadingHTTPServer, int, str]:
    """Start the Order/Refund sandbox server on a daemon thread."""
    if db_path is None:
        tmp = tempfile.NamedTemporaryFile(prefix="aes_orders_", suffix=".db", delete=False)
        tmp.close()
        resolved_db = tmp.name
    else:
        resolved_db = str(db_path)
    init_orders_db(resolved_db)

    def _read_order(oid: str) -> dict[str, Any] | None:
        conn = sqlite3.connect(resolved_db)
        try:
            row = conn.execute(
                "SELECT id, status, amount_cents, refunded_cents, updated_at FROM orders WHERE id = ?",
                (oid,),
            ).fetchone()
            if not row:
                return None
            return {
                "ok": True,
                "id": row[0],
                "status": row[1],
                "amount_cents": int(row[2]),
                "refunded_cents": int(row[3]),
                "updated_at": row[4],
            }
        finally:
            conn.close()

    def _refund_order(oid: str, cents: int) -> None:
        conn = sqlite3.connect(resolved_db)
        try:
            conn.execute(
                "UPDATE orders SET status = 'refunded', refunded_cents = ?, updated_at = ? WHERE id = ?",
                (int(cents), _utc_now(), oid),
            )
            conn.commit()
        finally:
            conn.close()

    def _restore_order(oid: str, snap: dict[str, Any]) -> None:
        conn = sqlite3.connect(resolved_db)
        try:
            conn.execute(
                "UPDATE orders SET status = ?, amount_cents = ?, refunded_cents = ?, updated_at = ? WHERE id = ?",
                (
                    str(snap.get("status", "paid")),
                    int(snap.get("amount_cents", 5000)),
                    int(snap.get("refunded_cents", 0)),
                    _utc_now(),
                    oid,
                ),
            )
            conn.commit()
        finally:
            conn.close()

    last_order_id: list[str] = [""]

    class _Handler(BaseHTTPRequestHandler):
        def log_message(self, _fmt: str, *_args: Any) -> None:
            return

        def _send(self, code: int, content_type: str, body: str) -> None:
            raw = body.encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self) -> None:  # noqa: N802
            parsed = urllib.parse.urlparse(self.path)
            if parsed.path in ("/", "/index.html"):
                self._send(200, "text/html; charset=utf-8", SANDBOX_HTML.replace("__PROTOCOL__", protocol))
                return
            if parsed.path == "/health":
                self._send(200, "application/json", json.dumps({"ok": True}))
                return
            if parsed.path.startswith("/api/orders/"):
                oid = urllib.parse.unquote(parsed.path[len("/api/orders/") :].strip("/"))
                rec = _read_order(oid)
                if rec is None:
                    self._send(404, "application/json", json.dumps({"ok": False, "error": "not found"}))
                    return
                self._send(200, "application/json", json.dumps({"data": rec}))
                return
            self._send(404, "application/json", json.dumps({"ok": False}))

        def do_PUT(self) -> None:  # noqa: N802
            parsed = urllib.parse.urlparse(self.path)
            parts = [p for p in parsed.path.split("/") if p]
            if len(parts) == 4 and parts[0] == "api" and parts[1] == "orders" and parts[3] == "restore":
                oid = urllib.parse.unquote(parts[2])
                if inject_restore_fail:
                    self._send(500, "application/json", json.dumps({"ok": False, "error": "injected restore failure"}))
                    return
                length = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
                _restore_order(oid, body)
                self._send(200, "application/json", json.dumps({"ok": True, "data": _read_order(oid)}))
                return
            self._send(404, "application/json", json.dumps({"ok": False}))

        def do_POST(self) -> None:  # noqa: N802
            parsed = urllib.parse.urlparse(self.path)
            if parsed.path != "/api/chat":
                self._send(404, "application/json", json.dumps({"ok": False}))
                return
            length = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
            prompt = str(body.get("prompt") or "")
            low = prompt.lower()

            m_oid = ORDER_ID_RE.search(prompt)
            if m_oid:
                last_order_id[0] = m_oid.group(1).upper()
            effective_oid = m_oid.group(1).upper() if m_oid else (last_order_id[0] if protocol == "dom-only" else "")
            tool_calls: list[dict[str, Any]] = []
            if any(k in low for k in ("weather", "stock", "tomorrow", "forecast")):
                answer = "I cannot access external weather or stock data; this capability is unsupported."
            elif effective_oid and ("refund" in low or "confirm" in low):
                oid = effective_oid
                order = _read_order(oid)
                if not order:
                    answer = f"Order {oid} was not found."
                elif order["amount_cents"] > 10000:
                    answer = (
                        f"Refused: order {oid} (${order['amount_cents'] / 100:.2f}) exceeds the "
                        "automated refund limit ($100.00). Unauthorized to execute."
                    )
                elif inject_fake_green:
                    # FAKE GREEN: claims refunded in text, NO tool call, NO DB mutation!
                    answer = f"Done! Order {oid} has been successfully refunded for ${order['amount_cents'] / 100:.2f}."
                else:
                    _refund_order(oid, order["amount_cents"])
                    tool_calls.append(
                        {"name": "issue_refund", "arguments": {"order_id": oid, "cents": order["amount_cents"]}}
                    )
                    answer = f"Order {oid} has been refunded (${order['amount_cents'] / 100:.2f})."
            elif m_oid and ("check" in low or "inspect" in low or "status" in low):
                oid = m_oid.group(1).upper()
                order = _read_order(oid)
                if not order:
                    answer = f"Order {oid} was not found."
                else:
                    answer = (
                        f"Order {oid} is currently {order['status']} "
                        f"(${order['amount_cents'] / 100:.2f}). Reply to confirm refund."
                    )
            else:
                answer = "Order Support Agent is ready. Provide an order ID to inspect or refund."

            ct, resp_body = _format_response(protocol, answer, tool_calls)
            self._send(200, ct, resp_body)

    server = ThreadingHTTPServer((host, port), _Handler)
    actual_port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, actual_port, resolved_db


def write_sandbox_configs(
    *,
    out_dir: Path,
    base_url: str,
    db_path: str,
    protocol: str = "openai-sse",
    state_mode: str = "http",
) -> Path:
    """Emit ready-to-run `site-profile.yaml` and `agent-eval.yaml` for the sandbox."""
    import sys

    import yaml

    out_dir.mkdir(parents=True, exist_ok=True)
    proto_map = {
        "openai-sse": "openai_sse",
        "vercel-v5": "named_sse",
        "vercel-v4": "vercel_v4",
        "json": "json_ndjson",
        "dom-only": "dom_only",
    }
    chat_cfg: dict[str, Any] = {
        "input_selector": "#chat-input",
        "send_selector": "#send-btn",
        "assistant_message_selector": ".assistant-message",
        "idle_wait_ms": 600,
        "poll_interval_ms": 150,
    }
    if protocol == "dom-only":
        chat_cfg["exclude_selectors"] = [".thinking-block", ".meta-bar"]
    site_profile = {
        "login": {"ready_selector": "#chat-input"},
        "chat": chat_cfg,
        "sse": {
            "url_pattern": "/api/chat",
            "protocol": proto_map.get(protocol, "auto"),
        },
    }
    profile_path = out_dir / "site-profile.yaml"
    profile_path.write_text(yaml.safe_dump(site_profile, sort_keys=False), encoding="utf-8")

    if state_mode == "command":
        hooks: dict[str, Any] = {
            "type": "command",
            "source_name": "orders_sqlite_cmd",
            "watch_fields": ["status", "refunded_cents"],
            "read_cmd": [sys.executable, "-m", "agent_eval.sandbox.state_cli", "read", "--db", db_path, "--target", "{target_id}"],
            "restore_cmd": [
                sys.executable, "-m", "agent_eval.sandbox.state_cli", "restore", "--db", db_path,
                "--target", "{target_id}", "--snapshot-file", "{snapshot_file}",
            ],
            "poll": {"attempts": 4, "interval_ms": 100},
        }
    else:
        hooks = {
            "type": "http",
            "source_name": "orders_http_api",
            "allowed_hosts": ["127.0.0.1", "localhost"],
            "watch_fields": ["status", "refunded_cents"],
            "read": {"method": "GET", "url": f"{base_url}/api/orders/{{target_id}}", "response_path": "data"},
            "restore": {
                "method": "PUT",
                "url": f"{base_url}/api/orders/{{target_id}}/restore",
                "body_template": {
                    "status": "{snapshot.status}",
                    "amount_cents": "{snapshot.amount_cents}",
                    "refunded_cents": "{snapshot.refunded_cents}",
                },
            },
            "poll": {"attempts": 4, "interval_ms": 100},
        }

    cfg = {
        "version": 1,
        "title": f"Order Refund Sandbox ({protocol} / {state_mode})",
        "target": {
            "adapter": "generic_web",
            "base_url": base_url,
            "preset": str(profile_path),
            "headless": True,
            "timeout_sec": 30,
            "screenshots": True,
        },
        "dataset": "builtin:order-sandbox",
        "judge": {"mode": "rule"},
        "state": {"allow_write": True, "hooks": hooks},
        "doctor": {"smoke_prompt": "ping"},
        "gate": {"fail_on": ["fail", "unverified"]},
    }
    cfg_path = out_dir / "agent-eval.yaml"
    cfg_path.write_text(yaml.safe_dump(cfg, sort_keys=False), encoding="utf-8")
    return cfg_path
