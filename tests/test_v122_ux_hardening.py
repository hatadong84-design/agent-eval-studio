"""TDD tests for v1.2.2 UX hardening & black-box onboarding improvements (Modules 1-5)."""

from __future__ import annotations

import json
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest
import yaml

from agent_eval.adapters.base import AdapterConfig
from agent_eval.adapters.generic_web import AuthSessionExpiredError, GenericWebAdapter
from agent_eval.adapters.http_agent import HttpAgentAdapter
from agent_eval.core import doctor, inspector, judge, quick_eval, report_html, stream_parsers
from agent_eval.core.write_guard import execute_with_write_guard

# ---------------------------------------------------------------------------
# Module 1: Auth-wall race polling, timeout_sec enforcement & URL redaction
# ---------------------------------------------------------------------------


def test_redact_url_strips_query_and_sensitive_fragments() -> None:
    from agent_eval.adapters.generic_web import redact_url

    assert (
        redact_url("https://app.example.test/#/login?redirect=/dash&token=abc")
        == "https://app.example.test/#/login?<redacted>"
    )
    assert redact_url("https://app.example.test/chat?token=xyz") == "https://app.example.test/chat?<redacted>"
    assert redact_url("https://app.example.test/#access_token=abc") == "https://app.example.test/#<redacted>"
    assert redact_url("https://app.example.test/#/dashboard") == "https://app.example.test/#/dashboard"


def test_generic_web_login_detects_delayed_spa_auth_wall_and_respects_timeout(tmp_path: Path) -> None:
    pytest.importorskip("playwright.sync_api")
    from playwright.sync_api import sync_playwright

    html_delayed_login = b"""<!doctype html><html><body>
      <div id="app">Loading...</div>
      <script>
        setTimeout(() => {
          location.hash = '#/login?token=secret123';
          document.getElementById('app').innerHTML = '<input type="password" />';
        }, 400);
      </script>
    </body></html>"""
    html_never_ready = b"""<!doctype html><html><body><div>No chat input here</div></body></html>"""

    class _H(BaseHTTPRequestHandler):
        def log_message(self, _fmt: str, *_args: Any) -> None:
            return

        def do_GET(self) -> None:  # noqa: N802
            body = html_never_ready if self.path.startswith("/never") else html_delayed_login
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()
            self.wfile.write(body)

    srv = ThreadingHTTPServer(("127.0.0.1", 0), _H)
    th = threading.Thread(target=srv.serve_forever, daemon=True)
    th.start()
    try:
        base_url = f"http://127.0.0.1:{srv.server_address[1]}"
        prof = tmp_path / "spa.yaml"
        prof.write_text(
            yaml.safe_dump(
                {
                    "login": {
                        "ready_selector": "textarea",
                        "auth_wall_url_pattern": "#/login",
                        "auth_wall_selector": 'input[type="password"]',
                    },
                    "chat": {"input_selector": "textarea", "assistant_message_selector": ".reply"},
                    "sse": {"protocol": "dom_only"},
                }
            ),
            encoding="utf-8",
        )
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True)
            page = browser.new_page()

            adapter1 = GenericWebAdapter(
                AdapterConfig(
                    site_key="generic_web",
                    base_url=f"{base_url}/",
                    timeout_ms=5000,
                    extra={"config_path": str(prof)},
                )
            )
            t0 = time.monotonic()
            with pytest.raises(AuthSessionExpiredError) as exc_info:
                adapter1.login(page, adapter1.config)
            elapsed1 = time.monotonic() - t0
            assert elapsed1 < 3.0, f"auth-wall took too long: {elapsed1:.2f}s"
            assert "secret123" not in str(exc_info.value)

            adapter2 = GenericWebAdapter(
                AdapterConfig(
                    site_key="generic_web",
                    base_url=f"{base_url}/never",
                    timeout_ms=2000,
                    extra={"config_path": str(prof)},
                )
            )
            t1 = time.monotonic()
            with pytest.raises(TimeoutError) as timeout_exc:
                adapter2.login(page, adapter2.config)
            elapsed2 = time.monotonic() - t1
            assert elapsed2 < 4.5, f"timeout_sec=2 not honored: {elapsed2:.2f}s"
            assert "2" in str(timeout_exc.value)
            browser.close()
    finally:
        srv.shutdown()


