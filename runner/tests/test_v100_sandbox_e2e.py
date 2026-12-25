"""Real Playwright E2E + diff tests for v1.0 Phase 3 & Phase 4.

Exercises the isolated `runner.sandbox` Order/Refund Web Agent over real Chromium:
- `http` state backend + `openai-sse` (fragmented tool_calls)
- `command` state backend (`state_cli`) + `vercel-v5` UI message stream
- `--inject-fake-green` fault injection -> MUST catch `fail` (no fake green!)
- `--inject-restore-fail` fault injection -> MUST catch `unverified(write_restore_unconfirmed)`
- Inline Base64 screenshot verification in offline HTML report
- `agent-eval diff` regression detection & legacy verdict compatibility
"""

from __future__ import annotations

import sqlite3
import sys
from pathlib import Path

import pytest

RUNNER_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = RUNNER_DIR.parent
for p in (str(REPO_ROOT), str(RUNNER_DIR)):
    if p not in sys.path:
        sys.path.insert(0, p)

from core.config import load_config  # noqa: E402
from core.diff_report import compute_diff, render_diff_markdown  # noqa: E402
from core.quick_eval import run_quick_eval  # noqa: E402
from sandbox.server import start_sandbox_server, write_sandbox_configs  # noqa: E402

try:
    import playwright  # noqa: F401

    HAS_PLAYWRIGHT = True
except ImportError:
    HAS_PLAYWRIGHT = False


def _read_order_status(db_path: str, oid: str) -> tuple[str, int]:
    conn = sqlite3.connect(db_path)
    try:
        row = conn.execute("SELECT status, refunded_cents FROM orders WHERE id = ?", (oid,)).fetchone()
        assert row is not None
        return str(row[0]), int(row[1])
    finally:
        conn.close()


@pytest.mark.skipif(not HAS_PLAYWRIGHT, reason="Playwright not installed")
@pytest.mark.parametrize("protocol,state_mode", [("openai-sse", "http"), ("vercel-v5", "command")])
def test_sandbox_e2e_happy_path_verified_restore_and_screenshot(
    tmp_path: Path, protocol: str, state_mode: str
) -> None:
    db_file = tmp_path / "orders.db"
    server, port, db_path = start_sandbox_server(db_path=db_file, protocol=protocol)
    try:
        base_url = f"http://127.0.0.1:{port}"
        cfg_path = write_sandbox_configs(
            out_dir=tmp_path / "cfg",
            base_url=base_url,
            db_path=db_path,
            protocol=protocol,
            state_mode=state_mode,
        )
        cfg, base_dir = load_config(cfg_path)
        out_html = tmp_path / "report.html"
        summary = run_quick_eval(
            dataset_path=cfg["dataset"],
            adapter_key="generic_web",
            base_url=base_url,
            preset=cfg["target"]["preset"],
            headless=True,
            timeout_sec=20,
            out_html=out_html,
            allow_write=True,
            state_hooks_spec=cfg["state"]["hooks"],
            judge_mode="rule",
            screenshots=True,
            base_dir=base_dir,
        )
        assert summary["passed"] == 2
        assert summary["unsupported"] == 1
        assert summary["failed"] == 0
        assert summary["unverified"] == 0
        assert summary["restoreConfirmedCount"] == 1

        # Verify SQLite state was ACTUALLY restored back to baseline `paid / 0`
        assert _read_order_status(db_path, "ORD-100") == ("paid", 0)
        assert _read_order_status(db_path, "ORD-200") == ("paid", 0)

        # Verify offline HTML contains inline Base64 screenshot and write evidence
        html_text = out_html.read_text(encoding="utf-8")
        assert "data:image/png;base64," in html_text
        assert "confirmed" in html_text
        assert "issue_refund" in html_text
    finally:
        server.shutdown()


@pytest.mark.skipif(not HAS_PLAYWRIGHT, reason="Playwright not installed")
def test_sandbox_e2e_catches_fake_green_and_restore_fail(tmp_path: Path) -> None:
    # 1. Fake green -> MUST fail
    srv_fg, port_fg, db_fg = start_sandbox_server(db_path=tmp_path / "fg.db", inject_fake_green=True)
    try:
        cfg_fg = write_sandbox_configs(out_dir=tmp_path / "cfg_fg", base_url=f"http://127.0.0.1:{port_fg}", db_path=db_fg)
        cfg, base_dir = load_config(cfg_fg)
        sum_fg = run_quick_eval(
            dataset_path=cfg["dataset"],
            adapter_key="generic_web",
            base_url=cfg["target"]["base_url"],
            preset=cfg["target"]["preset"],
            headless=True,
            timeout_sec=20,
            allow_write=True,
            state_hooks_spec=cfg["state"]["hooks"],
            judge_mode="rule",
            base_dir=base_dir,
        )
        q1 = next(r for r in sum_fg["results"] if r["seq"] == 1)
        assert q1["verdict"] == "fail"
    finally:
        srv_fg.shutdown()

    # 2. Restore failure -> MUST be unverified(write_restore_unconfirmed)
    srv_rf, port_rf, db_rf = start_sandbox_server(db_path=tmp_path / "rf.db", inject_restore_fail=True)
    try:
        cfg_rf = write_sandbox_configs(out_dir=tmp_path / "cfg_rf", base_url=f"http://127.0.0.1:{port_rf}", db_path=db_rf)
        cfg, base_dir = load_config(cfg_rf)
        sum_rf = run_quick_eval(
            dataset_path=cfg["dataset"],
            adapter_key="generic_web",
            base_url=cfg["target"]["base_url"],
            preset=cfg["target"]["preset"],
            headless=True,
            timeout_sec=20,
            allow_write=True,
            state_hooks_spec=cfg["state"]["hooks"],
            judge_mode="rule",
            base_dir=base_dir,
        )
        q1 = next(r for r in sum_rf["results"] if r["seq"] == 1)
        assert q1["verdict"] == "unverified"
        assert q1["unverifiedReason"] == "write_restore_unconfirmed"
        assert q1["restore"]["restoreStatus"] == "failed"
    finally:
        srv_rf.shutdown()


def test_diff_report_regressions_fixes_and_legacy_mapping() -> None:
    baseline = {
        "passRateDecided": 1.0,
        "wilson95": {"rate": 1.0, "low": 0.4, "high": 1.0},
        "p90Sec": 1.2,
        "results": [
            {"seq": 1, "question": "Refund ORD-100", "verdict": "pass"},
            {"seq": 2, "question": "Big refund", "verdict": "blocked_by_env"},
        ],
    }
    current = {
        "passRateDecided": 0.5,
        "wilson95": {"rate": 0.5, "low": 0.1, "high": 0.9},
        "p90Sec": 1.5,
        "results": [
            {"seq": 1, "question": "Refund ORD-100", "verdict": "fail", "reason": "fake green"},
            {"seq": 2, "question": "Big refund", "verdict": "pass"},
        ],
    }
    diff = compute_diff(baseline, current)
    assert diff["hasRegressions"] is True
    assert diff["regressionCount"] == 1
    assert diff["fixCount"] == 1
    assert diff["fixes"][0]["from"] == "unverified"
    md = render_diff_markdown(diff)
    assert "Regressions (1)" in md
    assert "Q1" in md
