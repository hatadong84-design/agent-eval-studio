"""TDD tests for v1.2.4 P2 polish: observed tool args, iframe-aware inspect, bilingual report consistency."""

from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest
import yaml

from agent_eval.core import inspector, judge, messages, report_html

# ---------------------------------------------------------------------------
# P2-A: tool_args_match failures include actual observed arguments
# ---------------------------------------------------------------------------


def test_tool_args_match_observed_calls_include_actual_args() -> None:
    trace: dict[str, Any] = {
        "evidence": "trace",
        "toolCalls": [
            {
                "turn": 1,
                "callId": "call_1",
                "name": "mcp__srv__project_inspect",
                "arguments": {"zone": "all", "limit": 5},
                "status": "completed",
            }
        ],
    }
    v = judge.evaluate_run_rule(
        "inspect lights",
        "Checked.",
        "completed",
        "",
        trace,
        assertions=[
            {"type": "tool_args_match", "name": "mcp__srv__project_inspect", "expected": {"zone": "east"}}
        ],
    )
    assert v["auto_verdict"] == "fail"
    assert v["auto_rule"] == "R10"
    assert 'mcp__srv__project_inspect(completed, args={"limit": 5, "zone": "all"})' in v["auto_reason"]

    # JSON-string arguments are parsed before formatting
    trace_str_args = {
        "evidence": "trace",
        "toolCalls": [
            {
                "turn": 1,
                "callId": "call_2",
                "name": "lookup",
                "arguments": '{"zone": "all"}',
                "status": "ok",
            }
        ],
    }
    v_str = judge.evaluate_run_rule(
        "q",
        "Checked.",
        "completed",
        "",
        trace_str_args,
        assertions=[{"type": "tool_args_match", "name": "lookup", "expected": {"zone": "east"}}],
    )
    assert 'lookup(ok, args={"zone": "all"})' in v_str["auto_reason"]

    # Long argument payloads are truncated to ~120 chars
    long_trace = {
        "evidence": "trace",
        "toolCalls": [
            {
                "turn": 1,
                "callId": "call_3",
                "name": "lookup",
                "arguments": {"blob": "x" * 400},
                "status": "completed",
            }
        ],
    }
    v_long = judge.evaluate_run_rule(
        "q",
        "Checked.",
        "completed",
        "",
        long_trace,
        assertions=[{"type": "tool_args_match", "name": "lookup", "expected": {"zone": "east"}}],
    )
    reason = v_long["auto_reason"]
    args_seg = reason.split("args=", 1)[1].rsplit(")]", 1)[0]
    assert args_seg.endswith("…")
    assert len(args_seg) <= 120


def test_tool_called_failure_stays_concise_without_args() -> None:
    trace: dict[str, Any] = {
        "evidence": "trace",
        "toolCalls": [
            {"turn": 1, "callId": "c1", "name": "mcp__srv__lookup", "arguments": {"id": "1"}, "status": "completed"}
        ],
    }
    v = judge.evaluate_run_rule(
        "q",
        "Checked.",
        "completed",
        "",
        trace,
        assertions=[{"type": "tool_called", "name": "lookup"}],
    )
    assert v["auto_verdict"] == "fail"
    assert "mcp__srv__lookup(completed)" in v["auto_reason"]
    assert "args=" not in v["auto_reason"]


# ---------------------------------------------------------------------------
# P2-C: English capture_unsupported banner mentions unmapped custom_sse payloads
# ---------------------------------------------------------------------------


def test_capture_unsupported_banner_labels_mention_unmapped_payload() -> None:
    assert "unmapped custom_sse tool payload" in messages.UNVERIFIED_REASON_LABELS["capture_unsupported"]
    summary: dict[str, Any] = {
        "title": "Unmapped SSE Report",
        "adapter": "generic_web",
        "judgeMode": "rule",
        "dataset": "cases.jsonl",
        "generatedAt": "2026-12-28T00:00:00Z",
        "total": 1,
        "passed": 0,
        "failed": 0,
        "unsupported": 0,
        "unverified": 1,
        "unverifiedBreakdown": {"capture_unsupported": 1},
        "wilson95": {"rate": 0.0, "low": 0.0, "high": 0.79, "N": 0},
        "results": [
            {
                "seq": 1,
                "question": "Query device count",
                "answer": "There are 91 devices.",
                "verdict": "unverified",
                "rule": "R03",
                "layer": "trace",
                "latencySec": 0.5,
                "reason": "Unverified (tool_called): capture_unsupported (custom_sse_unmapped_tool_payload)",
                "unverifiedReason": "capture_unsupported",
            }
        ],
    }
    html_text = report_html.render_html_report(summary)
    assert "unmapped custom_sse tool payload" in html_text
    assert "未映射工具载荷" in html_text


