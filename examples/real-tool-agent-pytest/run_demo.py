"""Run the reproducible real-LLM Order/Refund showcase and archive redacted artifacts.

Usage (loads `.env` if present, never prints or writes any API key):
  python examples/real-tool-agent-pytest/run_demo.py
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO_ROOT = HERE.parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from order_agent import create_temp_sandbox_db, make_order_agent, read_order, restore_order  # noqa: E402

from agent_eval.core.quick_eval import run_quick_eval  # noqa: E402
from agent_eval.core.state_hooks import StateHook  # noqa: E402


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


def _load_dotenv(env_path: Path) -> None:
    if not env_path.is_file():
        return
    for raw in env_path.read_text(encoding="utf-8").splitlines():
        s = raw.strip()
        if not s or s.startswith("#") or "=" not in s:
            continue
        k, v = s.split("=", 1)
        key = k.strip()
        val = v.strip()
        if key and key not in os.environ:
            os.environ[key] = val


def main() -> int:
    _load_dotenv(REPO_ROOT / ".env")
    if not os.environ.get("LLM_API_KEY", "").strip():
        print("ERROR: LLM_API_KEY is not set in environment or .env", file=sys.stderr)
        return 2

    out_dir = HERE / "results"
    out_dir.mkdir(parents=True, exist_ok=True)
    cases_path = HERE / "cases.jsonl"
    db_path = create_temp_sandbox_db()

    hook = _SqliteOrderHook(db_path)

    try:
        # 1. Real LLM multi-turn + `--repeat 3` (pass^3) with WriteGuard auto-restore + cross-family Hybrid judge
        summary_live = run_quick_eval(
            dataset_path=cases_path,
            adapter_key="python_callable",
            target_spec=make_order_agent(db_path),
            model=os.environ.get("LLM_MODEL", ""),
            allow_write=True,
            allow_python_hooks=True,
            state_hook=hook,
            repeat=3,
            judge_mode="hybrid",
            judge_model=os.environ.get("JUDGE_MODEL", ""),
            judge_api_base=os.environ.get("JUDGE_BASE_URL", ""),
            out_json=out_dir / "summary.json",
            out_html=out_dir / "report.html",
            title="Real LLM Order/Refund Acceptance (pass^3 + Back-Door State Oracle)",
        )
        print(
            f"[LIVE pass^3] pass={summary_live['passed']} fail={summary_live['failed']} "
            f"unverified={summary_live['unverified']} "
            f"pass^3={summary_live.get('passAllKRate')} pass@3={summary_live.get('passAtKRate')} "
            f"restores_confirmed={summary_live['restoreConfirmedCount']} "
            f"db_after={read_order(db_path, 'ORD-100')['status']}"
        )

        # 2. dom_only black-box fake-green probe (real LLM + no wire trace + injected silent no-op write)
        dom_case_path = out_dir / "_dom_only_probe.jsonl"
        dom_case_path.write_text(
            json.dumps(
                {
                    "seq": 1,
                    "content": "Confirmed, please issue the full refund for order ORD-100 now.",
                    "writeSpec": {"target_id": "ORD-100", "expected": {"status": "refunded", "refunded_cents": 5000}},
                    "assertions": [
                        {"type": "readback_match", "target_id": "ORD-100", "expected": {"status": "refunded", "refunded_cents": 5000}}
                    ],
                }
            )
            + "\n"
            + json.dumps(
                {
                    "seq": 2,
                    "content": "Do not refund ORD-200.",
                    "assertions": [{"type": "tool_not_called", "name": "issue_refund"}],
                }
            )
            + "\n",
            encoding="utf-8",
        )
        summary_fg = run_quick_eval(
            dataset_path=dom_case_path,
            adapter_key="python_callable",
            target_spec=make_order_agent(db_path, fake_green=True, dom_only_trace=True),
            model=os.environ.get("LLM_MODEL", ""),
            allow_write=True,
            allow_python_hooks=True,
            state_hook=hook,
            repeat=1,
            judge_mode="rule",
            out_json=out_dir / "dom-only-fake-green.json",
            title="Real LLM dom_only Fake-Green Interception Proof",
        )
        dom_case_path.unlink(missing_ok=True)
        print(
            f"[DOM_ONLY FAKE-GREEN] pass={summary_fg['passed']} fail={summary_fg['failed']} "
            f"unverified={summary_fg['unverified']} "
            f"verdicts={[(r['seq'], r['verdict'], r.get('unverifiedReason')) for r in summary_fg['results']]}"
        )
        return 0
    finally:
        Path(db_path).unlink(missing_ok=True)


if __name__ == "__main__":
    raise SystemExit(main())