def test_doctor_format_live_smoke_error_classifies_auth_and_timeout_with_redaction() -> None:
    auth_msg = doctor._format_live_smoke_error(
        AuthSessionExpiredError("auth_session_expired: redirected to login URL"),
        current_url="https://app.example.test/#/login?token=secret999",
    )
    assert "secret999" not in auth_msg
    assert "storage_state" in auth_msg
    assert "inspect" in auth_msg
    assert "drawer" not in auth_msg.lower()

    to_msg = doctor._format_live_smoke_error(
        TimeoutError("Locator.wait_for: Timeout 5000ms exceeded"),
        current_url="https://app.example.test/#/dashboard?session=abc",
    )
    assert "session=abc" not in to_msg
    assert "setup_steps:" in to_msg
    assert "ready_selector" in to_msg


# ---------------------------------------------------------------------------
# Module 2: custom_sse nested/multi-path mapping & anti-fake tool trace
# ---------------------------------------------------------------------------


def test_custom_sse_nested_tool_mapping_and_refuses_fake_tool_name() -> None:
    sse_body = (
        "event: tool_event\n"
        'data: {"event":{"type":"tool_call","item":{"id":"c1","name":"project_inspect","arguments":"{\\"scope\\":\\"all\\"}"}}}\n\n'
        "event: tool_event\n"
        'data: {"event":{"type":"tool_result","tool_name":"project_inspect","output":"ok"}}\n\n'
        "event: msg_delta\n"
        'data: {"delta":"All projects inspected."}\n\n'
    )

    # 1. Unmapped tool_name_field -> MUST NOT fabricate name="tool"; MUST fail closed as unverified(R03)
    res_unmapped = stream_parsers.parse_response_stream(
        sse_body,
        content_type="text/event-stream",
        protocol="custom_sse",
        event_mapping={
            "answer_events": ["msg_delta"],
            "tool_call_events": ["tool_event"],
            "delta_field": "delta",
        },
    )
    assert res_unmapped.tool_calls == []
    assert res_unmapped.capture_unsupported == "custom_sse_unmapped_tool_payload"
    v_unmapped = judge.evaluate_run_rule(
        "inspect projects",
        res_unmapped.answer_text(),
        "completed",
        "",
        res_unmapped.to_trace_dict(),
        assertions=[{"type": "tool_called", "name": "project_inspect"}],
    )
    assert v_unmapped["auto_verdict"] == "unverified"
    assert v_unmapped["auto_rule"] == "R03"
    assert "tool_name_field" in v_unmapped["auto_reason"]

    # 2. Proper nested + list fallback mapping + subtype merge -> 1 clean tool call, pass
    res_mapped = stream_parsers.parse_response_stream(
        sse_body,
        content_type="text/event-stream",
        protocol="custom_sse",
        event_mapping={
            "answer_events": ["msg_delta"],
            "tool_call_events": ["tool_event"],
            "delta_field": "delta",
            "tool_name_field": ["event.item.name", "event.tool_name"],
            "tool_args_field": "event.item.arguments",
            "tool_id_field": "event.item.id",
            "tool_subtype_field": "event.type",
            "tool_result_field": "event.output",
        },
    )
    assert len(res_mapped.tool_calls) == 1
    tc = res_mapped.tool_calls[0]
    assert tc["name"] == "project_inspect"
    assert tc["arguments"] == {"scope": "all"}
    assert tc.get("resultSummary") == "ok"
    assert not res_mapped.capture_unsupported
    v_mapped = judge.evaluate_run_rule(
        "inspect projects",
        res_mapped.answer_text(),
        "completed",
        "",
        res_mapped.to_trace_dict(),
        assertions=[{"type": "tool_called", "name": "project_inspect"}],
    )
    assert v_mapped["auto_verdict"] == "pass"


# ---------------------------------------------------------------------------
# Module 3: inspect non-TTY guard & --non-interactive mode
# ---------------------------------------------------------------------------


def test_inspector_interactive_fails_fast_when_not_tty(monkeypatch: Any) -> None:
    monkeypatch.setattr(sys.stdin, "isatty", lambda: False)
    with pytest.raises(RuntimeError) as exc_info:
        inspector.run_interactive_inspect("https://example.invalid")
    assert "--non-interactive" in str(exc_info.value)


