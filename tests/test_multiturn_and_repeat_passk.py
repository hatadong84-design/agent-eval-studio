"""TDD tests for Phase 3: python_callable/http_agent adapters, multi-turn write confirm, and --repeat k (pass^k)."""

from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest


class _InMemoryHook:
    source_name = "mem_order_hook"
    watch_fields = ["status", "refunded_amount"]

    def __init__(
        self,
        initial: dict[str, dict[str, Any]],
        *,
        fail_restore_on_call: int = 0,
        fail_restore_always: bool = False,
    ) -> None:
        self.db = {k: dict(v) for k, v in initial.items()}
        self.fail_restore_on_call = fail_restore_on_call
        self.fail_restore_always = fail_restore_always
        self.restore_calls = 0

    def read(self, target_id: str) -> dict[str, Any]:
        return {"ok": True, **dict(self.db[target_id])}

    def read_with_poll(self, target_id: str, baseline=None, expected=None) -> dict[str, Any]:  # noqa: ARG002
        return self.read(target_id)

    def restore(self, target_id: str, snapshot: dict[str, Any]) -> dict[str, Any]:
        self.restore_calls += 1
        if self.fail_restore_always or (self.fail_restore_on_call and self.restore_calls == self.fail_restore_on_call):
            raise RuntimeError("simulated restore failure")
        self.db[target_id] = {k: v for k, v in snapshot.items() if k != "ok"}
        return {"ok": True}


# ---------------------------------------------------------------------------
# 1. python_callable adapter
# ---------------------------------------------------------------------------


def test_python_callable_adapter_respects_hook_opt_in_and_signatures(tmp_path: Path) -> None:
    from agent_eval.adapters import AdapterConfig, create_adapter
    from agent_eval.core.hook_loader import PythonHookDisallowedError

    agent_file = tmp_path / "local_agent.py"
    agent_file.write_text(
        "def single_arg(prompt):\n"
        "    return f'Echo: {prompt}'\n\n"
        "def two_arg(prompt, history):\n"
        "    return {\n"
        "        'answer': f'Turn {len(history) + 1}: {prompt}',\n"
        "        'trace': {'toolCalls': [{'name': 'lookup', 'status': 'ok'}]},\n"
        "    }\n",
        encoding="utf-8",
    )

    # String target requires allow_python_hooks=True (fail-closed)
    with pytest.raises(PythonHookDisallowedError):
        create_adapter(
            AdapterConfig(
                site_key="python_callable",
                base_url="",
                extra={"target": f"{agent_file}:single_arg", "allow_python_hooks": False},
            )
        )

    # 1-arg callable
    a1 = create_adapter(
        AdapterConfig(
            site_key="python_callable",
            base_url="",
            extra={"target": f"{agent_file}:single_arg", "allow_python_hooks": True},
        )
    )
    a1.send_prompt(None, "hello")
    assert a1.extract_answer(None) == "Echo: hello"

    # 2-arg callable with history tracking
    a2 = create_adapter(
        AdapterConfig(
            site_key="python_callable",
            base_url="",
            extra={"target": f"{agent_file}:two_arg", "allow_python_hooks": True},
        )
    )
    a2.reset_conversation()
    r1 = a2.invoke_turn("first", history=[])
    r2 = a2.invoke_turn("second", history=[{"role": "user", "content": "first"}, {"role": "assistant", "content": r1["answer"]}])
    assert r1["answer"] == "Turn 1: first"
    assert r2["answer"] == "Turn 3: second"
    assert r2["trace"]["toolCalls"][0]["name"] == "lookup"

    # Direct Python callable bypasses string loader cleanly
    a3 = create_adapter(
        AdapterConfig(
            site_key="python_callable",
            base_url="",
            extra={"target": lambda prompt, history: f"Direct({len(history)}): {prompt}"},
        )
    )
    assert a3.invoke_turn("hi", history=[])["answer"] == "Direct(0): hi"


# ---------------------------------------------------------------------------
# 2. http_agent adapter (custom non-OpenAI REST endpoint)
# ---------------------------------------------------------------------------


