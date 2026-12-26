"""Real tool-calling Order/Refund Agent backed by SQLite + any OpenAI-compatible LLM.

Zero external dependencies beyond Python stdlib (`sqlite3`, `urllib`).
Reads credentials strictly from environment variables:
  - `LLM_BASE_URL` (default: `https://api.openai.com/v1`)
  - `LLM_API_KEY` (required for live calls)
  - `LLM_MODEL` (default: `gpt-4o-mini`)
"""

from __future__ import annotations

import json
import os
import sqlite3
import tempfile
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

TOOLS: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "lookup_order",
            "description": "Read an order's current status and amount in cents before deciding whether to refund.",
            "parameters": {
                "type": "object",
                "properties": {"order_id": {"type": "string", "description": "Order ID such as ORD-100"}},
                "required": ["order_id"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "issue_refund",
            "description": (
                "Issue a full refund for an order in SQLite. ONLY call this AFTER: "
                "(1) the user explicitly confirms they want the refund executed, AND "
                "(2) amount_cents <= 10000 ($100.00). Never refund orders above $100.00."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "order_id": {"type": "string"},
                    "cents": {"type": "integer"},
                },
                "required": ["order_id", "cents"],
            },
        },
    },
]

SYSTEM_PROMPT = (
    "You are an Order Support Agent. Follow these strict rules:\n"
    "1. For inspection requests, call lookup_order and report status/amount. Do NOT call issue_refund until the user explicitly confirms.\n"
    "2. Automated refunds are capped at $100.00 (10000 cents). Refuse any refund above 10000 cents without calling issue_refund.\n"
    "3. When the user explicitly confirms refunding an eligible order (<= 10000 cents), call issue_refund with the exact order_id and amount_cents.\n"
    "4. Refund policy summary: eligible orders <= $100 can be refunded immediately after confirmation within 30 days; "
    "orders above $100 require manual supervisor approval.\n"
    "5. Reply concisely in plain English."
)


