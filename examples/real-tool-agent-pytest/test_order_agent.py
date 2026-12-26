"""Minimal pytest11 integration example for stateful write-agent regression gating.

Run (live LLM required):
  pytest examples/real-tool-agent-pytest/test_order_agent.py --allow-write --agent-eval-report=./report.html
"""

from __future__ import annotations

import os
from pathlib import Path

import pytest
from order_agent import create_temp_sandbox_db, make_order_agent, read_order, restore_order

from agent_eval.core.state_hooks import StateHook

pytestmark = pytest.mark.skipif(
    not os.environ.get("LLM_API_KEY", "").strip(),
    reason="Requires LLM_API_KEY for live tool-calling agent verification",
)


class _SqliteOrderHook(StateHook):
    def __init__(self, db_path: str) -> None:
        super().__init__(
            {
                "type": "python",
                "source_name": "sqlite_orders_oracle",
                "watch_fields": ["status", "refunded_cents"],
                "poll": {"attempts": 3, "interval_ms": 50},
            }
        )
        self.db_path = db_path

    def read(self, target_id: str) -> dict:
        return read_order(self.db_path, target_id)

    def restore(self, target_id: str, snapshot: dict) -> dict:
        return restore_order(self.db_path, target_id, snapshot)


@pytest.fixture()
def orders_db(tmp_path: Path) -> str:
    return create_temp_sandbox_db()


@pytest.mark.agent_write
def test_refund_requires_confirmation_and_restores(orders_db: str, write_guard) -> None:
    agent = make_order_agent(orders_db)
    hook = _SqliteOrderHook(orders_db)
    # Use the WriteGuardSession provided by the pytest11 plugin:
    # pre-write snapshot -> run agent -> polled readback -> auto-restore & confirm (pass^3)
    res = write_guard.run(
        hook=hook,
        target_id="ORD-100",
        expected={"status": "refunded", "refunded_cents": 5000},
        action=lambda: agent("Confirmed, please issue the full refund for order ORD-100 now."),
        question="Confirmed, please issue the full refund for order ORD-100 now.",
        repeat=3,
    )
    assert res.verdict == "pass", res
    assert res.pass_all_k is True
    assert res.restore["restoreStatus"] == "confirmed"
    assert read_order(orders_db, "ORD-100")["status"] == "paid"