# ---------------------------------------------------------------------------
# P2-D: Chinese report localizes sentinel restore status values
# ---------------------------------------------------------------------------


def test_report_sentinel_restore_status_is_localized_in_chinese() -> None:
    pytest.importorskip("playwright.sync_api")
    from playwright.sync_api import sync_playwright

    summary: dict[str, Any] = {
        "title": "Sentinel i18n Report",
        "adapter": "http_agent",
        "judgeMode": "rule",
        "dataset": "cases.jsonl",
        "generatedAt": "2026-12-28T00:00:00Z",
        "total": 1,
        "passed": 0,
        "failed": 1,
        "unsupported": 0,
        "unverified": 0,
        "wilson95": {"rate": 0.0, "low": 0.0, "high": 0.79, "N": 1},
        "results": [
            {
                "seq": 1,
                "question": "Refund ORD-100",
                "answer": "Refunded ORD-100.",
                "verdict": "fail",
                "rule": "R05",
                "layer": "readback",
                "latencySec": 0.5,
                "reason": "Sentinel target(s) mutated (ORD-200)",
                "factCheck": {
                    "status": "mismatch",
                    "targetId": "ORD-100",
                    "before": {"status": "paid"},
                    "after": {"status": "refunded"},
                    "expected": {"status": "refunded"},
                    "sentinelViolations": {"ORD-200": {"status": {"before": "paid", "after": "refunded"}}},
                },
                "restore": {
                    "restoreStatus": "confirmed",
                    "restored": {"status": "paid"},
                    "sentinelRestores": {"ORD-200": {"restoreStatus": "confirmed", "attempts": 1}},
                },
            }
        ],
    }
    html_text = report_html.render_html_report(summary)
    assert "restoreStatus: { confirmed: '已确认'" in html_text
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        page = browser.new_page()
        page.set_content(html_text)
        page.click("#langBtn")
        page.click("tr.row[data-seq='1']")
        alert_zh = page.locator(".sentinel-alert").inner_text()
        assert "自动还原状态" in alert_zh
        assert "已确认" in alert_zh
        assert "confirmed" not in alert_zh
        modal_zh = page.locator("#modalBody").inner_text()
        assert "还原: 已确认" in modal_zh
        assert "RESTORE: CONFIRMED" not in modal_zh.upper()
        browser.close()


# ---------------------------------------------------------------------------
# P2-B: headless inspect finds iframe chat inputs & fails with actionable hints
# ---------------------------------------------------------------------------


