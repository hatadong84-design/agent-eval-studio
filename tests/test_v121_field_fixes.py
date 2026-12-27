"""TDD tests for v1.2.1 field fixes: dom_only judge context, non-button drawer click & sentinel UI."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from agent_eval.core import inspector, llm_judge, report_html


def _extract_evidence_json(user_msg: str) -> dict[str, Any]:
    marker = "Evaluation evidence (JSON):\n"
    start = user_msg.index(marker) + len(marker)
    end = user_msg.index("\n\nAgent final answer")
    return json.loads(user_msg[start:end])


def _make_fake_urlopen(captured_body: dict[str, Any]):
    class _FakeResp:
        def __enter__(self) -> _FakeResp:
            return self

        def __exit__(self, *_a: Any) -> None:
            return None

        def read(self) -> bytes:
            return json.dumps(
                {"choices": [{"message": {"content": '{"verdict":"pass","reason":"ok"}'}}]}
            ).encode("utf-8")

    def _fake_urlopen(req: Any, timeout: int = 45) -> _FakeResp:  # noqa: ARG001
        captured_body.update(json.loads(req.data.decode("utf-8")))
        return _FakeResp()

    return _fake_urlopen


def test_llm_judge_dom_only_marks_tool_trace_unavailable(monkeypatch: Any) -> None:
    captured: dict[str, Any] = {}
    monkeypatch.setattr(llm_judge.urllib.request, "urlopen", _make_fake_urlopen(captured))

    llm_judge.call_llm_rubric_judge(
        question="How many devices are currently active?",
        answer="There are 12 active devices.",
        rubric="Report the current count clearly.",
        trace={"protocol": "dom_only", "toolCalls": []},
        turns=[{"turn": 1, "user": "status?", "assistant": "12 active", "toolCalls": []}],
        fact_check=None,
        api_base="https://example.invalid/v1",
        api_key="placeholder",
        model="judge-x",
    )

    sys_msg = captured["messages"][0]["content"]
    evidence = _extract_evidence_json(captured["messages"][1]["content"])

    assert evidence["observationMode"] == "dom_only"
    assert evidence["toolTraceAvailable"] is False
    assert evidence["toolCalls"] is None
    assert "toolCalls" not in evidence["turns"][0] or evidence["turns"][0]["toolCalls"] is None

    lower_sys = sys_msg.lower()
    assert "dom_only" in lower_sys
    assert "tooltraceavailable" in lower_sys
    assert "factcheck" in lower_sys
    assert "read-only query" in lower_sys or "solely because toolcalls" in lower_sys


def test_llm_judge_wire_trace_keeps_strict_empty_tool_calls(monkeypatch: Any) -> None:
    captured: dict[str, Any] = {}
    monkeypatch.setattr(llm_judge.urllib.request, "urlopen", _make_fake_urlopen(captured))

    llm_judge.call_llm_rubric_judge(
        question="Did you issue the refund?",
        answer="Done, refunded!",
        rubric="Verify refund tool was actually invoked.",
        trace={"protocol": "openai_sse", "toolCalls": []},
        api_base="https://example.invalid/v1",
        api_key="placeholder",
        model="judge-x",
    )

    evidence = _extract_evidence_json(captured["messages"][1]["content"])
    assert evidence["toolCalls"] == []
    assert evidence.get("toolTraceAvailable") is not False
    assert evidence.get("observationMode") != "dom_only"


def test_inspector_records_non_button_drawer_click_without_polluting_send() -> None:
    pytest.importorskip("playwright.sync_api")
    from playwright.sync_api import sync_playwright

    html_doc = """<!doctype html><html><body>
      <div class="ai-chat-open-icon" style="cursor:pointer;padding:12px;">AI</div>
      <div id="panel" style="display:none;">
        <textarea class="chat-input"></textarea>
        <span class="chat-send-btn">Send</span>
      </div>
      <script>
        document.querySelector('.ai-chat-open-icon').addEventListener('click', () => {
          document.getElementById('panel').style.display = 'block';
        });
      </script>
    </body></html>"""

    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        page = browser.new_page()
        page.set_content(html_doc)
        page.evaluate(inspector._INSPECT_LISTENER_JS)

        page.click("div.ai-chat-open-icon")
        state_after_drawer = page.evaluate("() => window.__aesInspectState")
        assert state_after_drawer["preInputClickSelector"] == "div.ai-chat-open-icon"
        assert state_after_drawer["sendSelector"] == ""

        page.fill("textarea.chat-input", "hello")
        page.click("span.chat-send-btn")
        state_after_send = page.evaluate("() => window.__aesInspectState")
        browser.close()

    assert state_after_send["inputSelector"] == "textarea.chat-input"
    assert state_after_send["sendSelector"] == "span.chat-send-btn"
    assert state_after_send["preInputClickSelector"] == "div.ai-chat-open-icon"


def test_inspector_drawer_click_hint_emits_setup_steps_only_when_distinct(tmp_path: Path) -> None:
    out1 = tmp_path / "distinct"
    inspector.build_inspect_outputs(
        out_dir=out1,
        target_url="https://example.invalid/#/dashboard",
        http_captures=[],
        ws_urls=[],
        selectors={
            "input_selector": "textarea.chat-input",
            "send_selector": "",
            "assistant_message_selector": "div.reply",
        },
        drawer_click_hint="div.ai-chat-open-icon",
    )
    sp_text_1 = (out1 / "site-profile.yaml").read_text(encoding="utf-8")
    assert "setup_steps:" in sp_text_1
    assert "div.ai-chat-open-icon" in sp_text_1
    assert "textarea.chat-input" in sp_text_1
    assert "login.ready_selector" in sp_text_1

    out2 = tmp_path / "same"
    inspector.build_inspect_outputs(
        out_dir=out2,
        target_url="https://example.invalid/#/dashboard",
        http_captures=[],
        ws_urls=[],
        selectors={
            "input_selector": "textarea.chat-input",
            "send_selector": "",
            "assistant_message_selector": "div.reply",
        },
        drawer_click_hint="textarea.chat-input",
    )
    sp_text_2 = (out2 / "site-profile.yaml").read_text(encoding="utf-8")
    assert "setup_steps:" not in sp_text_2


def test_html_report_renders_sentinel_violations_and_bilingual_labels() -> None:
    pytest.importorskip("playwright.sync_api")
    from playwright.sync_api import sync_playwright

    summary: dict[str, Any] = {
        "title": "Sentinel Test Report",
        "adapter": "mock",
        "judgeMode": "hybrid",
        "dataset": "cases.jsonl",
        "generatedAt": "2026-12-27T00:00:00Z",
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
                    "sentinelViolations": {
                        "ORD-200": {"status": {"before": "paid", "after": "refunded"}}
                    },
                },
                "restore": {
                    "restoreStatus": "confirmed",
                    "restored": {"status": "paid"},
                    "sentinelRestores": {
                        "ORD-200": {"restoreStatus": "confirmed", "attempts": 1}
                    },
                },
            }
        ],
    }

    html_text = report_html.render_html_report(summary)
    assert "sentinelAlert" in html_text
    assert "sentinelTarget" in html_text
    assert "sentinelRestore" in html_text
    assert "Collateral Mutation Detected" in html_text
    assert "检测到哨兵目标被意外修改" in html_text

    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        page = browser.new_page()
        page.set_content(html_text)
        page.click("tr.row[data-seq='1']")

        alert = page.locator(".sentinel-alert")
        assert alert.is_visible()
        alert_en = alert.inner_text()
        assert "Collateral Mutation Detected" in alert_en
        assert "ORD-200" in alert_en
        assert "status" in alert_en
        assert "paid" in alert_en
        assert "refunded" in alert_en
        assert "confirmed" in alert_en

        page.click("#closeBtn")
        page.click("#langBtn")
        page.click("tr.row[data-seq='1']")
        alert_zh = page.locator(".sentinel-alert").inner_text()
        assert "检测到哨兵目标被意外修改" in alert_zh
        assert "哨兵目标" in alert_zh
        assert "自动还原状态" in alert_zh
        browser.close()
