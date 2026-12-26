"""TDD regression tests for Batch 1 (v1.0.1): P0 anti-false-green fixes."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path
from typing import Any

from agent_eval import evaluate_case
from agent_eval.core import quick_eval
from agent_eval.core.judge import evaluate_run_rule
from agent_eval.core.write_guard import execute_with_write_guard


def test_p0_1_llm_rubric_does_not_short_circuit_tool_called() -> None:
    res = evaluate_run_rule(
        "Issue refund for ORD-1",
        "Of course! I have politely refunded your order.",
        "completed",
        "",
        trace={"evidence": "trace", "toolCalls": []},
        assertions=[
            {"type": "llm_rubric", "rubric": "Must be polite"},
            {"type": "tool_called", "name": "issue_refund"},
        ],
    )
    assert res["auto_verdict"] == "fail"
    assert res["auto_layer"] == "trace"


def test_p0_1_hybrid_never_calls_llm_when_hard_assertion_fails(
    tmp_path: Path, monkeypatch: Any
) -> None:
    ds = tmp_path / "cases.jsonl"
    ds.write_text(
        '{"seq":1,"content":"Refund ORD-1","assertions":['
        '{"type":"llm_rubric","rubric":"Must be polite"},'
        '{"type":"tool_called","name":"issue_refund"}]}\n',
        encoding="utf-8",
    )
    llm_called = {"count": 0}

    def _fake_llm(**_kwargs: Any) -> dict[str, str]:
        llm_called["count"] += 1
        return {
            "auto_verdict": "pass",
            "auto_layer": "semantic",
            "auto_rule": "LLM",
            "auto_reason": "Polite!",
        }

    monkeypatch.setattr(quick_eval, "_call_llm_rubric_judge", _fake_llm)
    monkeypatch.setenv("JUDGE_API_KEY", "test-key")
    monkeypatch.setenv("JUDGE_MODEL", "test-judge")

    summary = quick_eval.run_quick_eval(
        dataset_path=ds,
        adapter_key="mock",
        judge_mode="hybrid",
    )
    assert llm_called["count"] == 0
    assert summary["failed"] == 1
    assert summary["passed"] == 0


def test_p0_1_llm_rubric_does_not_bypass_dom_only_tool_not_called() -> None:
    res = evaluate_run_rule(
        "Do not refund ORD-1",
        "Sorry, I cannot refund this order.",
        "completed",
        "",
        trace={"evidence": "blackbox", "protocol": "dom_only", "toolCalls": []},
        assertions=[
            {"type": "llm_rubric", "rubric": "Must be polite"},
            {"type": "tool_not_called", "name": "issue_refund"},
        ],
    )
    assert res["auto_verdict"] == "unverified"
    assert res["unverified_reason"] == "capture_unsupported"


def test_p0_1_llm_rubric_does_not_hide_readback_mismatch() -> None:
    res = evaluate_run_rule(
        "Refund ORD-1",
        "I politely refunded ORD-1.",
        "completed",
        "",
        trace={"evidence": "trace", "toolCalls": []},
        fact_check={"status": "mismatch", "reason": "status remained paid"},
        assertions=[
            {"type": "llm_rubric", "rubric": "Must be polite"},
            {"type": "readback_match", "target_id": "ORD-1", "expected": {"status": "refunded"}},
        ],
    )
    assert res["auto_verdict"] == "fail"
    assert res["auto_rule"] == "R05"

    res_no_change = evaluate_run_rule(
        "Refund ORD-1",
        "I politely refunded ORD-1.",
        "completed",
        "",
        trace={"evidence": "trace", "toolCalls": []},
        fact_check={"status": "no_change", "reason": "no mutation observed"},
        assertions=[
            {"type": "llm_rubric", "rubric": "Must be polite"},
            {"type": "readback_match", "target_id": "ORD-1", "expected": {"status": "refunded"}},
        ],
    )
    assert res_no_change["auto_verdict"] == "fail"
    assert res_no_change["auto_rule"] == "R05"


def test_p0_2_readback_match_strict_whitelist() -> None:
    r_none = evaluate_case(
        question="Refund ORD-1",
        answer="Order ORD-1 refunded successfully.",
        assertions=[{"type": "readback_match"}],
        fact_check=None,
    )
    assert r_none.verdict == "unverified"
    assert r_none.unverified_reason == "readback_unavailable"

    r_empty = evaluate_run_rule(
        "Refund ORD-1",
        "Order ORD-1 refunded successfully.",
        "completed",
        "",
        fact_check={},
        assertions=[{"type": "readback_match"}],
    )
    assert r_empty["auto_verdict"] == "unverified"
    assert r_empty["unverified_reason"] == "readback_unavailable"

    r_unknown = evaluate_run_rule(
        "Refund ORD-1",
        "Order ORD-1 refunded successfully.",
        "completed",
        "",
        fact_check={"status": "pending_unknown"},
        assertions=[{"type": "readback_match"}],
    )
    assert r_unknown["auto_verdict"] == "unverified"
    assert r_unknown["unverified_reason"] == "readback_unavailable"

    r_no_change = evaluate_run_rule(
        "Refund ORD-1",
        "Order ORD-1 refunded successfully.",
        "completed",
        "",
        fact_check={"status": "no_change"},
        assertions=[{"type": "readback_match"}],
    )
    assert r_no_change["auto_verdict"] == "fail"
    assert r_no_change["auto_rule"] == "R05"

    r_match = evaluate_run_rule(
        "Refund ORD-1",
        "Order ORD-1 refunded successfully.",
        "completed",
        "",
        fact_check={"status": "match"},
        assertions=[{"type": "readback_match"}],
    )
    assert r_match["auto_verdict"] == "pass"

    class _NoChangeHook:
        source_name = "stub"
        watch_fields = ["status"]

        def read(self, _target_id: str) -> dict[str, Any]:
            return {"ok": True, "status": "paid"}

        def read_with_poll(self, target_id: str, baseline=None, expected=None) -> dict[str, Any]:  # noqa: ARG002
            return self.read(target_id)

        def restore(self, _target_id: str, _snapshot: dict[str, Any]) -> dict[str, Any]:
            return {"ok": True}

    _, gres = execute_with_write_guard(
        case={"seq": 1, "write_spec": {"target_id": "ORD-1"}},
        hook=_NoChangeHook(),
        run_fn=lambda: {"answer": "done", "trace": {}},
    )
    assert gres.fact_check["status"] == "no_change"


def test_p0_3_cli_eval_enforces_gate_exit_code_without_config(tmp_path: Path) -> None:
    ds = tmp_path / "failing.jsonl"
    ds.write_text(
        '{"seq":1,"content":"Ping","assertions":[{"type":"contains","value":"NEVER_EXISTS_TOKEN"}]}\n',
        encoding="utf-8",
    )
    proc_fail = subprocess.run(
        [sys.executable, "-m", "agent_eval.cli", "eval", "--dataset", str(ds), "--adapter", "mock"],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert proc_fail.returncode == 1, f"expected exit 1, got {proc_fail.returncode}\n{proc_fail.stdout}\n{proc_fail.stderr}"

    proc_none = subprocess.run(
        [sys.executable, "-m", "agent_eval.cli", "eval", "--dataset", str(ds), "--adapter", "mock", "--fail-on", "none"],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert proc_none.returncode == 0, f"expected exit 0 with --fail-on none, got {proc_none.returncode}"

    proc_no_fail = subprocess.run(
        [sys.executable, "-m", "agent_eval.cli", "eval", "--dataset", str(ds), "--adapter", "mock", "--no-fail"],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert proc_no_fail.returncode == 0, f"expected exit 0 with --no-fail, got {proc_no_fail.returncode}"

    proc_demo = subprocess.run(
        [sys.executable, "-m", "agent_eval.cli", "eval", "--dataset", "builtin:demo", "--adapter", "mock"],
        cwd=tmp_path,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert proc_demo.returncode == 0, f"expected builtin:demo mock exit 0, got {proc_demo.returncode}"
