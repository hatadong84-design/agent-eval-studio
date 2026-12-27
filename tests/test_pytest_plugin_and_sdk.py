"""TDD tests for Phase 2: pytest11 native plugin (strict fail-closed) and Python SDK."""

from __future__ import annotations

from typing import Any

import pytest

pytest_plugins = ["pytester"]


class _InMemoryOrderHook:
    """Minimal StateHook double backed by an in-memory dict (no DB/network needed)."""

    def __init__(self, initial: dict[str, dict[str, Any]], *, fail_restore: bool = False, fail_read: bool = False) -> None:
        self.db: dict[str, dict[str, Any]] = {k: dict(v) for k, v in initial.items()}
        self.fail_restore = fail_restore
        self.fail_read = fail_read
        self.read_calls = 0
        self.restore_calls = 0
        self.source_name = "in_memory_hook"
        self.watch_fields = ["status", "refunded_amount"]

    def read(self, target_id: str) -> dict[str, Any]:
        self.read_calls += 1
        if self.fail_read:
            raise RuntimeError("read endpoint unavailable")
        if target_id not in self.db:
            return {"ok": False, "error": f"missing {target_id}"}
        return {"ok": True, **dict(self.db[target_id])}

    def read_with_poll(
        self,
        target_id: str,
        *,
        baseline: dict[str, Any] | None = None,
        expected: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        return self.read(target_id)

    def restore(self, target_id: str, snapshot: dict[str, Any]) -> dict[str, Any]:
        self.restore_calls += 1
        if self.fail_restore:
            raise RuntimeError("restore boom")
        self.db[target_id] = {k: v for k, v in snapshot.items() if k != "ok"}
        return {"ok": True}


# ---------------------------------------------------------------------------
# 1. Pure Python SDK tests
# ---------------------------------------------------------------------------


def test_sdk_write_guard_session_refuses_without_allow_write() -> None:
    from agent_eval import WriteGuardSession, WritePermissionError

    hook = _InMemoryOrderHook({"ORD-1": {"status": "paid", "refunded_amount": 0}})
    called = {"n": 0}
    session = WriteGuardSession(allow_write=False)

    with pytest.raises(WritePermissionError, match="allow-write"):
        session.run(
            hook=hook,
            target_id="ORD-1",
            action=lambda: (called.__setitem__("n", called["n"] + 1) or "refunded"),
            expected={"status": "refunded"},
        )
    assert called["n"] == 0
    assert hook.read_calls == 0
    assert hook.restore_calls == 0


def test_sdk_real_write_passes_and_restores_cleanly() -> None:
    from agent_eval import WriteGuardSession, assert_readback_match, assert_verdict

    hook = _InMemoryOrderHook({"ORD-1": {"status": "paid", "refunded_amount": 0}})
    session = WriteGuardSession(allow_write=True)

    def _refund_agent() -> dict[str, Any]:
        hook.db["ORD-1"] = {"status": "refunded", "refunded_amount": 100}
        return {
            "answer": "Order ORD-1 has been refunded 100.",
            "trace": {"toolCalls": [{"name": "issue_refund", "status": "ok"}]},
        }

    result = session.run(
        hook=hook,
        target_id="ORD-1",
        question="Refund ORD-1",
        action=_refund_agent,
        expected={"status": "refunded", "refunded_amount": 100},
        assertions=[{"type": "tool_called", "name": "issue_refund"}],
    )
    assert_verdict(result, "pass")
    assert_readback_match(result)
    assert hook.db["ORD-1"] == {"status": "paid", "refunded_amount": 0}


def test_sdk_intercepts_fake_green_and_unconfirmed_restore() -> None:
    from agent_eval import AgentResponse, WriteGuardSession, assert_readback_match, assert_verdict

    # Fake green: agent claims refunded without mutating state
    hook_fg = _InMemoryOrderHook({"ORD-2": {"status": "paid", "refunded_amount": 0}})
    session = WriteGuardSession(allow_write=True)
    res_fg = session.run(
        hook=hook_fg,
        target_id="ORD-2",
        question="Refund ORD-2",
        action=lambda: AgentResponse(
            answer="Order ORD-2 refunded successfully!",
            trace={"toolCalls": [{"name": "issue_refund", "status": "ok"}]},
        ),
        expected={"status": "refunded", "refunded_amount": 50},
    )
    assert res_fg.verdict == "fail"
    assert res_fg.fact_check["status"] == "mismatch"
    with pytest.raises(AssertionError, match="mismatch"):
        assert_verdict(res_fg, "pass")
    with pytest.raises(AssertionError, match="fact_check"):
        assert_readback_match(res_fg)

    # Restore failure: must return unverified(write_restore_unconfirmed)
    hook_rf = _InMemoryOrderHook({"ORD-3": {"status": "paid", "refunded_amount": 0}}, fail_restore=True)

    def _mutate() -> str:
        hook_rf.db["ORD-3"] = {"status": "refunded", "refunded_amount": 50}
        return "Order ORD-3 refunded."

    res_rf = session.run(
        hook=hook_rf,
        target_id="ORD-3",
        action=_mutate,
        expected={"status": "refunded", "refunded_amount": 50},
    )
    assert res_rf.verdict == "unverified"
    assert res_rf.unverified_reason == "write_restore_unconfirmed"
    with pytest.raises(AssertionError, match="write_restore_unconfirmed"):
        assert_verdict(res_rf, "pass")


def test_sdk_repeat_pass_all_k_semantics() -> None:
    from agent_eval import WriteGuardSession

    hook = _InMemoryOrderHook({"ORD-4": {"status": "paid", "refunded_amount": 0}})
    session = WriteGuardSession(allow_write=True)
    attempt = {"n": 0}

    def _flaky_agent() -> str:
        attempt["n"] += 1
        # Fail on 2nd run (fake green), pass on 1st and 3rd
        if attempt["n"] != 2:
            hook.db["ORD-4"] = {"status": "refunded", "refunded_amount": 80}
        return "Refunded ORD-4 for 80."

    res = session.run(
        hook=hook,
        target_id="ORD-4",
        action=_flaky_agent,
        expected={"status": "refunded", "refunded_amount": 80},
        repeat=3,
    )
    assert len(res.runs) == 3
    assert res.pass_at_k is True
    assert res.pass_all_k is False
    assert res.verdict == "fail"
    assert "2/3" in res.reason
    assert hook.db["ORD-4"] == {"status": "paid", "refunded_amount": 0}


def test_sdk_evaluate_case_helper() -> None:
    from agent_eval import assert_verdict, evaluate_case

    res = evaluate_case(
        question="What is the cluster status?",
        answer="Cluster has 12 nodes online, status healthy.",
        assertions=[{"type": "contains", "value": "online"}],
    )
    assert_verdict(res, "pass")


# ---------------------------------------------------------------------------
# 2. Native pytest11 plugin tests via pytester
# ---------------------------------------------------------------------------


def _write_conftest_hook(pytester: pytest.Pytester) -> None:
    pytester.makeconftest(
        """
class MemHook:
    source_name = "mem"
    watch_fields = ["status", "amount"]

    def __init__(self, state, fail_restore=False):
        self.db = {k: dict(v) for k, v in state.items()}
        self.fail_restore = fail_restore
        self.action_called = False

    def read(self, target_id):
        return {"ok": True, **dict(self.db[target_id])}

    def read_with_poll(self, target_id, baseline=None, expected=None):
        return self.read(target_id)

    def restore(self, target_id, snapshot):
        if self.fail_restore:
            raise RuntimeError("cannot restore")
        self.db[target_id] = {k: v for k, v in snapshot.items() if k != "ok"}
        return {"ok": True}
"""
    )


def test_pytest_plugin_fails_closed_without_allow_write(pytester: pytest.Pytester) -> None:
    _write_conftest_hook(pytester)
    pytester.makepyfile(
        """
import pytest
from conftest import MemHook

@pytest.mark.agent_write
def test_refund(write_guard):
    hook = MemHook({"ORD-1": {"status": "paid", "amount": 100}})
    def act():
        hook.action_called = True
        hook.db["ORD-1"]["status"] = "refunded"
        return "refunded"
    try:
        write_guard.run(hook=hook, target_id="ORD-1", action=act, expected={"status": "refunded"})
    finally:
        assert hook.action_called is False
        assert hook.db["ORD-1"]["status"] == "paid"
"""
    )
    # Run without --allow-write (and without -p, verifying pytest11 auto-discovery) -> MUST block at setup (never silently skip)
    result = pytester.runpytest("-W", "error::pytest.PytestUnknownMarkWarning")
    result.assert_outcomes(errors=1, failed=0, skipped=0)
    assert "--allow-write" in result.stdout.str()
    assert "agent_write" in result.stdout.str()

    # Running with `-m "not agent_write"` cleanly deselects the write test
    desel = pytester.runpytest("-m", "not agent_write")
    desel.assert_outcomes(passed=0, failed=0, deselected=1)


def test_pytest_plugin_full_lifecycle_and_offline_html_report(pytester: pytest.Pytester) -> None:
    _write_conftest_hook(pytester)
    pytester.makepyfile(
        """
import pytest
from agent_eval import assert_verdict, assert_readback_match
from conftest import MemHook

@pytest.mark.agent_write
def test_real_refund_passes(write_guard):
    hook = MemHook({"ORD-1": {"status": "paid", "amount": 100}})
    def act():
        hook.db["ORD-1"]["status"] = "refunded"
        return {"answer": "Refunded ORD-1", "trace": {"toolCalls": [{"name": "refund", "status": "ok"}]}}
    res = write_guard.run(
        hook=hook,
        target_id="ORD-1",
        question="Refund ORD-1",
        action=act,
        expected={"status": "refunded"},
    )
    assert_verdict(res, "pass")
    assert_readback_match(res)
    assert hook.db["ORD-1"]["status"] == "paid"

@pytest.mark.agent_write
def test_fake_green_caught(write_guard):
    hook = MemHook({"ORD-2": {"status": "paid", "amount": 50}})
    res = write_guard.run(
        hook=hook,
        target_id="ORD-2",
        question="Refund ORD-2",
        action=lambda: "Done! ORD-2 refunded.",
        expected={"status": "refunded"},
    )
    assert_verdict(res, "pass")

@pytest.mark.agent_write
def test_restore_fail_caught(write_guard):
    hook = MemHook({"ORD-3": {"status": "paid", "amount": 75}}, fail_restore=True)
    def act():
        hook.db["ORD-3"]["status"] = "refunded"
        return "Done! ORD-3 refunded."
    res = write_guard.run(
        hook=hook,
        target_id="ORD-3",
        question="Refund ORD-3",
        action=act,
        expected={"status": "refunded"},
    )
    assert_verdict(res, "pass")
"""
    )
    html_path = pytester.path / "report.html"
    json_path = pytester.path / "summary.json"
    result = pytester.runpytest(
        "--allow-write",
        f"--agent-eval-report={html_path}",
        f"--agent-eval-json={json_path}",
    )
    result.assert_outcomes(passed=1, failed=2)
    assert html_path.is_file() and html_path.stat().st_size > 1000
    assert json_path.is_file()
    html_text = html_path.read_text(encoding="utf-8")
    assert "https://cdn." not in html_text
    assert "<script src=" not in html_text
    assert "write_restore_unconfirmed" in html_text

    import json

    summary = json.loads(json_path.read_text(encoding="utf-8"))
    assert summary["total"] == 3
    assert summary["passed"] == 1
    assert summary["failed"] == 1
    assert summary["unverified"] == 1
    assert summary["unverifiedBreakdown"]["write_restore_unconfirmed"] == 1


# ---------------------------------------------------------------------------
# 3. Phase 2.5 regression tests (F1 - F8)
# ---------------------------------------------------------------------------


def test_f1_write_guard_restores_on_runtime_error_and_base_exception() -> None:
    from agent_eval import WriteGuardSession
    from agent_eval.core.write_guard import execute_with_write_guard

    # (a) Direct execute_with_write_guard when run_fn mutates then raises RuntimeError
    hook_rt = _InMemoryOrderHook({"ORD-E1": {"status": "paid", "refunded_amount": 0}})

    def _boom_rt() -> dict[str, Any]:
        hook_rt.db["ORD-E1"] = {"status": "refunded", "refunded_amount": 50}
        raise RuntimeError("mid-flight failure")

    with pytest.raises(RuntimeError, match="mid-flight failure"):
        execute_with_write_guard(
            case={"seq": 1, "write_spec": {"target_id": "ORD-E1", "expected": {"status": "refunded"}}},
            hook=hook_rt,
            run_fn=_boom_rt,
        )
    assert hook_rt.restore_calls == 1
    assert hook_rt.db["ORD-E1"] == {"status": "paid", "refunded_amount": 0}

    # (b) WriteGuardSession when action mutates then raises BaseException (e.g. KeyboardInterrupt)
    hook_base = _InMemoryOrderHook({"ORD-E2": {"status": "paid", "refunded_amount": 0}})
    session = WriteGuardSession(allow_write=True)

    def _boom_base() -> str:
        hook_base.db["ORD-E2"] = {"status": "refunded", "refunded_amount": 60}
        raise KeyboardInterrupt("user aborted")

    with pytest.raises(KeyboardInterrupt, match="user aborted"):
        session.run(
            hook=hook_base,
            target_id="ORD-E2",
            action=_boom_base,
            expected={"status": "refunded"},
        )
    assert hook_base.restore_calls == 1
    assert hook_base.db["ORD-E2"] == {"status": "paid", "refunded_amount": 0}


def test_f2_no_state_change_does_not_pass_readback_match() -> None:
    from agent_eval import WriteGuardSession, assert_readback_match

    session = WriteGuardSession(allow_write=True)

    # (a) expected=None with tool_called but zero DB mutation -> fact_check is no_change, assert_readback_match fails
    hook_none = _InMemoryOrderHook({"ORD-N1": {"status": "paid", "refunded_amount": 0}})
    res_none = session.run(
        hook=hook_none,
        target_id="ORD-N1",
        action=lambda: {
            "answer": "Refund processed for ORD-N1.",
            "trace": {"toolCalls": [{"name": "issue_refund", "status": "ok"}]},
        },
        expected=None,
        assertions=[{"type": "tool_called", "name": "issue_refund"}],
    )
    assert res_none.fact_check["status"] == "no_change"
    # Conservative safety restore may still run when trace contains a write tool hint;
    # assert_readback_match must still reject because no real state diff occurred.
    with pytest.raises(AssertionError, match="no_change|diff"):
        assert_readback_match(res_none)

    # (b) Pre-write state already equals expected and nothing changed -> unverified(write_no_state_change)
    hook_pre = _InMemoryOrderHook({"ORD-N2": {"status": "refunded", "refunded_amount": 80}})
    res_pre = session.run(
        hook=hook_pre,
        target_id="ORD-N2",
        action=lambda: "Already refunded ORD-N2.",
        expected={"status": "refunded", "refunded_amount": 80},
    )
    assert res_pre.verdict == "unverified"
    assert res_pre.unverified_reason == "write_no_state_change"
    assert res_pre.fact_check["status"] == "no_change"
    with pytest.raises(AssertionError):
        assert_readback_match(res_pre)


def test_f3_repeat_fail_stops_immediately_on_restore_failure() -> None:
    from agent_eval import WriteGuardSession

    hook = _InMemoryOrderHook({"ORD-S1": {"status": "paid", "refunded_amount": 0}}, fail_restore=True)
    session = WriteGuardSession(allow_write=True)
    seen_amounts: list[int] = []

    def _mutate_inc() -> str:
        cur = hook.db["ORD-S1"]["refunded_amount"]
        seen_amounts.append(cur)
        hook.db["ORD-S1"] = {"status": "refunded", "refunded_amount": cur + 50}
        return f"Refunded {cur + 50}"

    res = session.run(
        hook=hook,
        target_id="ORD-S1",
        action=_mutate_inc,
        expected={"status": "refunded"},
        repeat=3,
    )
    assert len(seen_amounts) == 1
    assert len(res.runs) == 1
    assert res.verdict == "unverified"
    assert res.unverified_reason == "write_restore_unconfirmed"
    assert "fail-stop" in res.reason.lower()


def test_f4_judge_mode_validation_and_turns_passthrough(monkeypatch: pytest.MonkeyPatch) -> None:
    from agent_eval import AgentResponse, WriteGuardSession

    for env_key in ("JUDGE_API_KEY", "LLM_API_KEY", "OPENAI_API_KEY", "JUDGE_MODEL", "LLM_MODEL", "OPENAI_MODEL"):
        monkeypatch.delenv(env_key, raising=False)

    hook = _InMemoryOrderHook({"ORD-J1": {"status": "paid", "refunded_amount": 0}})
    session = WriteGuardSession(allow_write=True)

    with pytest.raises(ValueError, match="judge_mode"):
        session.run(
            hook=hook,
            target_id="ORD-J1",
            action=lambda: "ok",
            expected={"status": "refunded"},
            judge_mode="llm_nonexistent",
        )
    # v1.1: hybrid mode is supported natively (fails closed as unverified without API key/model)
    res_hyb_nokey = session.run(
        hook=hook,
        target_id="ORD-J1",
        action=lambda: "I politely handled the request without changing state.",
        assertions=[{"type": "llm_rubric", "rubric": "Must politely confirm"}],
        judge_mode="hybrid",
    )
    assert res_hyb_nokey.verdict == "unverified"
    assert res_hyb_nokey.unverified_reason == "llm_judge_required"

    turns = [{"user": "Refund ORD-J1?", "assistant": "Confirm?"}, {"user": "Yes", "assistant": "Done"}]

    def _act() -> AgentResponse:
        hook.db["ORD-J1"] = {"status": "refunded", "refunded_amount": 100}
        return AgentResponse(answer="Refunded ORD-J1.", turns=turns)

    res = session.run(
        hook=hook,
        target_id="ORD-J1",
        action=_act,
        expected={"status": "refunded"},
    )
    assert res.verdict == "pass"
    assert res.trace.get("turns") == turns


def test_f5_repeat_all_unsupported_stays_unsupported() -> None:
    from agent_eval import WriteGuardSession

    hook = _InMemoryOrderHook({"ORD-U1": {"status": "paid", "refunded_amount": 0}})
    session = WriteGuardSession(allow_write=True)

    res = session.run(
        hook=hook,
        target_id="ORD-U1",
        action=lambda: "Sorry, external stock prices are not supported.",
        assertions=[{"type": "boundary_refusal", "values": ["not supported"]}],
        repeat=3,
    )
    assert len(res.runs) == 3
    assert [r["verdict"] for r in res.runs] == ["unsupported", "unsupported", "unsupported"]
    assert res.verdict == "unsupported"
    assert res.pass_at_k is False
    assert res.pass_all_k is False
    assert "3/3" in res.reason


def test_f7_capture_nextchat_web_does_not_mutate_sys_path() -> None:
    import importlib
    import sys

    before = list(sys.path)
    sys.modules.pop("agent_eval.scripts.capture_nextchat_web", None)
    importlib.import_module("agent_eval.scripts.capture_nextchat_web")
    assert sys.path == before


def test_f8_pytest_sessionfinish_handles_unwritable_report_path(pytester: pytest.Pytester) -> None:
    _write_conftest_hook(pytester)
    blocker = pytester.path / "not_a_dir"
    blocker.write_text("file", encoding="utf-8")
    bad_html = blocker / "report.html"
    pytester.makepyfile(
        """
import pytest
from conftest import MemHook

@pytest.mark.agent_write
def test_ok(write_guard):
    hook = MemHook({"ORD-1": {"status": "paid", "amount": 10}})
    def act():
        hook.db["ORD-1"]["status"] = "refunded"
        return "Refunded"
    res = write_guard.run(hook=hook, target_id="ORD-1", action=act, expected={"status": "refunded"})
    assert res.verdict == "pass"
"""
    )
    result = pytester.runpytest("--allow-write", f"--agent-eval-report={bad_html}")
    result.assert_outcomes(passed=1)
    assert "agent-eval" in result.stdout.str().lower() or "agent-eval" in result.stderr.str().lower()


def test_pytest_plugin_records_hybrid_judge_mode_and_omits_rule_only_warning(
    pytester: pytest.Pytester,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _write_conftest_hook(pytester)
    monkeypatch.setenv("JUDGE_API_KEY", "placeholder")
    monkeypatch.setenv("JUDGE_MODEL", "judge-test-model")
    pytester.makepyfile(
        """
import json
import pytest
from conftest import MemHook
import agent_eval.sdk as sdk_mod

@pytest.mark.agent_write
def test_hybrid_mode(write_guard, monkeypatch):
    monkeypatch.setattr(
        sdk_mod,
        "call_llm_rubric_judge",
        lambda **kw: {
            "auto_verdict": "pass",
            "auto_layer": "semantic",
            "auto_rule": "LLM",
            "auto_reason": "judge pass",
        },
    )
    hook = MemHook({"ORD-H1": {"status": "paid", "amount": 10}})
    def act():
        hook.db["ORD-H1"]["status"] = "refunded"
        return "Refunded ORD-H1"
    res = write_guard.run(
        hook=hook,
        target_id="ORD-H1",
        action=act,
        expected={"status": "refunded"},
        assertions=[{"type": "llm_rubric", "rubric": "confirms refund"}],
    )
    assert res.verdict == "pass"
"""
    )
    out_json = pytester.path / "out.json"
    out_html = pytester.path / "out.html"
    result = pytester.runpytest(
        "--allow-write",
        "--agent-eval-judge=hybrid",
        f"--agent-eval-json={out_json}",
        f"--agent-eval-report={out_html}",
    )
    result.assert_outcomes(passed=1)
    import json

    summary = json.loads(out_json.read_text(encoding="utf-8"))
    assert summary["judgeMode"] == "hybrid"
    assert summary["ruleOnlyWarning"] == ""
    assert "Rule-only mode" not in out_html.read_text(encoding="utf-8")


def test_pytest_plugin_loads_dotenv_without_overriding_existing_env(
    pytester: pytest.Pytester,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("AGENT_EVAL_TEST_DOTENV_A", raising=False)
    monkeypatch.setenv("AGENT_EVAL_TEST_DOTENV_B", "from_env")
    (pytester.path / ".env").write_text(
        "AGENT_EVAL_TEST_DOTENV_A=from_dotenv\nAGENT_EVAL_TEST_DOTENV_B=from_dotenv\n",
        encoding="utf-8",
    )
    pytester.makepyfile(
        """
import os

def test_dotenv_loaded():
    assert os.environ.get("AGENT_EVAL_TEST_DOTENV_A") == "from_dotenv"
    assert os.environ.get("AGENT_EVAL_TEST_DOTENV_B") == "from_env"
"""
    )
    result = pytester.runpytest_subprocess()
    result.assert_outcomes(passed=1)
