# Architecture & Engineering Trade-offs

> **Agent Eval Studio** is a pure-Python, CLI-first **out-of-band state-verified acceptance and rollback-safe regression gate** (`PyYAML`-only core). The legacy NestJS + PostgreSQL + React 19 control plane is archived at `archive/fullstack-v0.8.1` (`v0.8.1` tag; see [`docs/LEGACY_CONSOLE.md`](./docs/LEGACY_CONSOLE.md)).

## Unified Architecture: Front-Door Drivers × Back-Door State Oracle

```mermaid
flowchart LR
  subgraph Contract["Executable Acceptance Contract (JSONL / pytest)"]
    D["Single-turn & Multi-turn cases\n+ step assertions + writeSpec"]
    S["Back-Door StateHooks\n(http / command / python)"]
  end

  subgraph FrontDoor["Front-Door SUT Driving Adapters"]
    F0["Tier 0 · dom_only\ngeneric_web clean DOM\n(WS / opaque / encrypted)"]
    F1["Tier 1 · wire_trace\ngeneric_web + HTTP SSE\n& declarative custom_sse"]
    F2["Tier 2 · native_trace\nhttp_agent / openai_api /\npython_callable / pytest11"]
  end

  subgraph Kernel["Write-Safe Verification Kernel"]
    WG["WriteGuard\n--allow-write fail-closed -> snapshot\n-> polled readback -> restore & verify"]
    JG["4-State Anti-False-Green Judge\npass | fail | unsupported | unverified"]
    PK["pass^k Consistency Gate\n+ fail-stop on restore failure"]
  end

  D --> FrontDoor --> WG
  S <--> WG
  WG --> JG --> PK --> R["Zero-CDN Offline HTML Report\n& PR Regression Diff Gate"]
```

## Core Package Layout (`agent_eval/`)

- `agent_eval/adapters/`: pluggable Front-Door drivers — `generic_web.py` (Playwright DOM + `frame_selector` iframe penetration + `exclude_selectors` + `thinking_selector`/`pending_text_patterns` + `auth_session_expired` + case-level `reset_conversation` + `setup_steps`), `http_agent.py` (custom REST JSON and SSE/`custom_sse` with `max_retries`), `openai_api.py` (OpenAI-compatible streaming/non-streaming with custom `${ENV_VAR}` `headers`, `temperature`, `tools`, `max_retries`, and multi-turn `invoke_turn`), `python_callable.py` (in-process or opt-in module loader), and `mock_demo.py`.
- `agent_eval/core/stream_parsers.py`: unified detector & parser for `openai_sse`, `named_sse` (Anthropic, Vercel v5, OpenAI Responses), `vercel_v4`, `json_ndjson`, `agent_eval_sse`, declarative `custom_sse` (`sse.event_mapping`), and `dom_only`.
- `agent_eval/core/state_hooks.py`: Back-Door state oracles (`HttpStateHook` with mandatory `allowed_hosts` & redirect blocking, `CommandStateHook` with `shell=False` & auto-cleaned `{snapshot_file}`, `PythonStateHook` gated behind `--allow-python-hooks`).
- `agent_eval/core/write_guard.py`: global fail-closed `--allow-write` gate, cross-thread/cross-process `target_lock` per `target_id`, pre-write snapshot & `sentinel_targets` collateral-mutation checks, `try/finally` compensating restore with retries and secondary readback confirmation (`restoreStatus: confirmed`), and `fail-stop` halting on unconfirmed restores.
- `agent_eval/core/http_retry.py`: shared pure-stdlib HTTP retry helper (`429/502/503/504` exponential backoff honoring `Retry-After`) reused by `llm_judge.py`, `openai_api.py`, and `http_agent.py`.
- `agent_eval/core/judge.py` & `llm_judge.py`: 4-state epistemic verdict engine (`pass | fail | unsupported | unverified`) with three-stage evaluation (hard assertions → soft refusal checks → `llm_rubric`), trajectory evidence guard, `<UNTRUSTED_AGENT_OUTPUT>` injection boundary, `turns` + `factCheck` context, and 429/5xx exponential backoff.
- `agent_eval/core/report_html.py` & `init_templates.py`: zero-CDN offline HTML report (State Diff table, multi-turn bubbles, tool-call timeline, safe inline markdown, EN/中文 toggle, runnable `.jsonl` case export) and starter project scaffolding (`web | http | openai | pytest`).
- `agent_eval/core/inspector.py` & `doctor.py`: interactive black-box site probing (event-listener + DOM Diff selector discovery, post-login `page.url` capture, Tier 0 `dom_only` degradation) and offline/`--live` health checks (including unresolved `${ENV_VAR}` detection).
- `agent_eval/core/quick_eval.py`, `diff_report.py`, `sdk.py`, `pytest_plugin.py`: batch orchestration with live progress and Ctrl+C checkpointing, `pass^k` aggregation, PR regression diffing, programmable `WriteGuardSession` (`auto | hybrid | llm | rule`), and auto-registered `pytest11` plugin (with `.env` loading and `--agent-eval-judge`).
- `agent_eval/sandbox/`: hermetic Order/Refund Web Agent + SQLite server supporting `openai-sse`, `vercel-v4`, `vercel-v5`, `json`, and `dom-only` with `--inject-fake-green` and `--inject-restore-fail`.

