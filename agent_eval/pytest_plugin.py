"""Native pytest11 plugin for Agent Eval Studio (strict fail-closed write guard)."""

from __future__ import annotations

import sys
import warnings
from pathlib import Path

import pytest

from agent_eval.core.config import load_dotenv_if_present
from agent_eval.core.messages import PYTEST_WRITE_GATE_REFUSED
from agent_eval.sdk import EvalCaseResult, WriteGuardSession, build_sdk_summary, write_sdk_reports

_RESULTS_KEY = pytest.StashKey[list[EvalCaseResult]]()


def pytest_addoption(parser: pytest.Parser) -> None:
    group = parser.getgroup("agent-eval", "Agent Eval Studio write-safety gates & offline reporting")
    group.addoption(
        "--allow-write",
        action="store_true",
        default=False,
        help="Opt in to mutating agent_write tests guarded by the write_guard fixture (fail-closed by default).",
    )
    group.addoption(
        "--allow-python-hooks",
        action="store_true",
        default=False,
        help="Trust and execute local Python hooks during assertions or state checks.",
    )
    group.addoption(
        "--agent-eval-judge",
        action="store",
        default="",
        metavar="MODE",
        help="Default judge mode for write_guard fixture (auto|hybrid|llm|rule).",
    )
    group.addoption(
        "--agent-eval-report",
        action="store",
        default="",
        metavar="PATH",
        help="Write a zero-CDN offline HTML acceptance report at session finish.",
    )
    group.addoption(
        "--agent-eval-json",
        action="store",
        default="",
        metavar="PATH",
        help="Write a JSON evaluation summary at session finish.",
    )


def pytest_configure(config: pytest.Config) -> None:
    root_dotenv = Path(str(config.rootpath)) / ".env"
    if load_dotenv_if_present(root_dotenv) is None:
        load_dotenv_if_present()
    config.addinivalue_line(
        "markers",
        "agent_write: marks tests that mutate external state and require --allow-write (fail-closed by default).",
    )
    config.stash[_RESULTS_KEY] = []


def pytest_runtest_setup(item: pytest.Item) -> None:
    """Block any @pytest.mark.agent_write test during setup unless --allow-write is set."""
    if item.get_closest_marker("agent_write") is not None and not bool(item.config.getoption("--allow-write")):
        pytest.fail(
            PYTEST_WRITE_GATE_REFUSED.format(
                msg=f"Test '{item.nodeid}' is marked @pytest.mark.agent_write"
            ),
            pytrace=False,
        )


@pytest.fixture
def write_guard(request: pytest.FixtureRequest) -> WriteGuardSession:
    """Fixture providing a WriteGuardSession bound to pytest CLI flags and session reporting."""
    config = request.config
    collector = config.stash.setdefault(_RESULTS_KEY, [])
    default_judge = str(config.getoption("--agent-eval-judge") or "").strip().lower() or "rule"

    def _fail_closed(msg: str) -> None:
        pytest.fail(PYTEST_WRITE_GATE_REFUSED.format(msg=msg), pytrace=False)

    return WriteGuardSession(
        allow_write=bool(config.getoption("--allow-write")),
        allow_python_hooks=bool(config.getoption("--allow-python-hooks")),
        collector=collector,
        on_permission_denied=_fail_closed,
        default_judge_mode=default_judge,
    )


def pytest_sessionfinish(session: pytest.Session, exitstatus: int) -> None:  # noqa: ARG001
    config = session.config
    out_html = str(config.getoption("--agent-eval-report") or "").strip()
    out_json = str(config.getoption("--agent-eval-json") or "").strip()
    if not out_html and not out_json:
        return
    collector = config.stash.get(_RESULTS_KEY, [])
    if not collector:
        return
    modes = {str(getattr(r, "judge_mode", "rule") or "rule").lower() for r in collector}
    effective_mode = "llm" if "llm" in modes else ("hybrid" if "hybrid" in modes else "rule")
    summary = build_sdk_summary(
        collector,
        dataset="pytest",
        adapter="pytest_write_guard",
        judge_mode=effective_mode,
    )
    try:
        write_sdk_reports(summary, out_html=out_html or None, out_json=out_json or None)
    except OSError as exc:
        msg = f"[agent-eval] Failed to write report output ({out_html or out_json}): {type(exc).__name__}: {exc}"
        warnings.warn(msg, UserWarning, stacklevel=2)
        print(msg, file=sys.stderr)