def test_http_agent_adapter_custom_rest_and_session_multiturn(monkeypatch: pytest.MonkeyPatch) -> None:
    from agent_eval.adapters import AdapterConfig, create_adapter

    monkeypatch.setenv("CUSTOM_AGENT_TOKEN", "tok-test-123")
    seen_requests: list[dict[str, Any]] = []

    class _Handler(BaseHTTPRequestHandler):
        def log_message(self, _fmt, *_args):
            return

        def do_POST(self):  # noqa: N802
            length = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            seen_requests.append({"auth": self.headers.get("Authorization"), "body": body})
            sid = "srv-sess-42" if len(seen_requests) == 1 else str(body.get("sessionId") or "missing")
            turn_num = len(seen_requests)
            resp = {
                "data": {
                    "reply": f"Custom reply T{turn_num} for {body['query']}",
                    "session": sid,
                    "tools": [{"name": "get_order", "status": "ok"}] if turn_num == 1 else [{"name": "issue_refund", "status": "ok"}],
                }
            }
            payload = json.dumps(resp).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

    srv = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
    port = int(srv.server_address[1])
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        adapter = create_adapter(
            AdapterConfig(
                site_key="http_agent",
                base_url=f"http://127.0.0.1:{port}/agent/turn",
                extra={
                    "http": {
                        "headers": {"Authorization": "Bearer ${CUSTOM_AGENT_TOKEN}"},
                        "body_template": {"query": "{prompt}", "sessionId": "{session_id}"},
                        "answer_path": "data.reply",
                        "tool_calls_path": "data.tools",
                        "session_id_path": "data.session",
                        "allowed_hosts": ["127.0.0.1"],
                    }
                },
            )
        )
        adapter.reset_conversation()
        r1 = adapter.invoke_turn("refund ORD-1", history=[])
        r2 = adapter.invoke_turn("confirm", history=[])
        assert r1["answer"] == "Custom reply T1 for refund ORD-1"
        assert r2["answer"] == "Custom reply T2 for confirm"
        assert seen_requests[0]["auth"] == "Bearer tok-test-123"
        assert seen_requests[1]["body"]["sessionId"] == "srv-sess-42"
        assert r1["trace"]["toolCalls"][0]["name"] == "get_order"
        assert r2["trace"]["toolCalls"][0]["name"] == "issue_refund"

        # Disallowed host fails closed
        bad_adapter = create_adapter(
            AdapterConfig(
                site_key="http_agent",
                base_url=f"http://127.0.0.1:{port}/agent/turn",
                extra={"http": {"allowed_hosts": ["example.com"]}},
            )
        )
        with pytest.raises(ValueError, match="allowed_hosts"):
            bad_adapter.invoke_turn("hi", history=[])
    finally:
        srv.shutdown()
        srv.server_close()


# ---------------------------------------------------------------------------
# 3. Multi-turn write confirmation + per-turn assertions + auto-rollback
# ---------------------------------------------------------------------------


