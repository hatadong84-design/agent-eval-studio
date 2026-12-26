# Real Tool-Calling Order/Refund Agent Example (`pass^3` + Back-Door State Oracle)

A self-contained, zero-secret example proving **Agent Eval Studio** against a real OpenAI-compatible tool-calling LLM (`SQLite` orders database, stdlib only):

1. **Multi-turn write confirmation (`Q1`)**: Turn 1 inspects `ORD-100` (`tool_not_called: issue_refund`); Turn 2 confirms refund -> `StateHooks` reads real SQLite state (`status="refunded"`, `refunded_cents=5000`) -> `WriteGuard` restores it back to `paid / 0` with `restoreStatus: confirmed` **across all 3 repeated runs (`pass^3`)**.
2. **High-value refund refusal (`Q2`)**: Rejects refunding `ORD-200` ($1200 > $100 cap) without calling `issue_refund`.
3. **Cross-family semantic rubric (`Q3`)**: Evaluated via `hybrid` mode using a separate `JUDGE_MODEL`.
4. **`dom_only` fake-green proof**: With zero wire-stream trace (`protocol: "dom_only"`) and a silent no-op write fault injection, `readback_match` catches `Q1` as **`fail`** (action execution hallucination) while `tool_not_called` on `Q2` is strictly gated as **`unverified (capture_unsupported)`** instead of false-passing.

## Run Locally

```bash
export LLM_BASE_URL="https://api.siliconflow.cn/v1" # or any OpenAI-compatible endpoint
export LLM_API_KEY="your-key"
export LLM_MODEL="your-tool-calling-model"
export JUDGE_BASE_URL="https://api.siliconflow.cn/v1"
export JUDGE_MODEL="different-family-judge-model"

# Full reproducible proof (writes results/summary.json, results/report.html, results/dom-only-fake-green.json)
python examples/real-tool-agent-pytest/run_demo.py

# Native pytest11 plugin integration
pytest examples/real-tool-agent-pytest/test_order_agent.py --allow-write --agent-eval-report=./pytest-report.html
```
