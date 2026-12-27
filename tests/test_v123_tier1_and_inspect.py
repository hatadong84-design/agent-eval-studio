"""TDD tests for v1.2.3: Tier 1 tool trace integrity & headless inspect draft fixes."""

from __future__ import annotations

import builtins
import sys
from pathlib import Path
from typing import Any

import pytest
import yaml

from agent_eval.adapters.base import AdapterConfig
from agent_eval.adapters.generic_web import GenericWebAdapter
from agent_eval.core import config, doctor, inspector, judge, stream_parsers


class _FakeResponse:
    def __init__(self, body: str, content_type: str = "text/event-stream", url: str = "https://example.invalid/api/chat") -> None:
        self._body = body
        self.headers = {"content-type": content_type}
        self.url = url
        self.status = 200
        self.request = type("Req", (), {"post_data": ""})()

    def text(self) -> str:
        return self._body


# ---------------------------------------------------------------------------
# Module 1: generic_web forwards capture_unsupported & actionable doctor hints
# ---------------------------------------------------------------------------


def test_generic_web_forwards_capture_unsupported_from_custom_sse() -> None:
    sse_body = (
        "event: tool_event\n"
        'data: {"event":{"type":"tool_call","item":{"id":"c1","name":"project_inspect"}}}\n\n'
        "event: msg_delta\n"
        'data: {"delta":"Done."}\n\n'
    )
    adapter = GenericWebAdapter(
        AdapterConfig(
            site_key="generic_web",
            base_url="https://example.invalid",
            extra={
                "profile": {
                    "sse": {
                        "url_pattern": "/api/chat",
                        "protocol": "custom_sse",
                        "event_mapping": {
                            "answer_events": ["msg_delta"],
                            "tool_call_events": ["tool_event"],
                            "delta_field": "delta",
                        },
                    }
                }
            },
        )
    )
    adapter._captured_responses = [_FakeResponse(sse_body)]
    trace = adapter._finalize_captured_trace()

    assert trace["captureUnsupported"] == "custom_sse_unmapped_tool_payload"
    assert trace["evidence"] == "blackbox"
    assert trace["toolCalls"] == []

    verdict = judge.evaluate_run_rule(
        "inspect projects",
        "Done.",
        "completed",
        "",
        trace,
        assertions=[{"type": "tool_called", "name": "project_inspect"}],
    )
    assert verdict["auto_verdict"] == "unverified"
    assert verdict["auto_rule"] == "R03"
    assert verdict["unverified_reason"] == "capture_unsupported"


