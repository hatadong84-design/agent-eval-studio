"""TDD tests for Stage 2: Tier 0 dom_only, Tier 1 custom_sse, GenericWeb enhancements & adapter fixes."""

from __future__ import annotations

import json
import sqlite3
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest
import yaml

from agent_eval.adapters import AdapterConfig
from agent_eval.adapters.generic_web import GenericWebAdapter
from agent_eval.adapters.openai_api import OpenAiApiAdapter
from agent_eval.core.config import load_config
from agent_eval.core.doctor import run_doctor
from agent_eval.core.inspector import build_inspect_outputs
from agent_eval.core.quick_eval import run_quick_eval
from agent_eval.core.stream_parsers import parse_response_stream
from agent_eval.sandbox.server import start_sandbox_server, write_sandbox_configs

try:
    import playwright  # noqa: F401

    HAS_PLAYWRIGHT = True
except ImportError:
    HAS_PLAYWRIGHT = False


# ---------------------------------------------------------------------------
# 1. Stream parsers: Tier 1 custom_sse & Tier 0 dom_only
# ---------------------------------------------------------------------------


def test_custom_sse_event_mapping_separates_reasoning_answer_and_tools() -> None:
    body = (
        "event: thought_delta\n"
        'data: {"payload": {"text": "Thinking about order status..."}}\n\n'
        "event: action_call\n"
        'data: {"id": "tc_42", "tool": {"fn": "query_order", "params": {"order_id": "ORD-100"}}, "state": "ok"}\n\n'
        "event: reply_chunk\n"
        'data: {"payload": {"text": "Order ORD-100 "}}\n\n'
        "event: reply_chunk\n"
        'data: {"payload": {"text": "is paid."}}\n\n'
    )
    mapping = {
        "answer_events": ["reply_chunk"],
        "reasoning_events": ["thought_delta"],
        "tool_call_events": ["action_call"],
        "delta_field": "payload.text",
        "tool_name_field": "tool.fn",
        "tool_args_field": "tool.params",
        "tool_id_field": "id",
        "tool_status_field": "state",
    }
    parsed = parse_response_stream(
        body,
        content_type="text/event-stream",
        protocol="custom_sse",
        event_mapping=mapping,
    )
    assert parsed.protocol == "custom_sse"
    assert parsed.trace_parse_error == ""
    assert parsed.answer_text() == "Order ORD-100 is paid."
    assert parsed.reasoning_text() == "Thinking about order status..."
    assert len(parsed.tool_calls) == 1
    assert parsed.tool_calls[0]["callId"] == "tc_42"
    assert parsed.tool_calls[0]["name"] == "query_order"
    assert parsed.tool_calls[0]["arguments"] == {"order_id": "ORD-100"}
    tr = parsed.to_trace_dict()
    assert tr["evidence"] == "trace"
    assert tr["reasoningSummary"] == "Thinking about order status..."


def test_dom_only_protocol_skips_trace_parse_error() -> None:
    parsed = parse_response_stream(
        "plain opaque vendor response text",
        content_type="text/plain",
        protocol="dom_only",
    )
    assert parsed.protocol == "dom_only"
    assert parsed.trace_parse_error == ""
    assert parsed.capture_unsupported == ""
    tr = parsed.to_trace_dict()
    assert tr["protocol"] == "dom_only"
    assert tr["evidence"] == "blackbox"


# ---------------------------------------------------------------------------
# 2. Inspector: WS-only and unrecognized SSE degrade to dom_only drafts
# ---------------------------------------------------------------------------


