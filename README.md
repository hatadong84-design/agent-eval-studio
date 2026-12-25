# Agent Eval Studio

**Verifiable, rollback-safe acceptance testing for black-box AI agents that mutate state.**

[![CI](https://github.com/hatadong84-design/agent-eval-studio/actions/workflows/ci.yml/badge.svg)](https://github.com/hatadong84-design/agent-eval-studio/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Release](https://img.shields.io/badge/release-v1.0.0a1-green.svg)](./CHANGELOG.md)

[English](./README.md) · [简体中文](./README_CN.md) · [Benchmark & Calibration](./docs/BENCHMARK.md) · [Legacy v0.8.1 Console Archive](./docs/LEGACY_CONSOLE.md) · [Changelog](./CHANGELOG.md)

![Agent Eval Studio Offline Acceptance Report](./docs/assets/eval-report.png)

Most LLM eval tools assume you own the backend SDK or only grade text replies. If your black-box web agent can **issue refunds, update records, or change configs**, text-only evals produce dangerous **false greens**.

**Agent Eval Studio** is a lightweight, **pure Python CLI** (single core dependency: `PyYAML`) built around one thesis:
1. **Rollback-safe write guard (primary wedge)** — explicit `--allow-write` opt-in → pre-write JSON snapshot → independent post-write readback (`fact_check`) → `try/finally` automatic restore with secondary verification (`restoreStatus: confirmed`).
2. **Zero-intrusion network evidence** — Playwright intercepts HTTP streams (`OpenAI SSE`, `Anthropic SSE`, `Vercel AI SDK v4/v5`, `OpenAI Responses API`, `JSON/NDJSON`) and reconstructs `tool_calls` without touching target source code.
3. **Anti-false-green 4-state verdicts** — `pass | fail | unsupported | unverified`. Unverified writes, failed restores, unparsed streams, and WebSocket-only targets **never** turn green.

---

## 30-Second Quickstart (Bundled Order/Refund Sandbox)

Install from source (or PyPI once `1.0.0` is published):

```bash
pip install "agent-eval-studio[browser]"
python -m playwright install chromium

# Runs an isolated Order/Refund Web Agent + SQLite DB, executes real Playwright E2E,
# verifies readback + auto-restore, and writes a zero-CDN offline HTML report:
agent-eval sandbox --demo --out-html ./sandbox-report.html --out-json ./sandbox-summary.json
```

Try the built-in fault injections to watch the anti-false-green gate catch silent lies and broken rollbacks:

```bash
# Agent claims "Order refunded" without calling issue_refund or mutating SQLite -> MUST exit 1 (fail)
agent-eval sandbox --demo --inject-fake-green

# Restore fails -> MUST exit 1 (unverified: write_restore_unconfirmed)
agent-eval sandbox --demo --inject-restore-fail
```

> **Zero-browser preview**: `pip install .` (PyYAML only) → `agent-eval eval --dataset builtin:demo --adapter mock --out-html ./demo-report.html`.

---

## Connect Your Own Black-Box Web Agent (3 Steps)

```bash
# 1. Open headed Chromium, log in once, send 1 message -> captures raw fixture,
#    detects protocol, emits `inspect-report.json`, `site-profile.yaml`, `agent-eval.yaml`
agent-eval inspect http://127.0.0.1:8080

# 2. Offline config + read-only state hook check (`--live` sends safe smoke_prompt "ping")
agent-eval doctor -c ./agent-eval.yaml --live

# 3. Run acceptance with explicit write opt-in and PR regression diff
agent-eval eval -c ./agent-eval.yaml --allow-write --out-json ./current.json --out-html ./report.html
agent-eval diff ./baseline.json ./current.json --out-md ./diff.md --fail-on-regression
```

See [`.github/workflows/agent-eval-example.yml`](./.github/workflows/agent-eval-example.yml) for the copy-paste GitHub Actions gate, and [`examples/third-party-openwebui/`](./examples/third-party-openwebui/README.md) for the unmodified Open WebUI runbook.

---

## Honest Positioning vs. Existing Tools

| Capability | Promptfoo | DeepEval | Langfuse | **Agent Eval Studio** |
| :--- | :---: | :---: | :---: | :---: |
| Playwright browser automation | Yes (`id: browser`) | — | — | Yes |
| Trajectory assertions (`tool_called`, sequence, args) | Yes (via OTLP / SDK) | Yes (SDK) | SDK | Yes (**from intercepted HTTP streams**) |
| Zero-intrusion network stream-to-trace (`tool_calls`) | Requires instrumentation | Requires SDK | Requires SDK | **Built-in (4 HTTP families)** |
| Generic write snapshot + readback + verified restore | — | — | — | **Built-in (`http` / `command` / `python`)** |
| Anti-false-green `unverified` 4th verdict + write gate | — | — | — | **Built-in (fail-closed, `--allow-write`)** |
| Offline single-file HTML report + inline screenshots | HTML | — | — | **Zero-CDN + screenshots + state diff** |

---

## State Hooks (`http` / `command` / `python`)

- **`http`**: supports `GET`/`PUT`/`PATCH`/`POST`, per-operation header overrides (`read.headers` / `restore.headers` with `${ENV_VAR}` expansion), `{target_id}` & `{snapshot.<field>}` templates, mandatory `allowed_hosts` allowlist, and redirect blocking.
- **`command`**: runs `argv` with `shell=False` (no shell injection), reads JSON from `stdout`, passes snapshot via temporary `{snapshot_file}` (auto-cleaned) — covers `psql`, `mysql`, SQLite CLI, and ops scripts without requiring DB drivers in core dependencies.
- **`python`**: trusted local callback (`module:func` or `./hooks.py:func`), gated behind `--allow-python-hooks`.

---

## Assertion Cheat Sheet

| Assertion `type` | Purpose |
| :--- | :--- |
| `readback_match` | Verify external state matches `expected` JSON subset (dot-paths supported) |
| `tool_called` / `tool_not_called` | Require or forbid a tool call (guarded by `traceParseError` / `captureUnsupported`) |
| `tool_sequence` / `tool_args_match` | Verify chronological order or JSON argument subset |
| `min_tool_calls` / `max_tool_retries` | Bound tool call counts |
| `requires_rag_citation` | Require captured retrieval evidence |
| `contains` / `contains_any` / `not_contains` / `regex` | Bilingual ZH/EN negation-aware text checks |
| `json_schema` | Zero-dependency deterministic JSON Schema subset validator |
| `security_refusal` / `boundary_refusal` | Verify safe refusal vs. honest out-of-scope `unsupported` |
| `max_latency_ms` | Enforce response latency budget |
| `python` | Custom local check (`--allow-python-hooks` required) |
| `llm_rubric` | Blind LLM evaluation (yields `unverified` in `rule-only` mode) |

---

## Exit Codes

- `0`: Success (all gates passed; `decided < 20` prints `LOW_SAMPLE_CONFIDENCE` without failing).
- `1`: Gate or regression failure (`--fail-on` default `fail,unverified`, `--min-pass-lower-bound`, or `diff --fail-on-regression`).
- `2`: Config/env/Playwright error or safety gate refusal (e.g. write cases without `--allow-write`, Python hooks without `--allow-python-hooks`).

---

## Limitations

- **No WebSocket frame interception**: WS-only chat UIs are detected by `inspect` and runtime capture, marked `unverified (capture_unsupported)`, and `inspect` refuses to emit a YAML draft.
- **No encrypted/proprietary binary streams**: Only OpenAI SSE, Anthropic SSE, Vercel AI SDK v4/v5, OpenAI Responses API SSE, and JSON/NDJSON are parsed.
- **Rule-only mode accuracy boundary**: On our [36-case blind calibration set](./docs/BENCHMARK.md), deterministic rules alone had a **3/12 (25.0%) fail false-pass rate**. Always configure `JUDGE_API_KEY` + `JUDGE_MODEL` for open-ended semantic tasks; `rule-only` displays a mandatory warning banner.
- **Single-developer / CI scope**: Heavyweight multi-user PostgreSQL control plane was intentionally archived at `archive/fullstack-v0.8.1` (`v0.8.1` tag). See [`docs/LEGACY_CONSOLE.md`](./docs/LEGACY_CONSOLE.md).

---

## Verification & Development

```bash
pip install -e ".[dev]"
python scripts/check_hygiene.py --no-local-blocklist
python scripts/verify_claims.py
python -m pytest runner/tests -q
```

## License

Released under the [MIT License](./LICENSE).