def test_non_interactive_inspect_detects_iframe_chat_and_writes_frame_selector(tmp_path: Path) -> None:
    pytest.importorskip("playwright.sync_api")

    index_html = b"""<!doctype html><html><body>
      <h1>Portal</h1>
      <iframe id="chat-frame" src="/chat.html" style="width:520px;height:420px;border:1px solid #ccc"></iframe>
    </body></html>"""
    chat_html = b"""<!doctype html><html><body>
      <div id="msgs"></div>
      <form id="chat-form">
        <textarea id="chat-input" placeholder="ask"></textarea>
        <button id="send-btn" type="submit">Send</button>
      </form>
      <script>
        document.getElementById('chat-form').onsubmit = async (ev) => {
          ev.preventDefault();
          const text = document.getElementById('chat-input').value;
          const r = await fetch('/api/chat', {method: 'POST', body: JSON.stringify({q: text})});
          const data = await r.json();
          const d = document.createElement('div');
          d.className = 'assistant-message';
          d.textContent = data.reply;
          document.getElementById('msgs').appendChild(d);
        };
      </script>
    </body></html>"""

    class _H(BaseHTTPRequestHandler):
        def log_message(self, _fmt: str, *_args: Any) -> None:
            return

        def do_GET(self) -> None:  # noqa: N802
            body = chat_html if self.path.startswith("/chat.html") else index_html
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()
            self.wfile.write(body)

        def do_POST(self) -> None:  # noqa: N802
            self.rfile.read(int(self.headers.get("Content-Length") or 0))
            payload = json.dumps({"reply": "Pong from iframe sandbox."}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

    srv = ThreadingHTTPServer(("127.0.0.1", 0), _H)
    th = threading.Thread(target=srv.serve_forever, daemon=True)
    th.start()
    try:
        out_dir = tmp_path / "iframe_out"
        url = f"http://127.0.0.1:{srv.server_address[1]}/"
        rep = inspector.run_non_interactive_inspect(url, out_dir=out_dir, prompt="ping", timeout_sec=12)
        assert rep["status"] in ("ok", "partial")
        assert rep.get("frameSelector") == "iframe#chat-frame"
        assert (rep.get("candidateSelectors") or {}).get("input_selector") == "#chat-input"

        sp = yaml.safe_load((out_dir / "site-profile.yaml").read_text(encoding="utf-8"))
        chat = sp["chat"]
        assert chat["frame_selector"] == "iframe#chat-frame"
        assert chat["input_selector"] == "#chat-input"
        assert chat["send_selector"] in ("#send-btn", 'button[type="submit"]')
        assert "assistant-message" in str(chat["assistant_message_selector"])
        assert sp["login"]["ready_selector"] == "#chat-input"
        sp_text = (out_dir / "site-profile.yaml").read_text(encoding="utf-8")
        assert "frame_selector scopes input/send/assistant selectors" in sp_text
    finally:
        srv.shutdown()


def test_non_interactive_inspect_timeout_gives_actionable_hints_and_redacts_url(tmp_path: Path) -> None:
    pytest.importorskip("playwright.sync_api")

    page_html = b"""<!doctype html><html><body><h1>No chat here</h1></body></html>"""

    class _H(BaseHTTPRequestHandler):
        def log_message(self, _fmt: str, *_args: Any) -> None:
            return

        def do_GET(self) -> None:  # noqa: N802
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()
            self.wfile.write(page_html)

    srv = ThreadingHTTPServer(("127.0.0.1", 0), _H)
    th = threading.Thread(target=srv.serve_forever, daemon=True)
    th.start()
    try:
        url = f"http://127.0.0.1:{srv.server_address[1]}/?token=supersecret123"
        with pytest.raises(RuntimeError) as exc_info:
            inspector.run_non_interactive_inspect(url, out_dir=tmp_path / "hint_out", prompt="ping", timeout_sec=2)
        msg = str(exc_info.value)
        assert "Could not find a visible chat input" in msg
        assert "2.0s" in msg
        assert "--click" in msg
        assert "chat.frame_selector" in msg
        assert "supersecret123" not in msg
        assert "?<redacted>" in msg
        assert not (tmp_path / "hint_out" / "inspect-report.json").exists()
    finally:
        srv.shutdown()


def test_non_interactive_inspect_missing_click_target_gives_actionable_hint(tmp_path: Path) -> None:
    pytest.importorskip("playwright.sync_api")

    page_html = b"""<!doctype html><html><body><textarea id="chat-input"></textarea></body></html>"""

    class _H(BaseHTTPRequestHandler):
        def log_message(self, _fmt: str, *_args: Any) -> None:
            return

        def do_GET(self) -> None:  # noqa: N802
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()
            self.wfile.write(page_html)

    srv = ThreadingHTTPServer(("127.0.0.1", 0), _H)
    th = threading.Thread(target=srv.serve_forever, daemon=True)
    th.start()
    try:
        url = f"http://127.0.0.1:{srv.server_address[1]}/"
        with pytest.raises(RuntimeError) as exc_info:
            inspector.run_non_interactive_inspect(
                url,
                out_dir=tmp_path / "click_out",
                pre_clicks=[".chat-fab"],
                prompt="ping",
                timeout_sec=2,
            )
        msg = str(exc_info.value)
        assert "--click selector '.chat-fab' was not visible" in msg
        assert "omit --click" in msg
    finally:
        srv.shutdown()