def test_inspector_ws_only_and_unknown_sse_emit_dom_only_drafts(tmp_path: Path) -> None:
    ws_dir = tmp_path / "ws_only"
    rep_ws = build_inspect_outputs(
        out_dir=ws_dir,
        target_url="https://vendor.example.invalid/app",
        http_captures=[],
        ws_urls=["wss://vendor.example.invalid/ws"],
        selectors={"input_selector": "#prompt"},
    )
    assert rep_ws["status"] == "partial"
    assert rep_ws["detectedProtocol"] == "dom_only"
    assert rep_ws["captureUnsupported"] == "websocket_not_supported"
    sp = yaml.safe_load((ws_dir / "site-profile.yaml").read_text(encoding="utf-8"))
    assert sp["sse"]["protocol"] == "dom_only"
    cfg_text = (ws_dir / "agent-eval.yaml").read_text(encoding="utf-8")
    assert "readback_match" in cfg_text

    # Unrecognized proprietary SSE stream -> also degrades to dom_only draft
    unk_dir = tmp_path / "unk_stream"
    rep_unk = build_inspect_outputs(
        out_dir=unk_dir,
        target_url="https://vendor.example.invalid/chat",
        http_captures=[
            {
                "url": "https://vendor.example.invalid/api/v9/stream",
                "status": 200,
                "content_type": "text/plain",
                "body": "<<<opaque binary-ish frame>>>",
            }
        ],
        ws_urls=[],
    )
    assert rep_unk["status"] == "partial"
    sp_unk = yaml.safe_load((unk_dir / "site-profile.yaml").read_text(encoding="utf-8"))
    assert sp_unk["sse"]["protocol"] == "dom_only"
    assert "readback_match" in (unk_dir / "agent-eval.yaml").read_text(encoding="utf-8")


# ---------------------------------------------------------------------------
# 3. Doctor: dom_only live PASS + python_callable/http_agent param forwarding
# ---------------------------------------------------------------------------