def test_doctor_live_smoke_gives_actionable_hints_for_custom_and_named_sse(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ds = tmp_path / "cases.jsonl"
    ds.write_text('{"seq":1,"content":"hi"}\n', encoding="utf-8")
    cfg = tmp_path / "agent-eval.yaml"
    cfg.write_text(
        yaml.safe_dump(
            {
                "version": 1,
                "target": {"adapter": "mock", "base_url": "http://127.0.0.1:8000"},
                "dataset": str(ds),
                "judge": {"mode": "rule"},
            }
        ),
        encoding="utf-8",
    )
    # Switch adapter key to python_callable so doctor enters live branch
    cfg_live = tmp_path / "agent-eval-live.yaml"
    cfg_live.write_text(
        yaml.safe_dump(
            {
                "version": 1,
                "target": {"adapter": "http_agent", "base_url": "http://127.0.0.1:8000"},
                "dataset": str(ds),
                "judge": {"mode": "rule"},
            }
        ),
        encoding="utf-8",
    )

    class _StubAdapter:
        requires_browser = False

        def __init__(self, trace: dict[str, Any]) -> None:
            self._trace = trace

        def send_prompt(self, _page: Any, _prompt: str) -> None:
            return None

        def wait_for_response(self, _page: Any, _timeout_ms: int) -> None:
            return None

        def extract_answer(self, _page: Any) -> str:
            return "hello"

        def get_last_trace(self) -> dict[str, Any]:
            return dict(self._trace)

    # Case A: unmapped custom_sse tool payload
    monkeypatch.setattr(
        doctor,
        "create_adapter",
        lambda _cfg: _StubAdapter(
            {
                "protocol": "custom_sse",
                "captureUnsupported": "custom_sse_unmapped_tool_payload",
                "toolCalls": [],
            }
        ),
    )
    res_a = doctor.run_doctor(config_path=cfg_live, live=True)
    smoke_a = next(c for c in res_a["checks"] if c["name"] == "live_smoke")
    assert smoke_a["status"] == "FAIL"
    assert "tool_name_field" in smoke_a["detail"]
    assert "site-profile.yaml" in smoke_a["detail"]

    # Case B: named_sse non_empty_body_zero_events
    monkeypatch.setattr(
        doctor,
        "create_adapter",
        lambda _cfg: _StubAdapter(
            {
                "protocol": "named_sse",
                "traceParseError": "non_empty_body_zero_events",
                "toolCalls": [],
            }
        ),
    )
    res_b = doctor.run_doctor(config_path=cfg_live, live=True)
    smoke_b = next(c for c in res_b["checks"] if c["name"] == "live_smoke")
    assert smoke_b["status"] == "FAIL"
    assert "custom_sse" in smoke_b["detail"]
    assert "dom_only" in smoke_b["detail"]


# ---------------------------------------------------------------------------
# Module 2: callId upsert/dedupe, status normalization & observed tool hints
# ---------------------------------------------------------------------------


def test_custom_sse_upserts_same_call_id_and_judge_normalizes_status() -> None:
    sse_body = (
        "event: tool_event\n"
        'data: {"event":{"type":"tool_call","item":{"id":"call_01","name":"mcp__srv__project_inspect","arguments":"{\\"scope\\":\\"all\\"}","status":"in_progress"}}}\n\n'
        "event: tool_event\n"
        'data: {"event":{"type":"tool_call","item":{"id":"call_01","name":"mcp__srv__project_inspect","arguments":"","status":"completed"}}}\n\n'
        "event: msg_delta\n"
        'data: {"delta":"All checked."}\n\n'
    )
    parsed = stream_parsers.parse_response_stream(
        sse_body,
        content_type="text/event-stream",
        protocol="custom_sse",
        event_mapping={
            "answer_events": ["msg_delta"],
            "tool_call_events": ["tool_event"],
            "delta_field": "delta",
            "tool_name_field": "event.item.name",
            "tool_args_field": "event.item.arguments",
            "tool_id_field": "event.item.id",
            "tool_status_field": "event.item.status",
            "tool_subtype_field": "event.type",
        },
    )
    assert len(parsed.tool_calls) == 1
    assert parsed.tool_calls[0]["status"] == "completed"
    assert parsed.tool_calls[0]["arguments"] == {"scope": "all"}

    trace = parsed.to_trace_dict()
    v_pass = judge.evaluate_run_rule(
        "inspect",
        "All checked.",
        "completed",
        "",
        trace,
        assertions=[{"type": "tool_called", "name": "mcp__srv__project_inspect"}],
    )
    assert v_pass["auto_verdict"] == "pass"
    assert "(1x)" in v_pass["auto_reason"]

    v_min2 = judge.evaluate_run_rule(
        "inspect",
        "All checked.",
        "completed",
        "",
        trace,
        assertions=[{"type": "min_tool_calls", "value": 2}],
    )
    assert v_min2["auto_verdict"] == "fail"
    assert v_min2["auto_rule"] == "R10"

    v_short = judge.evaluate_run_rule(
        "inspect",
        "All checked.",
        "completed",
        "",
        trace,
        assertions=[{"type": "tool_called", "name": "project_inspect"}],
    )
    assert v_short["auto_verdict"] == "fail"
    assert "observed tool calls" in v_short["auto_reason"]
    assert "mcp__srv__project_inspect" in v_short["auto_reason"]


def test_judge_status_normalization_and_raw_duplicate_call_id_defense() -> None:
    for bad_status in ("in_progress", "pending", "running", "failed", "error"):
        v = judge.evaluate_run_rule(
            "q",
            "Checked successfully.",
            "completed",
            "",
            {"evidence": "trace", "toolCalls": [{"turn": 1, "callId": "x", "name": "lookup", "status": bad_status}]},
            assertions=[{"type": "tool_called", "name": "lookup"}],
        )
        assert v["auto_verdict"] == "fail", f"expected fail for status={bad_status}"
        assert v["auto_rule"] == "R10"

    for ok_status in ("ok", "success", "succeeded", "completed", "done"):
        v = judge.evaluate_run_rule(
            "q",
            "Checked successfully.",
            "completed",
            "",
            {"evidence": "trace", "toolCalls": [{"turn": 1, "callId": "x", "name": "lookup", "status": ok_status}]},
            assertions=[{"type": "tool_called", "name": "lookup"}],
        )
        assert v["auto_verdict"] == "pass", f"expected pass for status={ok_status}"

    # Defense in depth: raw duplicate callId frames passed directly to judge must not fool min_tool_calls
    dup_trace = {
        "evidence": "trace",
        "toolCalls": [
            {"turn": 1, "callId": "c9", "name": "mcp__srv__lookup", "status": "in_progress", "arguments": {"id": "1"}},
            {"turn": 1, "callId": "c9", "name": "mcp__srv__lookup", "status": "completed", "arguments": {"id": "1"}},
        ],
    }
    v_dup = judge.evaluate_run_rule(
        "q",
        "Checked successfully.",
        "completed",
        "",
        dup_trace,
        assertions=[{"type": "min_tool_calls", "value": 2}],
    )
    assert v_dup["auto_verdict"] == "fail"
    assert v_dup["auto_rule"] == "R10"

    v_args = judge.evaluate_run_rule(
        "q",
        "Checked successfully.",
        "completed",
        "",
        dup_trace,
        assertions=[{"type": "tool_args_match", "name": "lookup", "expected": {"id": "1"}}],
    )
    assert v_args["auto_verdict"] == "fail"
    assert "observed tool calls" in v_args["auto_reason"]
    assert "mcp__srv__lookup" in v_args["auto_reason"]


# ---------------------------------------------------------------------------
# Module 3: unknown SSE detection, observedSseEvents, storage_state relpath & EOFError
# ---------------------------------------------------------------------------


def test_unknown_sse_degrades_to_dom_only_with_observed_events_and_enter_comment(tmp_path: Path) -> None:
    raw_sse = (
        "event: text_chunk\n"
        'data: {"delta":"hi"}\n\n'
        "event: tool_event\n"
        'data: {"event":{"type":"tool_call"}}\n\n'
    )
    assert stream_parsers.detect_protocol("text/event-stream", raw_sse) == "unknown"

    out_dir = tmp_path / "insp_unknown"
    rep = inspector.build_inspect_outputs(
        out_dir=out_dir,
        target_url="https://example.invalid/#/chat",
        http_captures=[
            {
                "url": "https://example.invalid/api/stream",
                "status": 200,
                "content_type": "text/event-stream",
                "body": raw_sse,
            }
        ],
        ws_urls=[],
        selectors={
            "input_selector": "textarea",
            "send_selector": "",
            "assistant_message_selector": "div.reply",
        },
    )
    assert rep["detectedProtocol"] == "unknown"
    assert rep["recommendedProtocol"] == "dom_only"
    assert rep["observedSseEvents"] == ["text_chunk", "tool_event"]

    sp_text = (out_dir / "site-profile.yaml").read_text(encoding="utf-8")
    sp = yaml.safe_load(sp_text)
    assert sp["sse"]["protocol"] == "dom_only"
    assert "text_chunk" in sp_text
    assert "tool_event" in sp_text
    assert "Enter" in sp_text


def test_storage_state_relpath_and_pre_clicks_suppress_drawer_hint(tmp_path: Path) -> None:
    state_file = tmp_path / "work" / "real" / ".agent-eval" / "storage_state.json"
    state_file.parent.mkdir(parents=True, exist_ok=True)
    state_file.write_text('{"cookies": [], "origins": []}', encoding="utf-8")

    out_dir = tmp_path / "work" / "inspect-out"
    rel = inspector.resolve_storage_state_relpath(str(state_file), out_dir)
    rep = inspector.build_inspect_outputs(
        out_dir=out_dir,
        target_url="https://example.invalid/#/chat",
        http_captures=[],
        ws_urls=[],
        selectors={"input_selector": "textarea", "send_selector": "", "assistant_message_selector": ".reply"},
        storage_state_path=rel,
        drawer_click_hint="",
        pre_clicks=[".fab"],
    )
    assert "drawerClickHint" not in rep
    loaded_cfg, _base_dir = config.load_config(out_dir / "agent-eval.yaml")
    resolved_state = Path(loaded_cfg["target"]["storage_state"])
    assert resolved_state.resolve() == state_file.resolve()
    assert resolved_state.is_file()

    sp = yaml.safe_load((out_dir / "site-profile.yaml").read_text(encoding="utf-8"))
    assert sp["setup_steps"][0] == {"action": "click", "selector": ".fab"}


def test_interactive_inspect_catches_fake_tty_eof_and_closes_browser(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    closed = {"flag": False}

    class _FakePage:
        url = "https://example.invalid"

        def on(self, *_a: Any, **_kw: Any) -> None:
            return None

        def goto(self, *_a: Any, **_kw: Any) -> None:
            return None

        def evaluate(self, *_a: Any, **_kw: Any) -> Any:
            return None

    class _FakeContext:
        def new_page(self) -> _FakePage:
            return _FakePage()

        def storage_state(self, path: str) -> None:  # noqa: ARG002
            return None

    class _FakeBrowser:
        def new_context(self, **_kw: Any) -> _FakeContext:
            return _FakeContext()

        def close(self) -> None:
            closed["flag"] = True

    class _FakePW:
        def __enter__(self) -> _FakePW:
            return self

        def __exit__(self, *_a: Any) -> None:
            return None

        chromium = type("Chr", (), {"launch": lambda self, **_kw: _FakeBrowser()})()

    fake_sync_mod = type("SyncMod", (), {"sync_playwright": staticmethod(lambda: _FakePW())})()
    monkeypatch.setitem(sys.modules, "playwright.sync_api", fake_sync_mod)
    monkeypatch.setattr(sys.stdin, "isatty", lambda: True)
    monkeypatch.setattr(builtins, "input", lambda _prompt="": (_ for _ in ()).throw(EOFError("EOF when reading a line")))

    with pytest.raises(RuntimeError) as exc_info:
        inspector.run_interactive_inspect("https://example.invalid", out_dir=tmp_path)
    assert "--non-interactive --storage-state" in str(exc_info.value)
    assert closed["flag"] is True
