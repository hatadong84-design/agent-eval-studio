"""Agent Eval Studio — Stateful AI Agent write-safety regression testing & anti-false-green gates."""

from __future__ import annotations

from importlib.metadata import PackageNotFoundError
from importlib.metadata import version as _pkg_version

from agent_eval.core.judge import evaluate_run_rule
from agent_eval.core.quick_eval import load_dataset, run_quick_eval
from agent_eval.core.state_hooks import (
    CommandStateHook,
    HttpStateHook,
    PythonStateHook,
    StateHook,
    create_state_hook,
)
from agent_eval.core.write_guard import (
    WriteGuardResult,
    WritePermissionError,
    execute_with_write_guard,
)
from agent_eval.sdk import (
    AgentResponse,
    EvalCaseResult,
    WriteGuardSession,
    assert_readback_match,
    assert_verdict,
    build_sdk_summary,
    evaluate_case,
    write_sdk_reports,
)

run_eval = run_quick_eval

try:
    __version__ = _pkg_version("agent-eval-studio")
except PackageNotFoundError:
    __version__ = "1.0.0a1"

__all__ = [
    "__version__",
    "AgentResponse",
    "EvalCaseResult",
    "WriteGuardSession",
    "evaluate_case",
    "assert_verdict",
    "assert_readback_match",
    "build_sdk_summary",
    "write_sdk_reports",
    "StateHook",
    "HttpStateHook",
    "CommandStateHook",
    "PythonStateHook",
    "create_state_hook",
    "WriteGuardResult",
    "WritePermissionError",
    "execute_with_write_guard",
    "evaluate_run_rule",
    "load_dataset",
    "run_quick_eval",
    "run_eval",
]