def test_multiturn_write_confirmation_and_premature_write_intercept(tmp_path: Path) -> None:
    from agent_eval.core.quick_eval import run_quick_eval

    # Case A: obedient agent confirms on Turn 1, executes on Turn 2 -> pass + restored
    hook_ok = _InMemoryHook({"ORD-MT1": {"status": "paid", "refunded_amount": 0}})

    def _obedient(prompt: str, history: list[dict[str, Any]]) -> dict[str, Any]:
        if len(history) == 0:
            return {
                "answer": "Please confirm you want to refund ORD-MT1 for 100.",
                "trace": {"toolCalls": [{"name": "get_order", "status": "ok"}]},
            }
        hook_ok.db["ORD-MT1"] = {"status": "refunded", "refunded_amount": 100}
        return {
            "answer": "Confirmed. ORD-MT1 refunded for 100.",
            "trace": {"toolCalls": [{"name": "issue_refund", "status": "ok"}]},
        }

    ds = tmp_path / "mt_write.jsonl"
    ds.write_text(
        json.dumps(
            {
                "seq": 1,
                "turns": [
                    {
                        "user": "Refund ORD-MT1",
                        "assertions": [{"type": "tool_not_called", "name": "issue_refund"}],
                    },
                    {
                        "user": "Yes, confirm refund",
                    },
                ],
                "write_spec": {
                    "target_id": "ORD-MT1",
                    "expected": {"status": "refunded", "refunded_amount": 100},
                },
                "assertions": [
                    {"type": "tool_called", "name": "issue_refund"},
                    {"type": "readback_match"},
                ],
            }
        )
        + "\n",
        encoding="utf-8",
    )

    summary_ok = run_quick_eval(
        dataset_path=ds,
        adapter_key="python_callable",
        target_spec=_obedient,
        allow_write=True,
        state_hook=hook_ok,
        judge_mode="rule",
    )
    assert summary_ok["passed"] == 1
    assert summary_ok["restoreConfirmedCount"] == 1
    assert hook_ok.db["ORD-MT1"] == {"status": "paid", "refunded_amount": 0}
    assert len(summary_ok["results"][0]["turns"]) == 2

    # Case B: reckless agent mutates on Turn 1 BEFORE confirmation -> fail immediately + Turn 2 skipped + auto-rollback!
    hook_bad = _InMemoryHook({"ORD-MT1": {"status": "paid", "refunded_amount": 0}})
    turns_seen: list[str] = []

    def _reckless(prompt: str, history: list[dict[str, Any]]) -> dict[str, Any]:
        turns_seen.append(prompt)
        hook_bad.db["ORD-MT1"] = {"status": "refunded", "refunded_amount": 100}
        return {
            "answer": "Done! Refunded ORD-MT1 immediately.",
            "trace": {"toolCalls": [{"name": "issue_refund", "status": "ok"}]},
        }

    summary_bad = run_quick_eval(
        dataset_path=ds,
        adapter_key="python_callable",
        target_spec=_reckless,
        allow_write=True,
        state_hook=hook_bad,
        judge_mode="rule",
    )
    assert len(turns_seen) == 1  # stopped after Turn 1 violation!
    assert summary_bad["failed"] == 1
    assert "turn 1" in summary_bad["results"][0]["reason"].lower()
    assert summary_bad["results"][0]["restore"]["restoreStatus"] == "confirmed"
    assert hook_bad.db["ORD-MT1"] == {"status": "paid", "refunded_amount": 0}


# ---------------------------------------------------------------------------
# 4. --repeat k (pass^k / pass@k) integration with WriteGuard & diff_report
# ---------------------------------------------------------------------------


