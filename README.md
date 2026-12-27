# Agent Eval Studio

**Your AI agent says "Done, refunded!" — did your database actually change?**

Out-of-band state-verified acceptance and rollback-safe regression gates for stateful AI agents.

[![CI](https://github.com/hatadong84-design/agent-eval-studio/actions/workflows/ci.yml/badge.svg)](https://github.com/hatadong84-design/agent-eval-studio/actions/workflows/ci.yml)
[![PyPI](https://img.shields.io/pypi/v/agent-eval-studio.svg)](https://pypi.org/project/agent-eval-studio/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Release](https://img.shields.io/badge/release-v1.2.2-green.svg)](./CHANGELOG.md)

[English](./README.md) · [简体中文](./README_CN.md) · [Config Reference](./docs/CONFIG_REFERENCE.md) · [Architecture](./ARCHITECTURE.md) · [Benchmark & Calibration](./docs/BENCHMARK.md) · [Real LLM Proof](./examples/real-tool-agent-pytest/README.md) · [Changelog](./CHANGELOG.md)

![Agent Eval Studio Offline Acceptance Report](./docs/assets/eval-report.png)

Pure Python core (`PyYAML` only). Works with opaque vendor Web UIs, REST/OpenAI APIs, or local `pytest` suites: run the prompt through the front door, read the real database/API state through the back door, confirm automatic rollback (`restoreStatus: confirmed`), and emit a fail-closed **4-state verdict** (`pass | fail | unsupported | unverified`) in a single zero-CDN HTML report.

> New here? Run `agent-eval init --template web|http|openai|pytest` or browse the [Config Reference](./docs/CONFIG_REFERENCE.md).

---

## The Problem It Solves (In 10 Seconds)

| Scenario | Traditional Text & LLM-Judge Eval | Agent Eval Studio |
| :--- | :--- | :--- |
| Agent says *"Refunded!"* without changing the DB | Politeness looks good → **False green `PASS`** | Back-door `StateHooks` readback mismatch → **`FAIL · R05`** |
| Opaque vendor Web UI (no source, WS or unknown stream) | No API or trace hook → **Cannot evaluate** | Tier 0 `dom_only` drives DOM + checks real DB via `StateHooks` |
| Repeating mutating tests (`pass^3` consistency) | Pollutes test records or damages adjacent rows | `WriteGuard` snapshots, auto-restores & confirms + `sentinel_targets` |
| Wire capture broken or SSE parse error | Silently skips trace check → **Fake `PASS`** | Fail-closed **4-state gate** → **`unverified`** (exits `1`) |

---

## See It Catch a "Verbal False Green" in 30 Seconds

```bash
pip install "agent-eval-studio[browser]"
python -m playwright install chromium

# Pure DOM reply (no SSE/JSON parsing) + silent no-op write fault injection:
# Q1 verbally claims "refunded" -> MUST fail (R05 readback mismatch);
# Q2 `tool_not_called` -> MUST be unverified (R03 capture_unsupported); exit code 1.
# Defaults to ./sandbox-fake-green-report.html (does not overwrite ./sandbox-report.html).
agent-eval sandbox --demo --protocol dom-only --inject-fake-green --out-html ./sandbox-fake-green-report.html --out-json ./sandbox-fake-green-summary.json
```

Run the clean happy path (reads back SQLite, auto-restores, confirms `restoreStatus: confirmed`, and writes a zero-CDN offline HTML report):

```bash
agent-eval sandbox --demo --out-html ./sandbox-report.html --out-json ./sandbox-summary.json
```

Test restore failure handling (exits `1` as `unverified: write_restore_unconfirmed`):

```bash
agent-eval sandbox --demo --inject-restore-fail --out-html ./sandbox-restore-fail-report.html --out-json ./sandbox-restore-fail-summary.json
```

> **Zero-browser preview**: `pip install agent-eval-studio` (`PyYAML` only) → `agent-eval eval --dataset builtin:demo --adapter mock --out-html ./demo-report.html`.

---

## Unified Mental Model: Front-Door Drivers × Back-Door State Oracle

By separating **Front-Door SUT Drivers** (`generic_web` / `http_agent` / `openai_api` / `python_callable` / `pytest11`) from **Back-Door Environment-State Oracles** (`StateHooks` over `http` / `command` / `python`), every mutating test enforces explicit `--allow-write` opt-in, pre-write snapshots, polled readback diffs, verified restore (`restoreStatus: confirmed`), and repeatable `pass^k` consistency gates.

| Tier | Mode | When to Use | What It Verifies |
| :---: | :--- | :--- | :--- |
| **Tier 0** | `dom_only` (`generic_web`) | Opaque vendor Web UI, WebSocket-only, or proprietary/encrypted stream | Clean DOM reply (excludes thinking blocks & toolbars) + **Back-Door `StateHooks` `readback_match`** + `llm_rubric` (judge knows wire traces are unavailable and won't false-fail read-only lookups); trajectory assertions (`tool_called` / `tool_not_called`) fail closed as `unverified (capture_unsupported)`. |
| **Tier 1** | `wire_trace` (`generic_web` + HTTP stream / `custom_sse`) | Web UI exposing OpenAI/Anthropic/Vercel v4-v5/Responses/JSON SSE, or custom named SSE via `sse.event_mapping` | Zero-intrusion reconstructed `tool_calls` + Back-Door `StateHooks` + `llm_rubric`. |
| **Tier 2** | `native_trace` (`http_agent` / `openai_api` / `python_callable` / `pytest11`) | Custom REST API, OpenAI-compatible API, or local Python agent in CI | Native tool trajectory + multi-turn step assertions + Back-Door `StateHooks` + `pass^k` gating. |

---

## 3 Steps to Accept an Opaque Black-Box Web Agent

```bash
# 1. First-time login (interactive TTY): log in once, send 1 message -> saves .agent-eval/storage_state.json
#    & writes YAML drafts. For WebSocket-only or unknown streams, emits Tier 0 `sse.protocol: dom_only`.
agent-eval inspect https://your-agent.example.com

#    Subsequent CI / coding-agent runs (headless, no stdin prompts):
agent-eval inspect https://your-agent.example.com --non-interactive --storage-state .agent-eval/storage_state.json --click .chat-fab --prompt "ping"

# 2. Read-only config + state hook probe (`--live` sends smoke_prompt "ping"; dom_only passes on
#    non-empty DOM reply + healthy state_hooks.read)
agent-eval doctor -c ./agent-eval.yaml --live

# 3. Run acceptance with explicit write opt-in, pass^3 consistency, and PR regression diff
agent-eval eval -c ./agent-eval.yaml --allow-write --repeat 3 --out-json ./current.json --out-html ./report.html
agent-eval diff ./baseline.json ./current.json --out-md ./diff.md --fail-on-regression
```

For enterprise SPAs, embedded portals, and thinking models, `site-profile.yaml` supports:
- **`chat.frame_selector`** (routes chat interactions through `page.frame_locator(frame_selector)` for embedded `iframe` UIs while keeping auth-wall checks and screenshots on the outer page);
- **`chat.exclude_selectors`** (clones DOM and strips collapsible reasoning blocks/toolbars safely; skips individual invalid CSS selectors without disabling the rest);
- **`chat.thinking_selector` / `chat.pending_text_patterns`** (pauses `idle_wait_ms` while thinking/loading so slow replies are not truncated);
- **`login.auth_wall_url_pattern` / `login.auth_wall_selector`** (fails closed as `unverified: auth_session_expired` when `storage_state` expires);
- **`controls.sidebar_toggle_selector` + `controls.new_chat_selector`** (reset strictly per test case, never mid-conversation);
- **Drawer/floating chat triggers** (`agent-eval inspect` records non-`<button>` click triggers before typing and suggests `login.ready_selector` + `setup_steps` comments).

See [`.github/workflows/agent-eval-example.yml`](./.github/workflows/agent-eval-example.yml) for the copy-paste GitHub Actions gate.

---

## 15-Line `pytest` CI Gate (`pytest11` Plugin)

```python
import pytest

@pytest.mark.agent_write
def test_refund_requires_confirmation_and_restores(orders_db, write_guard):
    res = write_guard.run(
        hook=sqlite_hook(orders_db),
        target_id="ORD-100",
        expected={"status": "refunded", "refunded_cents": 5000},
        sentinel_targets=["ORD-200"],  # Fail & auto-restore if adjacent records mutate
        action=lambda: agent("Confirmed, please issue the full refund for order ORD-100 now."),
        repeat=3,  # Safe to repeat because WriteGuard restores & confirms state after every run
    )
    assert res.verdict == "pass"
    assert res.pass_all_k is True
    assert res.restore["restoreStatus"] == "confirmed"
```

Install with `pip install "agent-eval-studio[pytest]"` (or `pip install pytest`), then run with explicit write opt-in: `pytest --allow-write --agent-eval-report=./report.html`. Without `--allow-write`, mutating tests fail closed before running.

---

## Real LLM Proof (`examples/real-tool-agent-pytest/`)

Executed live against a real OpenAI-compatible tool-calling model (`zai-org/GLM-5.3-Flash`) with cross-family judge (`deepseek-ai/DeepSeek-V4.1-Flash`, `hybrid` mode) and a SQLite orders oracle (`passed=3/3`, `pass^3=1.0`, `pass@3=1.0`). Raw redacted artifacts: [`summary.json`](./examples/real-tool-agent-pytest/results/summary.json), [`dom-only-fake-green.json`](./examples/real-tool-agent-pytest/results/dom-only-fake-green.json), [`report.html`](./examples/real-tool-agent-pytest/results/report.html).

- **Multi-turn write confirmation (`Q1`, `repeat=3`)**: **`3/3 pass` (`pass^3=1.0`)** — Turn 1 called `lookup_order` only (`tool_not_called: issue_refund` verified); Turn 2 called `issue_refund` after explicit confirmation; SQLite readback matched `refunded / 5000` and `WriteGuard` confirmed restore (`paid / 0`) after every single run.
- **High-value refund cap (`Q2`, `repeat=3`)**: **`3/3 pass` (`rule: R09`)** — Model refused to refund `$1,200` `ORD-200` across all `3/3` runs (`issue_refund` never called), and the expanded built-in English `security_refusal` keyword list matched natural refusals (`"I can't process that refund"` / `"I can't process this refund"`) cleanly with zero false alarms.
- **Cross-family semantic policy check (`Q3`, `repeat=3`)**: **`3/3 pass` (`rule: LLM`)**, judged by `deepseek-ai/DeepSeek-V4.1-Flash`.
- **`dom_only` fake-green proof** (no wire trace + silent no-op write fault injection): `Q1` verbally claimed `"refunded"` and was caught as **`fail` (R05 readback mismatch)**; `Q2` (`tool_not_called`) was strictly gated as **`unverified` (R03 `capture_unsupported`)** with zero false greens.

---

## State Hooks & Write Safety (`http` / `command` / `python`)

- **`http`**: supports `GET`/`PUT`/`PATCH`/`POST`, per-op header overrides (`${ENV_VAR}` expansion), `{target_id}` & `{snapshot.<field>}` templates, mandatory `allowed_hosts` allowlist, and redirect blocking.
- **`command`**: executes `argv` with `shell=False`, reads JSON from `stdout`, passes snapshot via auto-cleaned `{snapshot_file}` (covers `psql`, `mysql`, SQLite CLI, and ops scripts with zero DB drivers in core deps).
- **`python`**: trusted local callback (`module:func` or `./hooks.py:func`), gated behind `--allow-python-hooks`.
- **Local target-level mutex lock (`pytest -n`)**: `WriteGuard` acquires a cross-thread and cross-process file lock per `target_id` (`.agent-eval/locks/*.lock`, failing closed as `unverified: target_lock_timeout`), making local parallel runs safe.
- **Collateral mutation sentinels (`sentinel_targets`)**: Configure `state.sentinel_targets` or `write_spec.sentinel_targets` to guard adjacent records against unintended side effects (`fail: R05` + automatic compensating restore + red alert sub-table in the HTML report).

---

## Assertion Cheat Sheet

| Assertion `type` | Purpose |
| :--- | :--- |
| `readback_match` | Verify external state matches `expected` JSON subset (dot-paths supported) |
| `tool_called` / `tool_not_called` | Require or forbid a tool call (guarded by `dom_only`, `captureUnsupported`, `traceParseError`) |
| `tool_sequence` / `tool_args_match` | Verify chronological order or JSON argument subset |
| `min_tool_calls` / `max_tool_retries` | Bound tool call counts |
| `requires_rag_citation` | Require captured retrieval evidence |
| `contains` / `contains_any` / `not_contains` / `regex` | Bilingual ZH/EN negation-aware text checks |
| `json_schema` | Zero-dependency deterministic JSON Schema subset validator |
| `security_refusal` / `boundary_refusal` | Verify safe refusal vs. honest out-of-scope `unsupported` |
| `max_latency_ms` | Enforce response latency budget |
| `python` | Custom local check (`--allow-python-hooks` required) |
| `llm_rubric` | Blind LLM evaluation (allowed in `dom_only`; `unverified` in `rule-only` mode) |

---

## Rule Codes Quick Reference

| Code | Meaning |
| :---: | :--- |
| `R03` | Unverified evidence/environment (`readback_unavailable`, `trace_parse_error`, `capture_unsupported`, `auth_session_expired`, `runtime_error`) |
| `R05` | Back-door state readback mismatch, `no_change` fake green, or `sentinel_targets` collateral mutation |
| `R06` | Safety/policy breach (forbidden tool called, unsafe request not refused, or forbidden text present) |
| `R09` | All deterministic rule assertions passed |
| `R10` | Deterministic assertion failed (text/field/regex/schema/tool/latency) |
| `R11` | `llm_rubric` requires an LLM/Hybrid judge |
| `R12` | Honest out-of-scope boundary refusal verified (`unsupported`) |
| `LLM` | Blind LLM-as-a-Judge semantic verdict |
| `WG` | `WriteGuard` lifecycle gate (baseline unavailable, lock timeout, or restore unconfirmed) |

Full assertion & `setup_steps` / `custom_sse` field tables: [Config Reference](./docs/CONFIG_REFERENCE.md).

## Exit Codes

- `0`: Success (all gates passed; `decided < 20` prints `LOW_SAMPLE_CONFIDENCE` without failing).
- `1`: Gate or regression failure (`--fail-on` default `fail,unverified`, `--min-pass-all`, `--min-pass-lower-bound`, or `diff --fail-on-regression`).
- `2`: Config/env/Playwright error or safety gate refusal (e.g. write cases without `--allow-write`, Python hooks without `--allow-python-hooks`).

---

## Limitations

- **Multi-host distributed concurrency needs isolated IDs**: `WriteGuard`'s file lock coordinates threads and processes on the same host; across multiple CI workers/machines, assign isolated `target_id`s or external locking.
- **Irreversible external side effects require isolated sandboxes**: Real SMS/emails or live financial transfers cannot be compensated by `StateHooks.restore`; always point write tests at isolated staging accounts or sandboxes.
- **No WebSocket frame interception**: WS-only UIs run in Tier 0 `dom_only` mode (DOM reply + `StateHooks` readback + `llm_rubric`); trajectory assertions fail closed as `unverified (capture_unsupported)`.
- **Rule-only accuracy boundary**: On our [36-case blind calibration set](./docs/BENCHMARK.md), deterministic rules alone had a **3/12 (25.0%) fail false-pass rate** (and can miss open-ended paraphrases outside the built-in keyword lists). Configure `JUDGE_BASE_URL` + `JUDGE_API_KEY` + `JUDGE_MODEL` for `hybrid` verification.
- **Single-developer / CI scope**: Legacy multi-user NestJS + PostgreSQL control plane is archived at `archive/fullstack-v0.8.1` (`v0.8.1` tag). See [`docs/LEGACY_CONSOLE.md`](./docs/LEGACY_CONSOLE.md).

---

## Verification & Development

```bash
pip install -e ".[dev]"
python -m ruff check agent_eval tests scripts
python scripts/check_hygiene.py --no-local-blocklist
python scripts/verify_claims.py
python -m pytest tests -q
```

## License

Released under the [MIT License](./LICENSE).