## Key Engineering Trade-offs

1. **Decoupled Front-Door Drivers vs. Back-Door State Oracles**: Evaluators often lack source-code access to vendor/low-code Web Agents while owning the underlying database or API. Verifying environment end-state (`fact_check.diff`) catches action execution hallucinations even when zero wire trace is available (`dom_only`).
2. **Observation Tiering (`dom_only` / `wire_trace` / `native_trace`)**: Rather than failing on WebSocket or proprietary SSE streams, Tier 0 degrades gracefully for `readback_match` and `llm_rubric` while keeping trajectory assertions strictly fail-closed (`unverified: capture_unsupported`) so missing evidence never turns green.
3. **Compensating Transactions Enabling Stateful `pass^k`**: Running `pass^k` on mutating tasks normally exhausts test data on run 1. Pairing `--repeat k` with `WriteGuard` pre-write snapshots, verified restore, and `fail-stop` makes repeated write consistency testing practical.
4. **4-State Verdicts (`unverified` Separate from `fail`)**: Distinguishes agent defects (`fail`) from evidence/environment gaps (`unverified`: `auth_session_expired`, `capture_unsupported`, `write_restore_unconfirmed`, `readback_unavailable`, `judge_parse_error`), while failing closed on release gates.
5. **Zero-CDN Single-File Deliverables & Derived Gates**: Offline HTML reports inline Base64 screenshots and escape untrusted agent outputs; `scripts/check_hygiene.py` and `scripts/verify_claims.py` verify sanitization and benchmark claim parity in CI.

## Measured Evidence References

- **Cross-family 36-case blind calibration & frozen 3×2 ablation**: see [`docs/BENCHMARK.md`](./docs/BENCHMARK.md) and [`docs/calibration-summary.json`](./docs/calibration-summary.json).
- **Real tool-calling LLM `pass^3` + `dom_only` fake-green proof**: see [`examples/real-tool-agent-pytest/README.md`](./examples/real-tool-agent-pytest/README.md) (`zai-org/GLM-5.3-Flash` × `deepseek-ai/DeepSeek-V4.1-Flash`).

## Known Architectural Boundaries

- `WriteGuardSession` supports `auto | hybrid | llm | rule` judging (and `pytest` forwards `--agent-eval-judge` and auto-loads `.env`).
- Local target-level locking uses `.agent-eval/locks/*.lock` (cross-thread and cross-process on one host); multi-host distributed workers should still use isolated target IDs.
- Irreversible real-world side effects must run in isolated sandboxes or dry-run accounts.