def test_inspector_non_interactive_e2e_writes_enabled_setup_steps(tmp_path: Path) -> None:
    pytest.importorskip("playwright.sync_api")

    page_html = b"""<!doctype html><html><body>
      <div class="chat-fab" style="cursor:pointer;">Open AI</div>
      <div id="drawer" style="display:none;">
        <div id="msgs"></div>
        <textarea class="chat-input"></textarea>
        <button id="send-btn" type="submit">Send</button>
      </div>
      <script>
        document.querySelector('.chat-fab').onclick = () => {
          document.getElementById('drawer').style.display = 'block';
        };
        document.getElementById('send-btn').onclick = async () => {
          const r = await fetch('/api/chat', {method: 'POST', body: JSON.stringify({q: 'ping'})});
          const data = await r.json();
          const d = document.createElement('div');
          d.className = 'reply-bubble';
          d.textContent = data.reply;
          document.getElementById('msgs').appendChild(d);
        };
      </script>
    </body></html>"""

    class _H(BaseHTTPRequestHandler):
        def log_message(self, _fmt: str, *_args: Any) -> None:
            return

        def do_GET(self) -> None:  # noqa: N802
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()
            self.wfile.write(page_html)

        def do_POST(self) -> None:  # noqa: N802
            self.rfile.read(int(self.headers.get("Content-Length") or 0))
            payload = json.dumps({"reply": "Pong from non-interactive sandbox."}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

    srv = ThreadingHTTPServer(("127.0.0.1", 0), _H)
    th = threading.Thread(target=srv.serve_forever, daemon=True)
    th.start()
    try:
        out_dir = tmp_path / "ni_out"
        url = f"http://127.0.0.1:{srv.server_address[1]}/"
        rep = inspector.run_non_interactive_inspect(
            url,
            out_dir=out_dir,
            pre_clicks=[".chat-fab"],
            prompt="ping",
            timeout_sec=15,
        )
        assert rep["status"] in ("ok", "partial")
        assert (out_dir / "inspect-report.json").is_file()
        assert (out_dir / "agent-eval.yaml").is_file()
        assert (out_dir / "cases.jsonl").is_file()
        sp = yaml.safe_load((out_dir / "site-profile.yaml").read_text(encoding="utf-8"))
        assert sp["login"]["ready_selector"] == ".chat-fab"
        assert isinstance(sp.get("setup_steps"), list) and len(sp["setup_steps"]) >= 2
        assert sp["setup_steps"][0] == {"action": "click", "selector": ".chat-fab"}
        assert sp["setup_steps"][1]["action"] == "wait"
    finally:
        srv.shutdown()


# ---------------------------------------------------------------------------
# Module 4: Assertion schema validation, eval preflight env check, doctor FAIL & rerun merge
# ---------------------------------------------------------------------------


def test_load_dataset_validates_assertion_schema_and_names_missing_field(tmp_path: Path) -> None:
    ds = tmp_path / "bad_assert.jsonl"
    ds.write_text(
        json.dumps({"seq": 1, "content": "hi", "assertions": [{"type": "contains", "text": "ORD-100"}]}) + "\n",
        encoding="utf-8",
    )
    with pytest.raises(ValueError) as exc_info:
        quick_eval.load_dataset(ds)
    msg = str(exc_info.value)
    assert "'value'" in msg
    assert "text" in msg


def test_cli_eval_blocks_unresolved_env_vars_before_http_call(tmp_path: Path) -> None:
    hits = {"count": 0}

    class _H(BaseHTTPRequestHandler):
        def log_message(self, _fmt: str, *_args: Any) -> None:
            return

        def do_POST(self) -> None:  # noqa: N802
            hits["count"] += 1
            self.send_response(200)
            self.end_headers()

    srv = ThreadingHTTPServer(("127.0.0.1", 0), _H)
    th = threading.Thread(target=srv.serve_forever, daemon=True)
    th.start()
    try:
        ds = tmp_path / "c.jsonl"
        ds.write_text('{"seq":1,"content":"hi"}\n', encoding="utf-8")
        cfg = tmp_path / "agent-eval.yaml"
        cfg.write_text(
            yaml.safe_dump(
                {
                    "version": 1,
                    "target": {
                        "adapter": "openai_api",
                        "base_url": f"http://127.0.0.1:{srv.server_address[1]}/v1",
                        "model": "${UNSET_V122_MODEL}",
                    },
                    "dataset": str(ds),
                    "judge": {"mode": "rule"},
                }
            ),
            encoding="utf-8",
        )
        proc = subprocess.run(
            [sys.executable, "-m", "agent_eval.cli", "eval", "-c", str(cfg), "--no-fail"],
            capture_output=True,
            text=True,
            encoding="utf-8",
        )
        assert proc.returncode == 2
        assert "UNSET_V122_MODEL" in proc.stderr
        assert hits["count"] == 0
    finally:
        srv.shutdown()


def test_doctor_placeholder_url_fails_by_default_and_allows_override(tmp_path: Path) -> None:
    ds = tmp_path / "c.jsonl"
    ds.write_text('{"seq":1,"content":"hi"}\n', encoding="utf-8")
    cfg = tmp_path / "agent-eval.yaml"
    cfg.write_text(
        yaml.safe_dump(
            {
                "version": 1,
                "target": {"adapter": "mock", "base_url": "https://your-agent.example.com"},
                "dataset": str(ds),
                "judge": {"mode": "rule"},
            }
        ),
        encoding="utf-8",
    )
    p_fail = subprocess.run(
        [sys.executable, "-m", "agent_eval.cli", "doctor", "-c", str(cfg), "--json"],
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert p_fail.returncode == 2
    assert json.loads(p_fail.stdout)["ok"] is False

    p_ok = subprocess.run(
        [sys.executable, "-m", "agent_eval.cli", "doctor", "-c", str(cfg), "--allow-placeholders", "--json"],
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert p_ok.returncode == 0
    assert json.loads(p_ok.stdout)["ok"] is True


def test_cli_rerun_failed_merges_by_default_and_marks_subset_when_disabled(tmp_path: Path) -> None:
    ds = tmp_path / "cases.jsonl"
    ds.write_text(
        "\n".join(
            json.dumps(
                {
                    "seq": i,
                    "content": f"hello {i}",
                    "assertions": [{"type": "regex", "pattern": ".+"}],
                }
            )
            for i in (1, 2, 3)
        )
        + "\n",
        encoding="utf-8",
    )
    prev = tmp_path / "prev.json"
    prev.write_text(
        json.dumps(
            {
                "title": "Prev Run",
                "results": [
                    {"seq": 1, "question": "hello 1", "verdict": "pass", "latencySec": 0.2},
                    {"seq": 2, "question": "hello 2", "verdict": "fail", "latencySec": 0.5, "reason": "transient"},
                    {"seq": 3, "question": "hello 3", "verdict": "pass", "latencySec": 0.3},
                ],
            }
        ),
        encoding="utf-8",
    )
    merged_json = tmp_path / "merged.json"
    merged_html = tmp_path / "merged.html"
    p_merge = subprocess.run(
        [
            sys.executable,
            "-m",
            "agent_eval.cli",
            "eval",
            "--dataset",
            str(ds),
            "--adapter",
            "mock",
            "--rerun-failed",
            str(prev),
            "--out-json",
            str(merged_json),
            "--out-html",
            str(merged_html),
            "--no-fail",
            "--json",
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert p_merge.returncode == 0, p_merge.stderr
    m_data = json.loads(merged_json.read_text(encoding="utf-8"))
    assert m_data["total"] == 3
    assert m_data["passed"] == 3
    assert m_data["failed"] == 0
    assert m_data["rerunInfo"]["merged"] is True
    assert m_data["rerunInfo"]["rerunSubset"] is False
    assert m_data["rerunInfo"]["recoveredSeqs"] == [2]
    merged_html_txt = merged_html.read_text(encoding="utf-8")
    assert '"seq": 1' in merged_html_txt and '"seq": 3' in merged_html_txt
    assert "hello 1" in merged_html_txt and "hello 3" in merged_html_txt

    p_sub = subprocess.run(
        [
            sys.executable,
            "-m",
            "agent_eval.cli",
            "eval",
            "--dataset",
            str(ds),
            "--adapter",
            "mock",
            "--rerun-failed",
            str(prev),
            "--no-merge-rerun",
            "--no-fail",
            "--json",
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert p_sub.returncode == 0, p_sub.stderr
    s_data = json.loads(p_sub.stdout)
    assert s_data["total"] == 1
    assert s_data["rerunInfo"]["merged"] is False
    assert s_data["rerunInfo"]["rerunSubset"] is True
    assert s_data["rerunInfo"]["originalTotal"] == 3


# ---------------------------------------------------------------------------
# Module 5: No-op fake-green restore metric, http_agent JSON protocol, HTML i18n/legend, sandbox names, non-TTY progress
# ---------------------------------------------------------------------------


def test_noop_fake_green_does_not_increment_restore_confirmed() -> None:
    class _Hook:
        source_name = "mem"
        watch_fields = ["status"]

        def __init__(self) -> None:
            self.restore_calls = 0

        def read(self, _tid: str) -> dict[str, Any]:
            return {"ok": True, "status": "paid"}

        def read_with_poll(self, _tid: str, **_kw: Any) -> dict[str, Any]:
            return {"ok": True, "status": "paid"}

        def restore(self, _tid: str, _snap: dict[str, Any]) -> dict[str, Any]:
            self.restore_calls += 1
            return {"ok": True}

    hook = _Hook()
    _payload, gres = execute_with_write_guard(
        case={"seq": 1, "write_spec": {"target_id": "ORD-1", "expected": {"status": "refunded"}}},
        hook=hook,
        run_fn=lambda: {
            "answer": "Refunded!",
            "trace": {"evidence": "trace", "toolCalls": [{"name": "issue_refund", "status": "ok"}]},
        },
        enable_lock=False,
    )
    assert gres.fact_check["status"] == "mismatch"
    assert gres.restore_info["restoreStatus"] == "skipped"
    assert gres.restore_info["restoreReason"] == "no_write_observed"
    assert gres.restore_info.get("defensiveRestoreVerified") is True

    summary = quick_eval.summarize_eval_results(
        [
            {
                "seq": 1,
                "verdict": "fail",
                "trace": {"evidence": "trace", "toolCalls": []},
                "restore": gres.restore_info,
            }
        ]
    )
    assert summary["restoreConfirmedCount"] == 0
    assert summary["traceCount"] == 1


def test_http_agent_json_sets_protocol_json() -> None:
    class _H(BaseHTTPRequestHandler):
        def log_message(self, _fmt: str, *_args: Any) -> None:
            return

        def do_POST(self) -> None:  # noqa: N802
            self.rfile.read(int(self.headers.get("Content-Length") or 0))
            body = json.dumps({"reply": "ok", "tool_calls": []}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    srv = ThreadingHTTPServer(("127.0.0.1", 0), _H)
    th = threading.Thread(target=srv.serve_forever, daemon=True)
    th.start()
    try:
        adapter = HttpAgentAdapter(
            AdapterConfig(
                site_key="http_agent",
                base_url=f"http://127.0.0.1:{srv.server_address[1]}/chat",
                extra={"http": {"allowed_hosts": ["127.0.0.1"], "answer_path": "reply"}},
            )
        )
        res = adapter.invoke_turn("ping")
        assert res["trace"]["protocol"] == "json"
    finally:
        srv.shutdown()


def test_html_report_full_bilingual_banners_rule_legend_and_trace_count() -> None:
    pytest.importorskip("playwright.sync_api")
    from playwright.sync_api import sync_playwright

    summary = quick_eval.summarize_eval_results(
        [
            {
                "seq": 1,
                "question": "q1",
                "answer": "a1",
                "verdict": "unverified",
                "rule": "R03",
                "layer": "readback",
                "unverifiedReason": "readback_unavailable",
                "latencySec": 0.4,
                "reason": "readback failed",
                "trace": {"evidence": "trace", "toolCalls": []},
            }
        ],
        judge_mode="rule",
    )
    summary["rerunInfo"] = {
        "merged": False,
        "rerunSubset": True,
        "rerunFrom": "prev.json",
        "rerunSeqs": [1],
        "originalTotal": 3,
    }
    assert summary["traceCount"] == 1
    assert summary["toolCallCaseCount"] == 0

    html_text = report_html.render_html_report(summary)
    assert "R03" in html_text and "R05" in html_text and "R10" in html_text and "WG" in html_text

    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        page = browser.new_page()
        page.set_content(html_text)
        page.click("#langBtn")
        body_zh = page.inner_text("body")
        assert "纯规则模式" in body_zh
        assert "样本量偏低" in body_zh
        assert "未验证" in body_zh
        assert "子集" in body_zh
        assert "规则编号速查" in body_zh
        browser.close()


def test_sandbox_default_output_names_do_not_collide() -> None:
    from agent_eval.cli import _resolve_sandbox_outputs

    assert _resolve_sandbox_outputs("", "", inject_fake_green=False, inject_restore_fail=False) == (
        "./sandbox-report.html",
        "./sandbox-summary.json",
    )
    assert _resolve_sandbox_outputs("", "", inject_fake_green=True, inject_restore_fail=False) == (
        "./sandbox-fake-green-report.html",
        "./sandbox-fake-green-summary.json",
    )
    assert _resolve_sandbox_outputs("", "", inject_fake_green=False, inject_restore_fail=True) == (
        "./sandbox-restore-fail-report.html",
        "./sandbox-restore-fail-summary.json",
    )


def test_quick_eval_progress_silent_when_stderr_not_tty(tmp_path: Path, monkeypatch: Any, capsys: Any) -> None:
    ds = tmp_path / "d.jsonl"
    ds.write_text(
        json.dumps({"seq": 1, "content": "hello", "assertions": [{"type": "regex", "pattern": ".+"}]}) + "\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(sys.stderr, "isatty", lambda: False)

    quick_eval.run_quick_eval(dataset_path=ds, adapter_key="mock", judge_mode="rule")
    assert capsys.readouterr().err == ""

    quick_eval.run_quick_eval(dataset_path=ds, adapter_key="mock", judge_mode="rule", verbose=True)
    assert "Q1 pass" in capsys.readouterr().err