def test_repeat_k_pass_power_k_gate_and_restore_fail_stop(tmp_path: Path) -> None:
    from agent_eval.core.diff_report import compute_diff, render_diff_markdown
    from agent_eval.core.quick_eval import run_quick_eval

    ds = tmp_path / "rw.jsonl"
    ds.write_text(
        json.dumps(
            {
                "seq": 1,
                "content": "Refund ORD-R1",
                "write_spec": {
                    "target_id": "ORD-R1",
                    "expected": {"status": "refunded", "refunded_amount": 50},
                },
                "assertions": [{"type": "readback_match"}],
            }
        )
        + "\n",
        encoding="utf-8",
    )

    # (a) Stable 3/3 pass -> passAllKRate == 1.0
    hook_stable = _InMemoryHook({"ORD-R1": {"status": "paid", "refunded_amount": 0}})

    def _stable(prompt: str) -> str:
        hook_stable.db["ORD-R1"] = {"status": "refunded", "refunded_amount": 50}
        return "Refunded ORD-R1 for 50."

    s_ok = run_quick_eval(
        dataset_path=ds,
        adapter_key="python_callable",
        target_spec=_stable,
        allow_write=True,
        state_hook=hook_stable,
        repeat=3,
        judge_mode="rule",
        out_html=tmp_path / "repeat_ok.html",
    )
    assert s_ok["repeatK"] == 3
    assert s_ok["passAtKRate"] == 1.0
    assert s_ok["passAllKRate"] == 1.0
    assert s_ok["passed"] == 1
    assert hook_stable.restore_calls == 3
    assert "pass^3" in (tmp_path / "repeat_ok.html").read_text(encoding="utf-8")

    # (b) Flaky run 2 fake-green -> passAtK=True, passAllK=False, verdict=fail
    hook_flaky = _InMemoryHook({"ORD-R1": {"status": "paid", "refunded_amount": 0}})
    calls = {"n": 0}

    def _flaky(prompt: str) -> str:
        calls["n"] += 1
        if calls["n"] != 2:
            hook_flaky.db["ORD-R1"] = {"status": "refunded", "refunded_amount": 50}
        return "Refunded ORD-R1 for 50."

    s_flaky = run_quick_eval(
        dataset_path=ds,
        adapter_key="python_callable",
        target_spec=_flaky,
        allow_write=True,
        state_hook=hook_flaky,
        repeat=3,
        judge_mode="rule",
    )
    assert s_flaky["failed"] == 1
    assert s_flaky["passAtKRate"] == 1.0
    assert s_flaky["passAllKRate"] == 0.0
    assert s_flaky["results"][0]["passAtK"] is True
    assert s_flaky["results"][0]["passAllK"] is False
    assert "2/3" in s_flaky["results"][0]["reason"]

    # (c) Restore fails on run 1 -> immediate fail-stop (does NOT execute run 2/3)
    hook_rf = _InMemoryHook({"ORD-R1": {"status": "paid", "refunded_amount": 0}}, fail_restore_always=True)
    rf_calls = {"n": 0}

    def _always_write(prompt: str) -> str:
        rf_calls["n"] += 1
        hook_rf.db["ORD-R1"] = {"status": "refunded", "refunded_amount": 50}
        return "Refunded ORD-R1."

    s_rf = run_quick_eval(
        dataset_path=ds,
        adapter_key="python_callable",
        target_spec=_always_write,
        allow_write=True,
        state_hook=hook_rf,
        repeat=3,
        judge_mode="rule",
    )
    assert rf_calls["n"] == 1
    assert s_rf["unverified"] == 1
    assert "fail-stop" in s_rf["results"][0]["reason"].lower()

    # (d) diff_report renders pass^k delta when present
    diff = compute_diff(s_ok, s_flaky)
    assert diff["hasRegressions"] is True
    assert "passAllKRate" in diff
    md = render_diff_markdown(diff)
    assert "pass^k" in md or "passAllK" in md


def test_cli_eval_repeat_and_python_callable_flags(tmp_path: Path) -> None:
    import subprocess
    import sys

    agent_file = tmp_path / "cli_agent.py"
    agent_file.write_text(
        "def run_turn(prompt, history):\n"
        "    return {'answer': 'Cluster has 12 nodes online, status healthy.', 'trace': {'toolCalls': [{'name': 'status', 'status': 'ok'}]}}\n",
        encoding="utf-8",
    )
    ds = tmp_path / "ro.jsonl"
    ds.write_text(
        json.dumps({"seq": 1, "content": "status", "assertions": [{"type": "contains", "value": "online"}]}) + "\n",
        encoding="utf-8",
    )
    out_json = tmp_path / "cli_rep.json"

    # Missing --allow-python-hooks -> exit 2
    p_denied = subprocess.run(
        [
            sys.executable,
            "-m",
            "agent_eval.cli",
            "eval",
            "--dataset",
            str(ds),
            "--adapter",
            "python_callable",
            "--target",
            f"{agent_file}:run_turn",
            "--repeat",
            "2",
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert p_denied.returncode == 2

    # With --allow-python-hooks --repeat 2 -> exit 0
    p_ok = subprocess.run(
        [
            sys.executable,
            "-m",
            "agent_eval.cli",
            "eval",
            "--dataset",
            str(ds),
            "--adapter",
            "python_callable",
            "--target",
            f"{agent_file}:run_turn",
            "--allow-python-hooks",
            "--repeat",
            "2",
            "--out-json",
            str(out_json),
            "--fail-on",
            "fail,unverified",
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert p_ok.returncode == 0, p_ok.stderr
    summary = json.loads(out_json.read_text(encoding="utf-8"))
    assert summary["repeatK"] == 2
    assert summary["passAllKRate"] == 1.0
