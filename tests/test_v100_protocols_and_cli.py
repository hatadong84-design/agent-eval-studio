"""TDD tests for v1.0 Phase 2: 4+ stream protocols, inspect consistency & doctor."""

from __future__ import annotations

import json
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
PKG_DIR = REPO_ROOT / "agent_eval"

from agent_eval.core.doctor import run_doctor  # noqa: E402
from agent_eval.core.inspector import build_inspect_outputs, redact_captured_body  # noqa: E402
from agent_eval.core.stream_parsers import detect_protocol, parse_response_stream  # noqa: E402


def test_openai_sse_accumulates_fragmented_tool_calls() -> None:
    body = (
        'data: {"model":"gpt-4o-mini","choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"issue_refund","arguments":"{\\"order_id\\":"}}]}}]}\n\n'
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"ORD-1\\",\\"cents\\":500}"}}]}}]}\n\n'
        'data: {"choices":[{"delta":{"content":"Refund "}}]}\n\n'
        'data: {"choices":[{"delta":{"content":"done."}}]}\n\n'
        "data: [DONE]\n\n"
    )
    assert detect_protocol("text/event-stream", body) == "openai_sse"
    parsed = parse_response_stream(body, content_type="text/event-stream")
    assert parsed.protocol == "openai_sse"
    assert parsed.answer_text() == "Refund done."
    assert len(parsed.tool_calls) == 1
    assert parsed.tool_calls[0]["name"] == "issue_refund"
    assert parsed.tool_calls[0]["arguments"] == {"order_id": "ORD-1", "cents": 500}
    assert parsed.trace_parse_error == ""


def test_anthropic_sse_tool_use_and_text_delta() -> None:
    body = (
        "event: message_start\n"
        'data: {"type":"message_start","message":{"model":"claude-3-5-sonnet"}}\n\n'
        "event: content_block_start\n"
        'data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_1","name":"issue_refund","input":{}}}\n\n'
        "event: content_block_delta\n"
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"order_id\\":\\"ORD-2\\"}"}}\n\n'
        "event: content_block_stop\n"
        'data: {"type":"content_block_stop","index":0}\n\n'
        "event: content_block_delta\n"
        'data: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Issued."}}\n\n'
    )
    assert detect_protocol("text/event-stream", body) == "named_sse"
    parsed = parse_response_stream(body, content_type="text/event-stream")
    assert parsed.model_id == "claude-3-5-sonnet"
    assert parsed.answer_text() == "Issued."
    assert parsed.tool_calls[0]["name"] == "issue_refund"
    assert parsed.tool_calls[0]["arguments"] == {"order_id": "ORD-2"}


def test_vercel_v5_ui_message_stream() -> None:
    body = (
        'data: {"type":"tool-input-start","toolCallId":"tc1","toolName":"issue_refund"}\n\n'
        'data: {"type":"tool-input-available","toolCallId":"tc1","toolName":"issue_refund","input":{"order_id":"ORD-5"}}\n\n'
        'data: {"type":"tool-output-available","toolCallId":"tc1","output":{"status":"refunded"}}\n\n'
        'data: {"type":"text-delta","delta":"Order ORD-5 refunded."}\n\n'
    )
    assert detect_protocol("text/event-stream", body) == "named_sse"
    parsed = parse_response_stream(body, content_type="text/event-stream")
    assert parsed.answer_text() == "Order ORD-5 refunded."
    assert parsed.tool_calls[0]["arguments"] == {"order_id": "ORD-5"}
    assert "refunded" in parsed.tool_calls[0]["resultSummary"]


def test_openai_responses_api_sse() -> None:
    body = (
        'data: {"type":"response.output_item.added","item":{"type":"function_call","id":"fc_1","call_id":"call_r1","name":"issue_refund","arguments":""}}\n\n'
        'data: {"type":"response.function_call_arguments.delta","item_id":"fc_1","delta":"{\\"order_id\\":\\"ORD-9\\"}"}\n\n'
        'data: {"type":"response.function_call_arguments.done","item_id":"fc_1","arguments":"{\\"order_id\\":\\"ORD-9\\"}"}\n\n'
        'data: {"type":"response.output_text.delta","delta":"Completed ORD-9."}\n\n'
    )
    assert detect_protocol("text/event-stream", body) == "named_sse"
    parsed = parse_response_stream(body, content_type="text/event-stream")
    assert parsed.answer_text() == "Completed ORD-9."
    assert parsed.tool_calls[0]["name"] == "issue_refund"
    assert parsed.tool_calls[0]["arguments"] == {"order_id": "ORD-9"}