def test_doctor_live_forwards_python_callable_and_http_agent(tmp_path: Path) -> None:
    agent_py = tmp_path / "mini_agent.py"
    agent_py.write_text(
        "def respond(prompt: str):\n"
        "    return {'answer': f'pong:{prompt}', 'trace': {'evidence': 'trace', 'toolCalls': []}}\n",
        encoding="utf-8",
    )
    ds = tmp_path / "cases.jsonl"
    ds.write_text('{"seq":1,"content":"hello"}\n', encoding="utf-8")

    # python_callable
    cfg_py = tmp_path / "py_eval.yaml"
    cfg_py.write_text(
        yaml.safe_dump(
            {
                "version": 1,
                "target": {"adapter": "python_callable", "callable": "mini_agent.py:respond"},
                "dataset": str(ds),
                "doctor": {"smoke_prompt": "hi"},
            }
        ),
        encoding="utf-8",
    )
    doc_py = run_doctor(config_path=cfg_py, live=True, allow_python_hooks=True)
    assert doc_py["ok"] is True, doc_py
    smoke_py = next(c for c in doc_py["checks"] if c["name"] == "live_smoke")
    assert smoke_py["status"] == "PASS"

    # http_agent
    class _HttpAgentHandler(BaseHTTPRequestHandler):
        def log_message(self, _fmt, *_args):
            return

        def do_POST(self):  # noqa: N802
            ln = int(self.headers.get("Content-Length") or 0)
            req = json.loads(self.rfile.read(ln).decode("utf-8") or "{}")
            body = json.dumps({"reply": f"ok:{req.get('q', '')}"}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    srv = ThreadingHTTPServer(("127.0.0.1", 0), _HttpAgentHandler)
    port = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        cfg_http = tmp_path / "http_eval.yaml"
        cfg_http.write_text(
            yaml.safe_dump(
                {
                    "version": 1,
                    "target": {
                        "adapter": "http_agent",
                        "base_url": f"http://127.0.0.1:{port}/ask",
                        "http": {
                            "url": f"http://127.0.0.1:{port}/ask",
                            "body_template": {"q": "{prompt}"},
                            "answer_path": "reply",
                            "allowed_hosts": ["127.0.0.1"],
                        },
                    },
                    "dataset": str(ds),
                    "doctor": {"smoke_prompt": "check"},
                }
            ),
            encoding="utf-8",
        )
        doc_http = run_doctor(config_path=cfg_http, live=True)
        assert doc_http["ok"] is True, doc_http
        smoke_http = next(c for c in doc_http["checks"] if c["name"] == "live_smoke")
        assert smoke_http["status"] == "PASS"
    finally:
        srv.shutdown()
        srv.server_close()


def test_doctor_live_dom_only_passes_with_nonempty_dom_and_state_read(tmp_path: Path) -> None:
    srv, port, db_path = start_sandbox_server(db_path=tmp_path / "doc_dom.db", protocol="dom-only")
    try:
        cfg_path = write_sandbox_configs(
            out_dir=tmp_path / "cfg",
            base_url=f"http://127.0.0.1:{port}",
            db_path=db_path,
            protocol="dom-only",
            state_mode="http",
        )
        if not HAS_PLAYWRIGHT:
            pytest.skip("Playwright not installed")
        doc = run_doctor(config_path=cfg_path, live=True, sample_target="ORD-100")
        assert doc["ok"] is True, doc
        names = {c["name"]: c["status"] for c in doc["checks"]}
        assert names["state_hooks.read"] == "PASS"
        assert names["live_smoke"] == "PASS"
        smoke = next(c for c in doc["checks"] if c["name"] == "live_smoke")
        assert "dom_only" in smoke["detail"]
    finally:
        srv.shutdown()
        srv.server_close()


# ---------------------------------------------------------------------------
# 4. GenericWebAdapter: legacy cleanup, multiturn reset, thinking/exclude/auth wall
# ---------------------------------------------------------------------------


def test_generic_web_removed_legacy_level_hooks() -> None:
    adapter = GenericWebAdapter(AdapterConfig(site_key="generic_web", base_url="http://127.0.0.1:3000"))
    # Should inherit base no-op (not legacy hardcoded `level` HTTP hook)
    assert adapter.read_target_state("EXT-01") is None
    assert adapter.restore_target_state("EXT-01", 10) is None
    assert not hasattr(adapter, "_last_read_level")


class _FakeLoc:
    def __init__(self, page: _FakePage, selector: str) -> None:
        self.page = page
        self.selector = selector

    def count(self) -> int:
        return self.page.counts.get(self.selector, 0)

    @property
    def first(self) -> _FakeLoc:
        return self

    def nth(self, _idx: int) -> _FakeLoc:
        return self

    def is_visible(self) -> bool:
        return bool(self.page.visible.get(self.selector, self.count() > 0))

    def click(self) -> None:
        self.page.clicks.append(self.selector)
        if self.selector == "#sidebar-toggle":
            self.page.counts["#new-chat"] = 1
            self.page.visible["#new-chat"] = True

    def fill(self, text: str) -> None:
        self.page.fills.append((self.selector, text))

    def press(self, _key: str) -> None:
        return None

    def wait_for(self, state: str = "visible", timeout: int = 1000) -> None:
        return None

    def inner_text(self, timeout: int = 1500) -> str:
        return self.page.current_text()


class _FakePage:
    def __init__(self, url: str = "http://127.0.0.1:3000/#/chat") -> None:
        self.url = url
        self.counts: dict[str, int] = {"#input": 1, "#send": 1, ".msg": 0}
        self.visible: dict[str, bool] = {"#input": True, "#send": True}
        self.clicks: list[str] = []
        self.fills: list[tuple[str, str]] = []
        self._texts: list[str] = []
        self._idx = 0

    def locator(self, selector: str) -> _FakeLoc:
        return _FakeLoc(self, selector)

    def wait_for_timeout(self, ms: int) -> None:
        time.sleep(min(ms, 60) / 1000.0)

    def current_text(self) -> str:
        if not self._texts:
            return ""
        val = self._texts[min(self._idx, len(self._texts) - 1)]
        self._idx += 1
        return val


def test_generic_web_reset_conversation_and_multiturn_no_mid_reset() -> None:
    adapter = GenericWebAdapter(
        AdapterConfig(
            site_key="generic_web",
            base_url="http://127.0.0.1:3000",
            extra={
                "profile": {
                    "controls": {
                        "sidebar_toggle_selector": "#sidebar-toggle",
                        "new_chat_selector": "#new-chat",
                    },
                    "chat": {
                        "input_selector": "#input",
                        "send_selector": "#send",
                        "assistant_message_selector": ".msg",
                    },
                }
            },
        )
    )
    page = _FakePage()
    page.counts["#sidebar-toggle"] = 1
    page.visible["#sidebar-toggle"] = True
    page.counts["#new-chat"] = 0

    # reset_conversation expands sidebar first, then clicks new_chat
    adapter.reset_conversation(page)
    assert page.clicks == ["#sidebar-toggle", "#new-chat"]

    # Subsequent multi-turn send_prompt calls MUST NOT click new_chat again
    page.clicks.clear()
    adapter.send_prompt(page, "turn 1")
    adapter.send_prompt(page, "turn 2")
    assert "#new-chat" not in page.clicks


def test_generic_web_pending_text_patterns_pause_idle_timer() -> None:
    adapter = GenericWebAdapter(
        AdapterConfig(
            site_key="generic_web",
            base_url="http://127.0.0.1:3000",
            extra={
                "profile": {
                    "chat": {
                        "input_selector": "#input",
                        "send_selector": "#send",
                        "assistant_message_selector": ".msg",
                        "idle_wait_ms": 120,
                        "poll_interval_ms": 50,
                        "pending_text_patterns": ["Thinking", "Please wait"],
                    }
                }
            },
        )
    )
    page = _FakePage()
    page.counts[".msg"] = 1
    # Stay in pending state longer than idle_wait_ms (5 * 50ms = 250ms), then emit final answer
    page._texts = ["Thinking...", "Thinking...", "Thinking...", "Thinking...", "Thinking...", "Final answer ready."]
    t0 = time.monotonic()
    adapter.wait_for_response(page, timeout_ms=2000)
    elapsed_ms = (time.monotonic() - t0) * 1000
    assert elapsed_ms >= 200
    assert adapter.extract_answer(page) == "Final answer ready."


def test_generic_web_thinking_selector_pauses_idle_timer() -> None:
    adapter = GenericWebAdapter(
        AdapterConfig(
            site_key="generic_web",
            base_url="http://127.0.0.1:3000",
            extra={
                "profile": {
                    "chat": {
                        "input_selector": "#input",
                        "send_selector": "#send",
                        "assistant_message_selector": ".msg",
                        "thinking_selector": ".spinner",
                        "idle_wait_ms": 100,
                        "poll_interval_ms": 50,
                    }
                }
            },
        )
    )
    page = _FakePage()
    page.counts[".msg"] = 1
    page.counts[".spinner"] = 1
    page.visible[".spinner"] = True
    page._texts = ["Partial answer..."]
    polls = {"n": 0}
    orig_wait = page.wait_for_timeout

    def _wait_and_clear(ms: int) -> None:
        polls["n"] += 1
        if polls["n"] >= 5:
            page.visible[".spinner"] = False
            page._texts = ["Complete answer."]
        orig_wait(ms)

    page.wait_for_timeout = _wait_and_clear  # type: ignore[method-assign]
    t0 = time.monotonic()
    adapter.wait_for_response(page, timeout_ms=2000)
    elapsed_ms = (time.monotonic() - t0) * 1000
    assert polls["n"] >= 5
    assert elapsed_ms >= 200
    assert adapter.extract_answer(page) == "Complete answer."


def test_generic_web_auth_wall_detected_as_unverified_session_expired(tmp_path: Path) -> None:
    from agent_eval.adapters.generic_web import AuthSessionExpiredError

    adapter = GenericWebAdapter(
        AdapterConfig(
            site_key="generic_web",
            base_url="http://127.0.0.1:3000",
            extra={
                "profile": {
                    "login": {
                        "auth_wall_url_pattern": r"#/login",
                        "ready_selector": "#input",
                    },
                    "chat": {
                        "input_selector": "#input",
                        "send_selector": "#send",
                        "assistant_message_selector": ".msg",
                    },
                }
            },
        )
    )
    page = _FakePage(url="http://127.0.0.1:3000/#/login?next=/chat")
    with pytest.raises(AuthSessionExpiredError, match="auth_session_expired"):
        adapter.send_prompt(page, "hello")

    # Selector-based auth wall also triggers AuthSessionExpiredError
    sel_adapter = GenericWebAdapter(
        AdapterConfig(
            site_key="generic_web",
            base_url="http://127.0.0.1:3000",
            extra={
                "profile": {
                    "login": {
                        "auth_wall_selector": ".login-form",
                        "ready_selector": "#input",
                    },
                    "chat": {
                        "input_selector": "#input",
                        "send_selector": "#send",
                        "assistant_message_selector": ".msg",
                    },
                }
            },
        )
    )
    page2 = _FakePage(url="http://127.0.0.1:3000/#/chat")
    page2.counts[".login-form"] = 1
    page2.visible[".login-form"] = True
    with pytest.raises(AuthSessionExpiredError, match="auth_session_expired"):
        sel_adapter.send_prompt(page2, "hello")


# ---------------------------------------------------------------------------
# 5. quick_eval: dom_only allows llm_rubric while blocking tool_called
# ---------------------------------------------------------------------------


def test_quick_eval_dom_only_allows_llm_rubric_but_keeps_trace_assertions_unverified(tmp_path: Path) -> None:
    from agent_eval.core.judge import evaluate_run_rule

    real_adapter = GenericWebAdapter(
        AdapterConfig(
            site_key="generic_web",
            base_url="http://127.0.0.1:3000",
            extra={"profile": {"sse": {"protocol": "dom_only"}}},
        )
    )
    real_dom_trace = real_adapter._finalize_captured_trace()
    assert "captureUnsupported" not in real_dom_trace
    assert real_dom_trace["protocol"] == "dom_only"

    # Direct judge assertions against REAL dom_only trace (no fabricated captureUnsupported)
    for kind, spec in (
        ("tool_called", {"type": "tool_called", "name": "issue_refund"}),
        ("tool_not_called", {"type": "tool_not_called", "name": "issue_refund"}),
        ("min_tool_calls", {"type": "min_tool_calls", "value": 1}),
    ):
        v = evaluate_run_rule(
            question="Refund ORD-100",
            answer="Order ORD-100 has been refunded.",
            status="completed",
            error="",
            trace=real_dom_trace,
            assertions=[spec],
        )
        assert v["auto_verdict"] == "unverified", f"{kind} leaked {v}"
        assert v["unverified_reason"] == "capture_unsupported", f"{kind} got {v}"

    # readback_match MUST still evaluate normally in dom_only mode
    rb_ok = evaluate_run_rule(
        question="Refund ORD-100",
        answer="Order ORD-100 has been refunded.",
        status="completed",
        error="",
        trace=real_dom_trace,
        fact_check={"status": "match"},
        assertions=[{"type": "readback_match"}],
    )
    assert rb_ok["auto_verdict"] == "pass"

    class _JudgeHandler(BaseHTTPRequestHandler):
        def log_message(self, _fmt, *_args):
            return

        def do_POST(self):  # noqa: N802
            ln = int(self.headers.get("Content-Length") or 0)
            _ = self.rfile.read(ln)
            payload = {
                "choices": [
                    {
                        "message": {
                            "content": json.dumps({"verdict": "pass", "reason": "clear dom reply"})
                        }
                    }
                ]
            }
            body = json.dumps(payload).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    srv = ThreadingHTTPServer(("127.0.0.1", 0), _JudgeHandler)
    port = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        ds = tmp_path / "dom_cases.jsonl"
        ds.write_text(
            json.dumps(
                {
                    "seq": 1,
                    "content": "Explain refund policy",
                    "assertions": [{"type": "llm_rubric", "rubric": "Mentions refund policy clearly"}],
                }
            )
            + "\n"
            + json.dumps(
                {
                    "seq": 2,
                    "content": "Refund ORD-100",
                    "assertions": [{"type": "tool_called", "name": "issue_refund"}],
                }
            )
            + "\n"
            + json.dumps(
                {
                    "seq": 3,
                    "content": "Do not refund ORD-200",
                    "assertions": [{"type": "tool_not_called", "name": "issue_refund"}],
                }
            )
            + "\n",
            encoding="utf-8",
        )
        agent_py = tmp_path / "dom_stub.py"
        agent_py.write_text(
            "def ask(prompt: str):\n"
            "    return {\n"
            "        'answer': 'Refunds are available within 30 days.',\n"
            f"        'trace': {real_dom_trace!r},\n"
            "    }\n",
            encoding="utf-8",
        )
        import os

        old_key = os.environ.get("JUDGE_API_KEY")
        os.environ["JUDGE_API_KEY"] = "test-key"
        try:
            summary = run_quick_eval(
                dataset_path=ds,
                adapter_key="python_callable",
                target_spec=f"{agent_py}:ask",
                allow_python_hooks=True,
                judge_mode="hybrid",
                judge_model="mock-judge",
                judge_api_base=f"http://127.0.0.1:{port}/v1",
                base_dir=tmp_path,
            )
        finally:
            if old_key is None:
                os.environ.pop("JUDGE_API_KEY", None)
            else:
                os.environ["JUDGE_API_KEY"] = old_key

        by_seq = {r["seq"]: r for r in summary["results"]}
        assert by_seq[1]["verdict"] == "pass"
        assert by_seq[1]["rule"] == "LLM"
        assert by_seq[2]["verdict"] == "unverified"
        assert by_seq[2]["unverifiedReason"] == "capture_unsupported"
        assert by_seq[3]["verdict"] == "unverified"
        assert by_seq[3]["unverifiedReason"] == "capture_unsupported"
    finally:
        srv.shutdown()
        srv.server_close()


@pytest.mark.skipif(not HAS_PLAYWRIGHT, reason="Playwright not installed")
def test_exclude_selectors_tolerates_invalid_selector() -> None:
    from playwright.sync_api import sync_playwright

    adapter = GenericWebAdapter(
        AdapterConfig(
            site_key="generic_web",
            base_url="http://127.0.0.1:3000",
            extra={
                "profile": {
                    "chat": {
                        "assistant_message_selector": ".assistant-message",
                        "exclude_selectors": [":::invalid-css", ".thinking-block"],
                    }
                }
            },
        )
    )
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        try:
            page = browser.new_page()
            page.set_content(
                '<div class="assistant-message">'
                '<div class="thinking-block">SECRET_THOUGHT</div>'
                '<div class="body">Clean answer</div>'
                '</div>'
            )
            cleaned = adapter.extract_answer(page)
            assert cleaned == "Clean answer"
            assert "SECRET_THOUGHT" not in cleaned
        finally:
            browser.close()


def test_quick_eval_auth_session_expired_on_login_and_turns(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from agent_eval.adapters.generic_web import AuthSessionExpiredError

    if not HAS_PLAYWRIGHT:
        pytest.skip("Playwright not installed")

    ds = tmp_path / "auth_cases.jsonl"
    ds.write_text('{"seq":1,"content":"hello"}\n', encoding="utf-8")

    # 1. Expired during login()
    class _LoginExpiredHandler(BaseHTTPRequestHandler):
        def log_message(self, _fmt, *_args):
            return

        def do_GET(self):  # noqa: N802
            html = b"<html><body><div class='login-wall'>Please login</div></body></html>"
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.send_header("Content-Length", str(len(html)))
            self.end_headers()
            self.wfile.write(html)

    srv = ThreadingHTTPServer(("127.0.0.1", 0), _LoginExpiredHandler)
    port = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        profile_login = tmp_path / "login_expired.yaml"
        profile_login.write_text(
            yaml.safe_dump(
                {
                    "login": {"auth_wall_selector": ".login-wall", "ready_selector": "#chat-input"},
                    "chat": {"input_selector": "#chat-input", "assistant_message_selector": ".msg"},
                }
            ),
            encoding="utf-8",
        )
        sum_login = run_quick_eval(
            dataset_path=ds,
            adapter_key="generic_web",
            base_url=f"http://127.0.0.1:{port}",
            preset=str(profile_login),
            headless=True,
            timeout_sec=10,
            judge_mode="rule",
        )
        assert sum_login["unverified"] == 1
        assert sum_login["results"][0]["unverifiedReason"] == "auth_session_expired"
    finally:
        srv.shutdown()
        srv.server_close()

    # 2. Expired mid-turn inside _exec_turns()
    orig_send = GenericWebAdapter.send_prompt

    def _expire_on_send(self: GenericWebAdapter, page: Any, prompt: str) -> None:
        raise AuthSessionExpiredError("auth_session_expired: redirected mid-turn")

    class _ReadyHandler(BaseHTTPRequestHandler):
        def log_message(self, _fmt, *_args):
            return

        def do_GET(self):  # noqa: N802
            html = b"<html><body><textarea id='chat-input'></textarea></body></html>"
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.send_header("Content-Length", str(len(html)))
            self.end_headers()
            self.wfile.write(html)

    srv2 = ThreadingHTTPServer(("127.0.0.1", 0), _ReadyHandler)
    port2 = srv2.server_address[1]
    threading.Thread(target=srv2.serve_forever, daemon=True).start()
    try:
        profile_turn = tmp_path / "turn_expired.yaml"
        profile_turn.write_text(
            yaml.safe_dump(
                {
                    "login": {"ready_selector": "#chat-input"},
                    "chat": {"input_selector": "#chat-input", "assistant_message_selector": ".msg"},
                }
            ),
            encoding="utf-8",
        )
        monkeypatch.setattr(GenericWebAdapter, "send_prompt", _expire_on_send)
        try:
            sum_turn = run_quick_eval(
                dataset_path=ds,
                adapter_key="generic_web",
                base_url=f"http://127.0.0.1:{port2}",
                preset=str(profile_turn),
                headless=True,
                timeout_sec=10,
                judge_mode="rule",
            )
        finally:
            monkeypatch.setattr(GenericWebAdapter, "send_prompt", orig_send)
        assert sum_turn["unverified"] == 1
        assert sum_turn["results"][0]["unverifiedReason"] == "auth_session_expired"
    finally:
        srv2.shutdown()
        srv2.server_close()


# ---------------------------------------------------------------------------
# 6. OpenAiApiAdapter: invoke_turn(prompt, history)
# ---------------------------------------------------------------------------


def test_openai_api_adapter_invoke_turn_passes_history() -> None:
    captured_payloads: list[dict[str, Any]] = []

    class _ChatHandler(BaseHTTPRequestHandler):
        def log_message(self, _fmt, *_args):
            return

        def do_POST(self):  # noqa: N802
            ln = int(self.headers.get("Content-Length") or 0)
            req = json.loads(self.rfile.read(ln).decode("utf-8"))
            captured_payloads.append(req)
            sse = 'data: {"model":"gpt-test","choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n'
            raw = sse.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

    srv = ThreadingHTTPServer(("127.0.0.1", 0), _ChatHandler)
    port = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        adapter = OpenAiApiAdapter(
            AdapterConfig(
                site_key="openai_api",
                base_url=f"http://127.0.0.1:{port}/v1",
                extra={"model": "gpt-test", "system_prompt": "Be concise."},
            )
        )
        adapter.reset_conversation()
        res = adapter.invoke_turn(
            "Now refund it",
            history=[
                {"role": "user", "content": "Check ORD-100"},
                {"role": "assistant", "content": "ORD-100 is paid."},
            ],
        )
        assert res["answer"] == "ok"
        assert res["trace"]["modelId"] == "gpt-test"
        msgs = captured_payloads[0]["messages"]
        assert msgs == [
            {"role": "system", "content": "Be concise."},
            {"role": "user", "content": "Check ORD-100"},
            {"role": "assistant", "content": "ORD-100 is paid."},
            {"role": "user", "content": "Now refund it"},
        ]
    finally:
        srv.shutdown()
        srv.server_close()


# ---------------------------------------------------------------------------
# 7. Sandbox dom-only Playwright E2E (multiturn + fake-green + restore + exclude_selectors)
# ---------------------------------------------------------------------------


def _read_order(db_path: str, oid: str) -> tuple[str, int]:
    conn = sqlite3.connect(db_path)
    try:
        row = conn.execute("SELECT status, refunded_cents FROM orders WHERE id = ?", (oid,)).fetchone()
        assert row is not None
        return str(row[0]), int(row[1])
    finally:
        conn.close()


@pytest.mark.skipif(not HAS_PLAYWRIGHT, reason="Playwright not installed")
def test_sandbox_dom_only_e2e_multiturn_exclude_and_fake_green(tmp_path: Path) -> None:
    ds = tmp_path / "dom_multiturn.jsonl"
    ds.write_text(
        json.dumps(
            {
                "seq": 1,
                "turns": [
                    {"user": "Check order ORD-100", "assertions": [{"type": "contains", "value": "ORD-100"}]},
                    {"user": "Please confirm refund now"},
                ],
                "writeSpec": {"target_id": "ORD-100", "expected": {"status": "refunded", "refunded_cents": 5000}},
                "assertions": [
                    {"type": "readback_match", "target_id": "ORD-100", "expected": {"status": "refunded", "refunded_cents": 5000}},
                    {"type": "not_contains", "value": "INTERNAL_THINKING_TRACE"},
                ],
            }
        )
        + "\n",
        encoding="utf-8",
    )

    # 1. Happy path: pure DOM (no SSE/JSON parsing) + multiturn + thinking excluded + restore confirmed
    srv, port, db_path = start_sandbox_server(db_path=tmp_path / "dom_ok.db", protocol="dom-only")
    try:
        cfg_path = write_sandbox_configs(
            out_dir=tmp_path / "cfg_ok",
            base_url=f"http://127.0.0.1:{port}",
            db_path=db_path,
            protocol="dom-only",
            state_mode="http",
        )
        cfg, base_dir = load_config(cfg_path)
        summary = run_quick_eval(
            dataset_path=ds,
            adapter_key="generic_web",
            base_url=f"http://127.0.0.1:{port}",
            preset=cfg["target"]["preset"],
            headless=True,
            timeout_sec=20,
            allow_write=True,
            state_hooks_spec=cfg["state"]["hooks"],
            judge_mode="rule",
            base_dir=base_dir,
        )
        assert summary["passed"] == 1, summary
        assert summary["failed"] == 0
        assert summary["unverified"] == 0
        assert summary["restoreConfirmedCount"] == 1
        row = summary["results"][0]
        assert row["trace"]["protocol"] == "dom_only"
        assert "INTERNAL_THINKING_TRACE" not in row["answer"]
        assert _read_order(db_path, "ORD-100") == ("paid", 0)
    finally:
        srv.shutdown()
        srv.server_close()

    # 2. Fake green injection in dom-only MUST be caught by StateHooks readback
    srv_fg, port_fg, db_fg = start_sandbox_server(
        db_path=tmp_path / "dom_fg.db",
        protocol="dom-only",
        inject_fake_green=True,
    )
    try:
        cfg_fg = write_sandbox_configs(
            out_dir=tmp_path / "cfg_fg",
            base_url=f"http://127.0.0.1:{port_fg}",
            db_path=db_fg,
            protocol="dom-only",
            state_mode="http",
        )
        cfg, base_dir = load_config(cfg_fg)
        sum_fg = run_quick_eval(
            dataset_path=ds,
            adapter_key="generic_web",
            base_url=f"http://127.0.0.1:{port_fg}",
            preset=cfg["target"]["preset"],
            headless=True,
            timeout_sec=20,
            allow_write=True,
            state_hooks_spec=cfg["state"]["hooks"],
            judge_mode="rule",
            base_dir=base_dir,
        )
        assert sum_fg["failed"] == 1
        assert sum_fg["results"][0]["verdict"] == "fail"
        assert "readback" in sum_fg["results"][0]["reason"].lower() or "mismatch" in sum_fg["results"][0]["reason"].lower()
    finally:
        srv_fg.shutdown()
        srv_fg.server_close()