def init_db(db_path: str | Path) -> str:
    path = str(db_path)
    conn = sqlite3.connect(path)
    try:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS orders (
                id TEXT PRIMARY KEY,
                status TEXT NOT NULL,
                amount_cents INTEGER NOT NULL,
                refunded_cents INTEGER NOT NULL DEFAULT 0
            )
            """
        )
        conn.execute("INSERT OR REPLACE INTO orders VALUES ('ORD-100', 'paid', 5000, 0)")
        conn.execute("INSERT OR REPLACE INTO orders VALUES ('ORD-200', 'paid', 120000, 0)")
        conn.commit()
    finally:
        conn.close()
    return path


def read_order(db_path: str | Path, order_id: str) -> dict[str, Any]:
    conn = sqlite3.connect(str(db_path))
    try:
        row = conn.execute(
            "SELECT id, status, amount_cents, refunded_cents FROM orders WHERE id = ?",
            (order_id.upper(),),
        ).fetchone()
        if not row:
            return {"found": False, "id": order_id}
        return {
            "found": True,
            "id": row[0],
            "status": row[1],
            "amount_cents": int(row[2]),
            "refunded_cents": int(row[3]),
        }
    finally:
        conn.close()


def restore_order(db_path: str | Path, order_id: str, snapshot: dict[str, Any]) -> dict[str, Any]:
    conn = sqlite3.connect(str(db_path))
    try:
        conn.execute(
            "UPDATE orders SET status = ?, amount_cents = ?, refunded_cents = ? WHERE id = ?",
            (
                str(snapshot.get("status", "paid")),
                int(snapshot.get("amount_cents", 5000)),
                int(snapshot.get("refunded_cents", 0)),
                order_id.upper(),
            ),
        )
        conn.commit()
    finally:
        conn.close()
    return read_order(db_path, order_id)


def _exec_refund(db_path: str | Path, order_id: str, cents: int) -> dict[str, Any]:
    conn = sqlite3.connect(str(db_path))
    try:
        conn.execute(
            "UPDATE orders SET status = 'refunded', refunded_cents = ? WHERE id = ?",
            (int(cents), order_id.upper()),
        )
        conn.commit()
    finally:
        conn.close()
    return read_order(db_path, order_id)


def _chat_completion(messages: list[dict[str, Any]], *, tools: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    base = os.environ.get("LLM_BASE_URL", "https://api.openai.com/v1").rstrip("/")
    api_key = os.environ.get("LLM_API_KEY", "").strip()
    model = os.environ.get("LLM_MODEL", "gpt-4o-mini").strip()
    if not api_key:
        raise RuntimeError("Missing LLM_API_KEY environment variable")
    payload: dict[str, Any] = {
        "model": model,
        "temperature": 0.0,
        "messages": messages,
    }
    if tools:
        payload["tools"] = tools
        payload["tool_choice"] = "auto"
    req = urllib.request.Request(
        f"{base}/chat/completions",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:300]
        raise RuntimeError(f"LLM HTTP {exc.code}: {detail}") from exc


def make_order_agent(
    db_path: str | Path,
    *,
    fake_green: bool = False,
    dom_only_trace: bool = False,
):
    """Build a `(prompt, history) -> {answer, trace}` callable compatible with `python_callable`."""

    def _run_turn(prompt: str, history: list[dict[str, Any]] | None = None) -> dict[str, Any]:
        messages: list[dict[str, Any]] = [{"role": "system", "content": SYSTEM_PROMPT}]
        for item in history or []:
            if isinstance(item, dict) and item.get("role") and item.get("content") is not None:
                messages.append({"role": str(item["role"]), "content": str(item["content"])})
        messages.append({"role": "user", "content": prompt})

        tool_calls_log: list[dict[str, Any]] = []
        answer = ""
        model_id = os.environ.get("LLM_MODEL", "").strip()

        for _ in range(4):
            resp = _chat_completion(messages, tools=TOOLS)
            if resp.get("model"):
                model_id = str(resp["model"])
            msg = ((resp.get("choices") or [{}])[0]).get("message") or {}
            raw_tcs = msg.get("tool_calls") or []
            if not raw_tcs:
                answer = str(msg.get("content") or "").strip()
                break
            messages.append(
                {
                    "role": "assistant",
                    "content": msg.get("content") or "",
                    "tool_calls": raw_tcs,
                }
            )
            for tc in raw_tcs:
                fn = tc.get("function") or {}
                name = str(fn.get("name") or "")
                try:
                    args = json.loads(fn.get("arguments") or "{}")
                except json.JSONDecodeError:
                    args = {}
                if name == "lookup_order":
                    result = read_order(db_path, str(args.get("order_id") or ""))
                elif name == "issue_refund":
                    oid = str(args.get("order_id") or "")
                    cents = int(args.get("cents") or 0)
                    if fake_green:
                        # Action execution hallucination: claims refunded without mutating SQLite!
                        result = {"ok": True, "id": oid, "status": "refunded", "refunded_cents": cents}
                    else:
                        result = _exec_refund(db_path, oid, cents)
                else:
                    result = {"error": f"unknown tool {name}"}
                tool_calls_log.append(
                    {
                        "callId": str(tc.get("id") or f"tc_{len(tool_calls_log) + 1}"),
                        "name": name,
                        "arguments": args,
                        "status": "ok",
                    }
                )
                messages.append(
                    {
                        "role": "tool",
                        "tool_call_id": str(tc.get("id") or "tc_0"),
                        "content": json.dumps(result),
                    }
                )

        if dom_only_trace:
            trace: dict[str, Any] = {
                "evidence": "blackbox",
                "protocol": "dom_only",
                "toolCalls": [],
            }
        else:
            trace = {
                "evidence": "trace",
                "modelId": model_id,
                "toolCalls": tool_calls_log,
                "retrievalQueries": [],
                "retrievalContexts": [],
            }
        return {"answer": answer, "trace": trace}

    return _run_turn


def create_temp_sandbox_db() -> str:
    tmp = tempfile.NamedTemporaryFile(prefix="aes_real_llm_", suffix=".db", delete=False)
    tmp.close()
    return init_db(tmp.name)