def test_vercel_v4_data_stream() -> None:
    body = (
        '9:{"toolCallId":"c4","toolName":"issue_refund","args":{"order_id":"ORD-4"}}\n'
        'a:{"toolCallId":"c4","result":{"ok":true}}\n'
        '0:"All "\n'
        '0:"done."\n'
    )
    assert detect_protocol("text/plain", body) == "vercel_v4"
    parsed = parse_response_stream(body, content_type="text/plain")
    assert parsed.answer_text() == "All done."
    assert parsed.tool_calls[0]["name"] == "issue_refund"
    assert parsed.tool_calls[0]["arguments"] == {"order_id": "ORD-4"}


def test_json_ndjson_and_zero_event_parse_error() -> None:
    body = json.dumps({"data": {"reply": "OK"}, "actions": [{"name": "issue_refund", "arguments": {"id": "1"}}]})
    assert detect_protocol("application/json", body) == "json_ndjson"
    parsed = parse_response_stream(
        body,
        content_type="application/json",
        response_mapping={"answer_path": "data.reply", "tool_calls_path": "actions"},
    )
    assert parsed.answer_text() == "OK"
    assert parsed.tool_calls[0]["name"] == "issue_refund"

    # Non-empty garbage body MUST yield trace_parse_error
    bad = parse_response_stream("<<<corrupted html error page>>>", content_type="text/html")
    assert bad.trace_parse_error == "non_empty_body_zero_events"
    assert bad.to_trace_dict()["evidence"] == "blackbox"


def test_inspect_outputs_ws_only_no_yaml_and_redaction(tmp_path: Path) -> None:
    fake_tok = "tok_" + "x" * 28
    raw = f"Authorization: Bearer {fake_tok}\nhello"
    redacted = redact_captured_body(raw)
    assert fake_tok not in redacted
    assert "[REDACTED]" in redacted

    # WS-only MUST emit dom_only config drafts with readback_match example (preserving audit captureUnsupported)
    ws_dir = tmp_path / "ws_case"
    report = build_inspect_outputs(
        out_dir=ws_dir,
        target_url="http://127.0.0.1:9000",
        http_captures=[],
        ws_urls=["ws://127.0.0.1:9000/socket"],
        selectors={"input_selector": "#chat"},
    )
    assert report["status"] == "partial"
    assert report["detectedProtocol"] == "dom_only"
    assert report["captureUnsupported"] == "websocket_not_supported"
    assert (ws_dir / "inspect-report.json").is_file()
    assert (ws_dir / "agent-eval.yaml").is_file()
    assert (ws_dir / "site-profile.yaml").is_file()
    assert "dom_only" in (ws_dir / "site-profile.yaml").read_text(encoding="utf-8")

    # HTTP capture MUST emit report + raw fixture + YAML drafts with matching protocol
    http_dir = tmp_path / "http_case"
    sample_sse = 'data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n'
    rep2 = build_inspect_outputs(
        out_dir=http_dir,
        target_url="http://127.0.0.1:8765",
        http_captures=[{"url": "http://127.0.0.1:8765/api/chat", "status": 200, "content_type": "text/event-stream", "body": sample_sse}],
        ws_urls=[],
        selectors={"input_selector": "#input", "assistant_message_selector": ".msg"},
    )
    assert rep2["status"] == "ok"
    assert rep2["detectedProtocol"] == detect_protocol("text/event-stream", sample_sse)
    assert (http_dir / "inspect-report.json").is_file()
    assert (http_dir / ".agent-eval" / "captured-response.raw").is_file()
    assert (http_dir / "agent-eval.yaml").is_file()
    assert (http_dir / "site-profile.yaml").is_file()


def test_doctor_offline_checks(tmp_path: Path) -> None:
    ds = tmp_path / "cases.jsonl"
    ds.write_text('{"seq":1,"content":"hi"}\n', encoding="utf-8")
    cfg = tmp_path / "agent-eval.yaml"
    cfg.write_text(
        "version: 1\n"
        "target:\n"
        "  adapter: mock\n"
        f"dataset: {ds.as_posix()}\n",
        encoding="utf-8",
    )
    res = run_doctor(config_path=cfg)
    assert res["ok"] is True
    assert any(c["status"] == "PASS" for c in res["checks"])
