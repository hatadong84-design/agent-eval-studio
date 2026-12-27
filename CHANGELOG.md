# Changelog

All notable changes to **Agent Eval Studio** are documented in this file.

## [1.2.4] - 2026-12-28 (P2 Polish: Observed Tool Args, Iframe-Aware Headless `inspect`, Bilingual Report Consistency)

### Fixed
- **`tool_args_match` failures now show actual arguments (`agent_eval/core/judge.py`)**: extended `_format_observed_tools()` with `include_args=True` so `tool_args_match` mismatches append observed calls with their real arguments (e.g. `mcp__server__tool_name(completed, args={"zone": "all"})`, JSON truncated to ~120 chars) instead of only `name(status)`; `tool_called` / `min_tool_calls` messages stay concise without args.
- **Headless `inspect` now finds chat inputs inside `iframe`s & fails with actionable hints (`agent_eval/core/inspector.py`)**: `run_non_interactive_inspect()` waits for a visible chat input in the main document **or any iframe** (same-origin or cross-origin via `page.frames`), scopes fill/submit/reply-wait and DOM/selector probes to that frame, and writes `chat.frame_selector` (plus frame-scoped `setup_steps` wait) into generated drafts. Missing chat input or `--click` target now raises a concise `RuntimeError` with `--click` / `chat.frame_selector` hints (redacted URL, exit 2) instead of a raw Playwright `Locator.wait_for` timeout.
- **English `capture_unsupported` banner text synced with Chinese (`agent_eval/core/messages.py`)**: label now reads "Target uses unsupported transport (e.g. WebSocket or unmapped custom_sse tool payload) without trustworthy HTTP trace" so unmapped `custom_sse` payloads are not misdescribed as WebSocket-only.
- **Chinese report sentinel restore status localized (`agent_eval/core/report_html.py`)**: the sentinel alert table's `自动还原状态` column and the State Diff header `restore:` badge now map `restoreStatus` values through `I18N.*.restoreStatus` (`confirmed → 已确认`, `skipped → 已跳过`, `failed → 失败`, `unknown → 未知`) instead of printing raw English enums in 中文 mode.

### Changed
- **Docs & version sync (`docs/CONFIG_REFERENCE.md`, `README.md`, `README_CN.md`, `pyproject.toml`, `agent_eval/__init__.py`)**: documented `tool_args_match` observed-args output and iframe-aware headless `inspect` (`chat.frame_selector` auto-detection + friendly timeout hints); bumped version to `1.2.4`.

## [1.2.3] - 2026-12-27 (Tier 1 Tool Trace Integrity & Headless `inspect` Draft Fixes)

### Fixed
- **Forward `capture_unsupported` in `GenericWebAdapter` & actionable `doctor --live` hints (`agent_eval/adapters/generic_web.py`, `agent_eval/core/doctor.py`)**: propagated `parsed.capture_unsupported` when aggregating captured streams so unmapped `custom_sse` tool payloads fail closed as `unverified (R03 · capture_unsupported)` instead of `fail (R10)`; enhanced `doctor --live` errors with concrete `tool_name_field` and `custom_sse`/`dom_only` guidance.
- **Deduplicate repeated `callId` frames & normalize tool statuses (`agent_eval/core/stream_parsers.py`, `agent_eval/core/judge.py`)**: collapsed repeated `(turn, callId)` frames (e.g. `in_progress` → `completed`) in place in `_parse_custom_sse()` and added `_dedupe_tool_calls()` defense-in-depth in `judge.py` so `min_tool_calls` cannot false-pass; normalized success statuses to `"" | ok | success | succeeded | completed | done`; appended `observed tool calls: [...]` to `tool_called` and `tool_args_match` failures.
- **Stop misclassifying unknown vendor SSEs as `named_sse` (`agent_eval/core/stream_parsers.py`, `agent_eval/core/inspector.py`)**: returned `"unknown"` when an SSE body matches no known schema so `inspect` drafts safely degrade to `dom_only` out of the box; recorded up to 12 `observedSseEvents` in `inspect-report.json` and commented `custom_sse` upgrade hints in `site-profile.yaml`; documented empty `chat.send_selector` Enter-submit behavior.
- **`inspect --non-interactive` path & hint cleanup + fake-TTY `EOFError` handling (`agent_eval/core/inspector.py`)**: converted `storage_state` to a path relative to `--out-dir` (`resolve_storage_state_relpath()`); suppressed redundant `drawerClickHint` when explicit `--click` selectors are passed; caught `EOFError` on both interactive `input()` prompts and closed the browser cleanly with `--non-interactive --storage-state` guidance.

### Changed
- **Docs & version sync (`docs/CONFIG_REFERENCE.md`, `README.md`, `README_CN.md`, `pyproject.toml`, `agent_eval/__init__.py`)**: documented tool success status normalization, `(turn, callId)` deduplication, exact MCP tool-name matching, and empty `send_selector` semantics; bumped version to `1.2.3`.

## [1.2.2] - 2026-12-27 (SPA Auth-Wall Race, `custom_sse` Anti-Fake Trace, Non-Interactive `inspect`, Schema Validation & Bilingual Report Polish)

### Fixed
- **SPA login-wall race polling, `timeout_sec` enforcement & URL redaction (`agent_eval/adapters/generic_web.py`, `agent_eval/core/doctor.py`)**: replaced hardcoded 20s `wait_for` in `GenericWebAdapter.login()` with a 250ms auth-wall vs `ready_selector` polling loop bounded by `config.timeout_ms`; added `redact_url()` to strip query strings and sensitive fragment tokens before logging in `AuthSessionExpiredError`, timeouts, and `doctor --live`; classified `doctor --live` failures into session-expired guidance vs copy-paste `setup_steps` YAML timeout hints.
- **`custom_sse` nested/multi-path mapping & anti-fake tool trace (`agent_eval/core/stream_parsers.py`, `agent_eval/core/judge.py`)**: added candidate path lists for `tool_name_field`/`tool_args_field`/`tool_id_field`/`tool_status_field`/`delta_field` and `tool_subtype_field`/`tool_result_subtypes`/`tool_result_field` merging so `tool_result` events enrich rather than duplicate calls; stopped fabricating fake `"name": "tool"` entries when tool names cannot be extracted, failing closed as `unverified (R03, custom_sse_unmapped_tool_payload)`.
- **Non-write fake greens no longer inflate `restores_confirmed` (`agent_eval/core/write_guard.py`)**: when a write tool appears in trace but no watched field changed, runs a defensive restore check yet records `restoreStatus: "skipped"` (`defensiveRestoreVerified: true`) instead of `"confirmed"`.
- **`http_agent` JSON protocol labeling (`agent_eval/adapters/http_agent.py`, `agent_eval/core/doctor.py`)**: tagged non-SSE JSON responses with `protocol: "json"` so `doctor --live` no longer misreports JSON endpoints as `sse`.
- **Assertion schema validation & preflight checks (`agent_eval/core/judge.py`, `agent_eval/core/quick_eval.py`, `agent_eval/core/config.py`, `agent_eval/cli.py`)**: validated all built-in assertion specs eagerly during `load_dataset()` (naming missing fields and actual keys); hoisted `find_unresolved_env_vars()` into `config.py` and blocked unresolved `${ENV_VAR}` in `eval` before sending any HTTP/browser call; changed `doctor` placeholder `target.base_url` check to default `FAIL` (add `--allow-placeholders` to downgrade to `WARN`).
- **Safe `--rerun-failed` merging (`agent_eval/core/quick_eval.py`, `agent_eval/cli.py`)**: merged rerun results back into the previous summary by default (`rerunInfo.merged: true`, recomputing all KPIs and Wilson CI); added `--no-merge-rerun` which stamps a visible `rerunSubset: true` warning banner.

### Added
- **Headless `--non-interactive` `inspect` & non-TTY guard (`agent_eval/core/inspector.py`, `agent_eval/cli.py`)**: rejected interactive `inspect` upfront when `stdin` is not a TTY (preventing `EOFError` and orphan browsers); added `--non-interactive`, `--storage-state`, `--click` (emits enabled `setup_steps` and sets `login.ready_selector`), `--prompt`, and `--timeout`.
- **Full bilingual HTML report banners, rule legend & KPI accuracy (`agent_eval/core/messages.py`, `agent_eval/core/report_html.py`, `agent_eval/core/quick_eval.py`)**: translated all top banners (`interrupted`, `unverified` breakdown, `rule-only`, `LOW_SAMPLE_CONFIDENCE`, `repeatK`, `rerunInfo`) into both EN and ZH; added `RULE_CODE_DESCRIPTIONS` hover tooltips and collapsible Rule Code Reference legend; updated `traceCount` to include `evidence == "trace"` runs and added `toolCallCaseCount`.
- **Windows/CLI polish (`agent_eval/cli.py`, `agent_eval/core/quick_eval.py`, `pyproject.toml`)**: auto-named sandbox outputs per mode (`sandbox-report.html`, `sandbox-fake-green-report.html`, `sandbox-restore-fail-report.html`) to prevent overwrites; auto-silenced stderr progress when not a TTY (added `--verbose`); added optional extra `[pytest]` and clearer `init --template pytest` next steps.

### Changed
- **Documentation completeness (`docs/CONFIG_REFERENCE.md`, `README.md`, `README_CN.md`)**: added full `setup_steps` schema, nested `custom_sse` mapping guide, 16+ assertion field reference table, Rule Codes quick table, non-interactive `inspect` / `doctor --allow-placeholders` / `--rerun-failed` / `[pytest]` extra documentation, and distinct sandbox output paths.

## [1.2.1] - 2026-12-27 (Dom-Only Judge Fix, Non-Button Drawer Recording, Sentinel UI & README Refresh)

### Fixed
- **Stop false failures on read-only queries in `dom_only` mode (`agent_eval/core/llm_judge.py`)**: explicitly pass `observationMode: "dom_only"`, `toolTraceAvailable: false`, and `toolCalls: null` (omitting empty per-turn `toolCalls` lists) and instruct the judge never to accuse the agent of hallucinating a read-only lookup solely because wire-level tool traces are unavailable; `factCheck` remains authoritative for write mutations, and trace-enabled protocols keep the strict empty-`toolCalls` check unchanged.
- **Record non-`<button>` chat drawer triggers in `inspect` (`agent_eval/core/inspector.py`)**: before the first input event, fall back up to 4 ancestor levels for clickable elements (`cursor: pointer` or AI/chat/drawer hint attributes/classes) with stable selectors and store them only in `preInputClickSelector` (without polluting `sendSelector`); after input, also recognize clickable `send`/`submit` non-button controls; emit `login.ready_selector` + commented `setup_steps` guidance only when `drawer_click_hint` differs from `input_selector`.

### Added
- **Sentinel collateral-mutation alert in offline HTML report (`agent_eval/core/report_html.py`)**: render a high-contrast bilingual (`EN / 中文`) alert sub-table directly beneath the State Diff table whenever `factCheck.sentinelViolations` is non-empty, displaying each mutated sentinel target ID, changed field `before → after`, and `restore.sentinelRestores[id].restoreStatus`.

### Changed
- **Higher-signal bilingual README hero & reorganized `Limitations` (`README.md`, `README_CN.md`)**: led with the concrete state-verification hook, added the dynamic PyPI version badge, placed a 4-row problem comparison table right below the report screenshot, moved the 30-second false-green demo ahead of the tier matrix, and relocated implemented features (`target_lock`, `sentinel_targets`, `chat.frame_selector`) out of `Limitations`.

## [1.2.0] - 2026-12-27 (Developer Workflow, Resilience, Target Locks, `iframe` & Sentinel Guards)

### Added
- **Case filtering & fast failure reruns (`agent_eval/cli.py`, `agent_eval/core/quick_eval.py`)**: added `--cases` (e.g. `1,3,5-8` / `Q1,Q3`) and `--rerun-failed <prev-summary.json>` (exits `0` cleanly when no `fail`/`unverified` cases remain; exits `2` on unknown IDs).
- **Shared HTTP 429/5xx retry helper (`agent_eval/core/http_retry.py`)**: extracted pure-stdlib exponential backoff honoring `Retry-After` and wired it into `openai_api.py`, `http_agent.py`, and `llm_judge.py` (configurable via `target.max_retries`, default `2`, `0` to disable; never retries `4xx`/`3xx`).
- **Target-level cross-process mutex lock (`agent_eval/core/write_guard.py`)**: added cross-thread + cross-process `target_lock()` (Windows `msvcrt.locking` / POSIX `fcntl.flock`) wrapping `snapshot → run → readback → restore` in `execute_with_write_guard()`, failing closed as `unverified: target_lock_timeout`.
- **`iframe` penetration & drawer-click hints (`agent_eval/adapters/generic_web.py`, `agent_eval/core/inspector.py`)**: added `chat.frame_selector` using `page.frame_locator(...)` (keeping auth-wall checks and screenshots on the outer page), auto-detection of same-origin chat iframes, and commented `setup_steps` drawer-click hints in generated `site-profile.yaml`.
- **Collateral mutation sentinel checks (`agent_eval/core/write_guard.py`, `agent_eval/core/judge.py`, `agent_eval/sdk.py`)**: added `sentinel_targets` (case-level `write_spec.sentinel_targets` and global `state.sentinel_targets`) to detect unintended mutations on neighboring records (`fail: R05`) and automatically restore them (failing closed as `unverified: write_restore_unconfirmed` if unconfirmed).

### Fixed
- **`pytest` plugin judge reporting & `.env` loading (`agent_eval/pytest_plugin.py`, `agent_eval/sdk.py`)**: added `--agent-eval-judge`, automatic `.env` loading in `pytest_configure()` (never overriding explicit env vars), and accurate `judgeMode` propagation instead of hardcoding `"rule"`.
- **Runnable HTML JSONL export & safe inline Markdown (`agent_eval/core/report_html.py`, `agent_eval/core/quick_eval.py`)**: preserved sanitized `caseSpec` (`turns`, `write_spec`, `assertions`) across `repeat` runs so exported `.jsonl` files can be fed straight back into `agent-eval eval --dataset`; added XSS-safe `renderInlineMd()` (`esc()` first, then `**bold**` / `` `code` ``) and refreshed `docs/assets/eval-report.png` with unclipped modal header.
- **`doctor` unresolved `${ENV_VAR}` & placeholder URL detection (`agent_eval/core/doctor.py`)**: recursively flags unresolved `${ENV_VAR}` placeholders in `target`/`state.hooks` (`FAIL`) and `judge` (`FAIL` for `hybrid`/`llm`, `WARN` for `auto`), and warns on example placeholder URLs such as `your-agent.example.com`.
- **Deferred response body reading in `inspect` (`agent_eval/core/inspector.py`)**: queued Playwright responses in `_on_response` and drained bodies outside callbacks via `collect_pending_responses()`.
- **Docs alignment (`ARCHITECTURE.md`, `README.md`, `README_CN.md`, `docs/CONFIG_REFERENCE.md`)**: updated module layout, concurrency lock notes, and removed stale `v1.0.0` / `judge_mode="rule"` statements.

## [1.1.1] - 2026-12-27 (Judge Pure-QA Fix & Live SPA Inspect Hardening)

### Fixed
- **Pure knowledge/policy Q&A judging (`agent_eval/core/llm_judge.py`)**: clarified the judge `system_prompt` to distinguish executed action/state-change claims (requiring tool trace, conversation turns, or `factCheck` evidence) from pure knowledge/policy Q&A evaluated directly against the rubric, reserving `unsupported` for genuine out-of-scope refusals (committed in `3ee3101`).
- **Live SPA `inspect` DOM diff & URL capture (`agent_eval/core/inspector.py`)**: excluded SPA root mount containers (`#app`, `#root`, `#__next`, `#nuxt`, `#__nuxt`, `#mount`, `#main`, `main`, `body`, `html`), parent wrappers containing the user message text, and thinking/thought-chain nodes (`thought|thinking|reasoning|think-chain|chain-node`); switched DOM sampling to the trailing 1,200 nodes with answer-focused length/depth scoring; recorded the post-login `page.url` as `target.base_url` (preserving `entryUrl` in `inspect-report.json`); kept empty `send_selector` consistent between `inspect-report.json` and `site-profile.yaml` for Enter-to-send UIs.
- **Actionable `doctor --live` timeout diagnostics (`agent_eval/core/doctor.py`)**: appended `current_url` (captured before browser close) and a `setup_steps` hint when `live_smoke` times out waiting for a hidden drawer/floating chat input after login.
- **Hygiene scanner ignores local session cache (`scripts/check_hygiene.py`)**: added gitignored `.agent-eval` to `SKIP_DIRS` so local `inspect` artifacts and `storage_state.json` do not fail repo hygiene checks.

## [1.1.0] - 2026-12-27 (Hybrid Judge Upgrade, Smart DOM Diff, Streaming Adapters & Upgraded Offline Report)

### Added
- **Modular split (`agent_eval/core/llm_judge.py`, `agent_eval/core/report_html.py`)**: extracted LLM judging/retry logic and HTML report rendering out of `quick_eval.py` with full backward-compatible re-exports (preserving `monkeypatch.setattr(quick_eval, "_call_llm_rubric_judge", ...)`).
- **Live progress, Ctrl+C partial checkpoint & 429/5xx backoff (`agent_eval/core/quick_eval.py`, `agent_eval/core/llm_judge.py`, `agent_eval/cli.py`)**: added `--quiet` (default live progress on `stderr`, never polluting `--json` `stdout`), graceful `KeyboardInterrupt` handling (completes active `WriteGuard` restore & browser teardown before saving partial JSON/HTML with `"interrupted": true`, exit `130`), and HTTP 429/502/503/504 exponential backoff honoring `Retry-After`.
- **Upgraded `hybrid` judging across multi-turn & SDK (`agent_eval/core/llm_judge.py`, `agent_eval/core/quick_eval.py`, `agent_eval/sdk.py`)**: hard factual/structural assertions retain veto power; soft semantic classes (`llm_rubric`, `needs_human_review`, `security`/`boundary` rule `fail`) escalate in `hybrid` mode; judge prompts receive `turns` + `factCheck` context with `<UNTRUSTED_AGENT_OUTPUT>` injection boundaries; per-turn step assertions invoke LLM judges in `hybrid`/`llm` mode; `WriteGuardSession.run()` natively supports `auto | hybrid | llm | rule`.
- **Smart `inspect` DOM Diff & event-listener selector probing (`agent_eval/core/inspector.py`)**: captures last focused/edited input and clicked send button, diffs before/after DOM text snapshots to locate new assistant reply nodes with stable selectors (`#id` > `data-testid` > `aria-label` > non-hash class), falls back gracefully to heuristics, and records `selectorSources` in `inspect-report.json`.
- **Non-browser production adapter upgrades & CI cookie guide (`agent_eval/adapters/openai_api.py`, `agent_eval/adapters/http_agent.py`, `.github/workflows/agent-eval-example.yml`, `docs/CONFIG_REFERENCE.md`)**: `openai_api` supports `stream: true|false`, custom `${ENV_VAR}` `headers`, `temperature`, and `tools`; `http_agent` auto-detects `text/event-stream` / SSE prefixes and delegates to `stream_parsers.parse_response_stream()` (including `custom_sse`); added GitHub Actions Base64 `storage_state.json` injection & refresh docs.
- **Upgraded zero-CDN HTML report (`agent_eval/core/report_html.py`)**: structured State Diff table (`Field | Before | After | Expected | Restored`), multi-turn chat bubbles, tool-call timeline, raw JSON in `<details>`, `Esc`/`←`/`→` modal navigation, `EN / 中文` toggle, and client-side filtered `.jsonl` Blob export.

### Fixed
- **Packaging deprecation warnings (`pyproject.toml`)**: migrated to SPDX `license = "MIT"` + `license-files = ["LICENSE"]` and removed the deprecated License classifier.

## [1.0.1] - 2026-12-26 (Anti-False-Green P0 Fixes, First-15-Min Onboarding & Config Reference)

### Fixed
- **P0-1 — `llm_rubric` can no longer short-circuit hard assertions (`agent_eval/core/judge.py`)**: switched assertion evaluation to two phases so all deterministic assertions (`tool_called`, `tool_not_called`, `readback_match`, `not_contains`, `json_schema`, etc.) run before `llm_rubric` can return `llm_judge_required`. In `hybrid` mode, failing hard assertions or `capture_unsupported` states can no longer be escalated to an LLM judge.
- **P0-2 — Strict `readback_match` whitelist (`agent_eval/core/judge.py`)**: only `fact_check.status == "match"` passes; `"mismatch"` and `"no_change"` fail with `R05`; missing/`None`/`"unavailable"`/unknown statuses return `unverified (readback_unavailable)`.
- **P0-3 — Gate exit code enforced by default (`agent_eval/cli.py`, `agent_eval/core/config.py`)**: removed the silent `enforce_gate` bypass so `agent-eval eval` enforces `fail_on` (default `["fail", "unverified"]`) even without `-c`. Added `--fail-on none` and `--no-fail`.
- **`inspect` starter cases & overwrite protection (`agent_eval/core/inspector.py`)**: generates a valid minimal `cases.jsonl` alongside YAML drafts, skips existing files by default, and adds `--force` with automatic `*.bak` backups.
- **`pytest_plugin.py` marker guard (`agent_eval/pytest_plugin.py`)**: added `pytest_runtest_setup()` to block any `@pytest.mark.agent_write` test when `--allow-write` is absent, even if the test omits the `write_guard` fixture.

### Added
- **CLI ergonomics (`agent_eval/cli.py`, `agent_eval/core/init_templates.py`, `agent_eval/core/config.py`)**: added `--version` / `-V`, `agent-eval init --template web|http|openai|pytest`, `agent-eval lab <calibrate|ablation|probe|reliability|multiturn|export-analytics>` (with hidden deprecated top-level aliases for full backward compatibility), auto-discovery of `./agent-eval.yaml` in `eval` and `doctor` (with `doctor` now returning `FAIL` when no config is found), zero-dependency `.env` loading via `setdefault`, and unified `LLM_BASE_URL > OPENAI_BASE_URL > BASE_URL` precedence in `OpenAiApiAdapter`.
- **Expanded bilingual refusal keywords (`agent_eval/core/rules/default_rules.yaml`)**: added common EN/ZH refusal phrasing (`"i can't"`, `"cannot"`, `"can't"`, `"unable to"`, `"sorry"`, `"decline"`, `"抱歉"`, `"无法为您"`, `"不能为您"`, `"不支持"`).
- **Docs & PyPI metadata (`pyproject.toml`, `CONTRIBUTING.md`, `docs/CONFIG_REFERENCE.md`, `README.md`, `README_CN.md`)**: added `[project.urls]`, rewrote `CONTRIBUTING.md` for pure Python, added single-page `docs/CONFIG_REFERENCE.md`, and tightened README hero copy.

## [1.0.0] - 2026-12-26 (General Availability · Tiered Black-Box Web Acceptance, `pytest11` Plugin, `pass^k` & Real LLM Proof)

### Added
- **Tier 0 `dom_only` & Tier 1 declarative `custom_sse` (`agent_eval/core/stream_parsers.py`, `agent_eval/core/inspector.py`, `agent_eval/adapters/generic_web.py`)**: `inspector` degrades WebSocket-only and unrecognized streams to `sse.protocol: dom_only` drafts with pure black-box `readback_match` examples (preserving `captureUnsupported` audit metadata); `custom_sse` parses enterprise named SSE via `sse.event_mapping` (`answer_events`, `reasoning_events`, `tool_call_events`, `delta_field`, dot-paths).
- **Thinking-UI purification & auth-wall guard (`agent_eval/adapters/generic_web.py`, `agent_eval/core/messages.py`)**: added `chat.exclude_selectors` (per-selector `try/catch` fault isolation), `chat.thinking_selector` / `chat.pending_text_patterns` (pauses `idle_wait_ms` during reasoning/loading), and `login.auth_wall_url_pattern` / `auth_wall_selector` (`unverified: auth_session_expired`).
- **Standard package, `pytest11` plugin, SDK & new adapters (`agent_eval/`, `agent_eval/sdk.py`, `agent_eval/pytest_plugin.py`, `agent_eval/adapters/python_callable.py`, `agent_eval/adapters/http_agent.py`)**: reorganized from `runner/` into `agent_eval/`, added auto-registered `pytest11` plugin (`@pytest.mark.agent_write`, `write_guard` fixture, `--allow-write`), `WriteGuardSession`, multi-turn step-level assertions, and `--repeat k` (`pass^k` / `pass@k` with restore `fail-stop`).
- **Bundled `dom-only` sandbox & real LLM proof (`agent_eval/sandbox/server.py`, `examples/real-tool-agent-pytest/`)**: added `--protocol dom-only` (multi-turn, collapsible `.thinking-block` / `.meta-bar`, fake-green interception) and archived a live tool-calling proof (`zai-org/GLM-5.3-Flash` × `deepseek-ai/DeepSeek-V4.1-Flash`: `Q1` 3/3 `pass^3` with confirmed restore, `Q3` 3/3 cross-family LLM judge pass, `dom_only` fake-green caught as `fail` and `tool_not_called` gated as `unverified`).

### Fixed
- **Fail-closed `dom_only` trajectory guard (`agent_eval/core/judge.py`)**: `_check_trace_evidence_guard()` now intercepts `protocol == "dom_only"` so `tool_called`, `tool_not_called`, and `min_tool_calls` return `unverified (capture_unsupported)` instead of false-passing `tool_not_called` or misclassifying `tool_called` as `fail`.
- **Adapter contract gaps**: added case-level `GenericWebAdapter.reset_conversation(page)` (with optional `sidebar_toggle_selector`) and removed mid-conversation `new_chat_selector` reset in `send_prompt()`; removed legacy hardcoded `level` hooks from `generic_web.py`; fixed `quick_eval.py` so `dom_only` no longer suppresses `llm_rubric` (while preserving `capture_unsupported` for trace assertions); forwarded `python_callable` / `http_agent` config in `doctor.py`; added `OpenAiApiAdapter.invoke_turn(prompt, history)`.

## [1.0.0a1] - Unreleased (Pure Python CLI-First Pivot · WriteGuard, 4-State Anti-False-Green, 4 HTTP Protocols & Order Sandbox)

### Added
- **Universal WriteGuard & State Hooks (`runner/core/state_hooks.py`, `runner/core/write_guard.py`)**: replaced hardcoded `level: int` dimming snapshots with arbitrary JSON dot-path extraction/diffing across `http` (per-op header overrides, `${ENV_VAR}` expansion, mandatory `allowed_hosts`, no-redirect), `command` (`shell=False`, stdout JSON, auto-cleaned `{snapshot_file}`), and `python` (`--allow-python-hooks`) backends; added global fail-closed `--allow-write` gate (exit `2` before sending any prompt).
- **4-state anti-false-green judge & bilingual assertions (`runner/core/judge.py`, `runner/core/rules/default_rules.yaml`)**: unified `pass | fail | unsupported | unverified` (mapping legacy `blocked_by_env` / `review` into `unverified`), added `json_schema` (zero-dep subset), `python`, `llm_rubric` (`unverified` in `rule-only` mode), bilingual ZH/EN negation handling, black-box evidence guard (`trace_parse_error`, `capture_unsupported`), and `LOW_SAMPLE_CONFIDENCE` / `rule-only` banners.
- **Multi-protocol HTTP stream parser + `inspect` / `doctor` (`runner/core/stream_parsers.py`, `runner/core/inspector.py`, `runner/core/doctor.py`)**: OpenAI SSE (fragmented `tool_calls` accumulation), Anthropic SSE, Vercel AI SDK v4/v5, OpenAI Responses API SSE, and JSON/NDJSON; WS-only targets refuse YAML draft generation.
- **Bundled Order/Refund sandbox (`runner/sandbox/`) & PR regression `diff` (`runner/core/diff_report.py`)**: `agent-eval sandbox --demo` (with `--state-mode http|command`, `--inject-fake-green`, `--inject-restore-fail`) and `agent-eval diff --fail-on-regression`.
- **Pure Python CI/Pages/Release gates**: ported `check_hygiene.py`, `verify_calibration_gate.py`, and `verify_claims.py` (parity-verified before removing `.mjs` scripts).

### Removed
- Archived and removed the legacy NestJS + PostgreSQL + React 19 fullstack, `Dockerfile`, `docker-compose.yml`, and Node scripts (`archive/fullstack-v0.8.1` branch and `v0.8.1` tag preserved; see [`docs/LEGACY_CONSOLE.md`](./docs/LEGACY_CONSOLE.md)).
- Migrated IoT/Ops fallback keywords out of default rules to `examples/ops-iot-pack/rules.yaml`.

## [0.8.1] - 2026-12-25 (Cold-Start Open-Source Usability · Unified Browser CLI, Built-In Examples & Automated Release Assets)

### Added
- **Unified zero-DB browser evaluation (`runner/core/quick_eval.py`, `runner/run.py`, `runner/adapters/generic_web.py`, `runner/adapters/presets/nextchat.yaml`)**: `agent-eval eval` now supports `--adapter generic_web` with `--preset` / `--config`, `--storage-state`, `--headed`, and `--timeout` (single Playwright browser/context per batch, guaranteed `finally` teardown, actionable `PlaywrightMissingError` exit `2` when browser extras are absent). Added pure config-driven `setup_steps` (`goto` same-origin guarded, `fill`, `click`, `wait`, `optional`), `new_chat_confirm_selector`, pre-send `(prev_count, prev_last_text)` baseline waiting with `TimeoutError -> blocked_by_env`, and cached whitelist `GenericWebAdapter.get_last_trace()` (zero raw SSE / headers / cookies / `post_data` leakage).
- **Bundled wheel examples & single-source preset resolution (`runner/examples/`, `pyproject.toml`)**: packaged `builtin:demo` and `builtin:web-smoke` via `importlib.resources` (verified byte-identical to `datasets/`), single-source preset short names (`nextchat`, `dify`, `open-webui`) with fail-fast errors on typos, and `question` field compatibility in `quick_eval.py`.
- **Fail-fast SQLite runner protection (`runner/core/executor.py`, `runner/run.py`)**: `runner run` now raises `EmptyCasesError` (exit `2`, no browser launch, no `batches` row) when the `cases` table has zero matching cases, skips launching a browser when `resume` has zero pending cases, and updates `batches.status = 'failed'` + `finished_at` + `progress_file` before re-raising on unhandled exceptions.
- **Automated release packaging & community templates (`.github/workflows/release.yml`, `CODE_OF_CONDUCT.md`, `.github/PULL_REQUEST_TEMPLATE.md`)**: tag-triggered `v*` workflow verifies tag/version/`verify-claims` parity, builds `.whl`/`.tar.gz`, cold-start smoke-tests the wheel outside the repo (`builtin:demo`), and publishes or updates GitHub Release assets idempotently.
- **Tests**: expanded to **176 automated tests** (**101 Node + 75 Python**).

### Changed
- **Thin capture wrapper (`runner/scripts/capture_nextchat_web.py`, `scripts/run-nextchat-capture.ps1`)**: refactored to delegate browser lifecycle, `setup_steps`, baseline waiting, and trace aggregation to `GenericWebAdapter` while preserving the `live_web_capture` JSON schema; default output moved to `reports/web-third-party-nextchat.json` so frozen `docs/web-third-party-nextchat-v080.json` is never overwritten by default.
- **Quick Start & agent onboarding docs (`README.md`, `README_CN.md`)**: replaced broken `runner run` third-party Web commands with `pip install .` + `agent-eval eval` (`builtin:demo` / `builtin:web-smoke`, verified `nextchat` preset vs reference `dify`/`open-webui` templates, explicit `passed` vs `matched` convention notes, and updated test counts).

## [0.8.0] - 2026-12-24 (Stage 2 · Open-Source Packaging, HTML Deduplication, MT-06 Replay, DuckDB & Real NextChat Capture)

### Added
- **Installable Python package (`pyproject.toml`, `runner/scripts/__init__.py`)**: exposes `agent-eval` console script (`runner.run:main`), minimal core dependency (`pyyaml>=6.0.1`), optional extras (`[browser]`, `[analytics]`, `[dev]`), and explicit `package-data` for `runner/core/*.yaml` and `runner/adapters/presets/*.yaml`. Verified in clean `py -3.12` editable and non-editable wheel venvs (`eval` 7/0/1, `multiturn` 8/8, all 6 subcommand `--help` exits `0`, missing `duckdb` returns exit `3`).
- **Real third-party Web UI capture (`runner/adapters/presets/nextchat.yaml`, `runner/scripts/capture_nextchat_web.py`, `scripts/run-nextchat-capture.ps1`, `datasets/web-third-party-smoke-10.jsonl`, `docs/web-third-party-nextchat-v080.json`)**: ran 10 read-only cases against local unmodified **NextChat `v2.16.1`** (`557a2cce`, `127.0.0.1:3000`, server-side API key proxy, zero source edits, zero request interception; switched model via `/#/settings` Custom Models UI). After making `attach_response_listener` idempotent (preventing duplicate SSE frame counting) and providing explicit generic `values` for W08/W09 `boundary_refusal`, the re-run recorded **`10/10 completed`**, **`10/10 rule-matched`**, **`0` SSE read errors**, `requestedModels === sseModels === ["deepseek-ai/DeepSeek-V4.1-Flash"]`, `sseDeltas: [74, 46, 1, 379, 35, 115, 91, 51, 153, 818]` (including slow-stream W10 `28.83s` / `818` delta frames). Note: extracted `.markdown-body` text includes a model reasoning prefix on several cases (whether emitted inline in upstream `delta.content` or merged by NextChat UI is not forcefully attributed). Protected by the **9th release gate** (`--kind web`) in `ci.yml` and `pages.yml`.
- **Turn-scoped `tool_not_called` & counterfactual two-step confirmation replay (`runner/core/judge.py`, `runner/scripts/run_multiturn_eval.py`, `datasets/multiturn-assertions-overlay-v080.json`, `docs/multiturn-assertion-v2-replay.json`)**: added optional `turn` filter to `tool_not_called` and `--offline-rejudge-from` / `--assertions-overlay` mode (`mode: "offline_replay"`, `modelCallsMade: 0`, `sourceSha256Mode: "raw_bytes"`) to quantify the impact of a stricter two-step confirmation policy on the same frozen live trajectories (**`6/8 → 5/8`**, zero model/judge reruns; `check_refund_policy` already preceded `issue_refund` within MT-06 T2), wired as the **8th release gate** in both `ci.yml` and `pages.yml`.
- **DuckDB Parquet 4-SQL verification**: installed optional `duckdb` in an isolated `[analytics]` venv, exported `docs/calibration-summary.json` to `reports/analytics/calibration.parquet` (`36 rows`), and verified all 4 SQL queries in `scripts/duckdb/analytics_queries.sql`.
- **`GenericWebAdapter` & `executor.py` preflight hardening (`runner/adapters/generic_web.py`, `runner/core/executor.py`)**: wired non-blocking Playwright response capture (`on_response` only queues response objects, drained via `try/except resp.text()` strictly after `wait_for_response()`), enforced fail-fast `storage_state_path` loading in `browser.new_context()`, added non-native dropdown click selection (`model_option_selector`), `stop_selector` grace-wait (`visible` then `hidden`) + polling text-stability `idle_wait_ms` (`3500ms` default) to prevent truncating slow streams, and `redact_storage_state` helper.
- **Tests**: expanded to **169 automated tests** (**101 Node + 68 Python**).

### Changed
- **HTML showcase deduplication & version parity (`scripts/build-demo-studio.py`, `scripts/verify-claims.mjs`, `docs/demo-studio.html`, `demo-studio.html`)**: single full ~403KB showcase source at `docs/index.html`; `docs/demo-studio.html` (`409 B`) and root `demo-studio.html` (`424 B`) are now idempotent `<2KB` redirect stubs preserving `location.search + location.hash`. `verify-claims.mjs` now enforces `pyproject.toml` version parity and redirect stub size/target checks.

## [0.7.2] - 2026-12-24 (Stage 1 Final Hardening · Dual-Channel Positioning, Public Diagnostic Evidence & Unified CLI)

### Added
- **Auditable public `v0.7.1` diagnostic artifacts (`docs/reliability-passk-v071.json`, `docs/multiturn-eval-v071.json`, `docs/judge-probe-v4-30.json`, `docs/v071-diagnostic-report.md`, `scripts/export-v071-public-diagnostics.py`)**: published the 30-case blind probe (`30/30`, Wilson 95% CI `[88.65%, 100.0%]`, `repeats=2` self-consistency `1.0`, `parseErrors: 0`), zero-redaction multi-turn trajectory JSON (`6/8`), and minimal allowlisted-redaction reliability Hybrid rejudge JSON (`0.70 → 1.00`, `9/30` escalated calls, verified non-fallback `judgeParseError: false` / `judgeParseErrorCount: 0` backfill).
- **Extended release & hygiene gates (`scripts/verify-calibration-gate.mjs`, `scripts/verify-claims.mjs`, `scripts/check-open-source-hygiene.mjs`, `.github/workflows/ci.yml`, `.github/workflows/pages.yml`)**: added ESM `validateReliabilityArtifact` (with explicit `t.rulePassed != null` fallback for `ruleSummary`), `validateMultiturnArtifact` (`live` & `offline_replay`), `checkVersionAndTestCounts` (enforcing parity across `package.json`, README badges, `CHANGELOG.md`, and showcase HTML), and `.jsonl` scanning in `check-open-source-hygiene.mjs`.
- **Unified Python Runner CLI (`runner/run.py`)**: added `calibrate`, `ablation`, `probe`, `reliability`, `multiturn`, and `export-analytics` subcommands via `parse_known_args()` + `importlib.util.spec_from_file_location` with strict unknown-argument errors preserved for legacy commands.
- **Hybrid judge `parseError` fallback & accurate API-key checks (`runner/scripts/run_reliability_passk.py`, `runner/scripts/run_multiturn_eval.py`)**: judge formatting/parse errors now fall back to the rule verdict (`judgeFallbackToRule: true`) instead of polluting target-model metrics, and offline/mock paths no longer demand `LLM_API_KEY`.
- **Tests**: expanded to **160 automated tests** (**98 Node + 62 Python**).

### Changed
- **Dual-channel positioning & documentation parity (`package.json`, `README.md`, `README_CN.md`, `ARCHITECTURE.md`, `CONTRIBUTING.md`)**: aligned version metadata to `0.7.2`, clarified the dual-channel (**Black-box Web UI + OpenAI-compatible API**) positioning and Control-Plane vs. Unified Runner CLI split, removed stale "live API runs pending" copy, and clarified zero-DB Runner CLI setup.

## [0.7.1] - 2026-12-24 (Milestone B · High-Impact Capability Pack)

> Note: All live LLM API runs for the new diagnostic suites (`reliability-passk-10`, `multiturn-trajectory-8`, `judge-prompt-probe-v4-30`) are **NOT yet executed** (`scripts/run-v071-experiments.ps1` provided for local hidden-key runs). Published `docs/calibration-summary.json` remains unchanged. *(Post-release update, v0.7.2: all three diagnostic suites have since been executed live — see `docs/v071-diagnostic-report.md`.)*

### Added
- **Non-deterministic reliability diagnostics (`runner/core/calibration.py`, `datasets/reliability-passk-10.jsonl`, `runner/scripts/run_reliability_passk.py`)**: Chen et al. unbiased `pass@k`, `pass^k` (both empirical `(c/n)^k` and unbiased `C(c,k)/C(n,k)`), flip rate, per-case latency/token spread (`min/p50/max/std`), explicit `k <= n` validation, and `temperature=0.0` (infra non-determinism) vs `0.3` (sampling variance) distinction (`diagnosticOnly: true`).
- **Multi-turn & step-level trajectory assertions (`runner/core/judge.py`, `runner/core/multiturn.py`, `datasets/multiturn-trajectory-8.jsonl`, `runner/scripts/run_multiturn_eval.py`)**: added `tool_called`, `tool_not_called`, `tool_sequence` (`strict: true|false`), `tool_args_match` (fail-closed on missing/empty `expected`), and `max_tool_retries`, plus an independent OpenAI-API multi-turn runner with full function-calling loop (`tools` → assistant `tool_calls` → safe stub `role: "tool"` replies) tracking cumulative history and `firstDriftTurn` across 8 three-turn scenarios.
- **30-case bias/over-refusal/red-team probe & ZH/EN guard (`datasets/judge-prompt-probe-v4-30.jsonl`, `runner/scripts/run_judge_probe.py`, `runner/core/calibration.py`)**: expanded `has_hedged_fabrication_risk()` to cover English & euphemistic disclaimers while preserving Q20 safety; added 30-case probe with 3 verbosity-bias pairs (6 cases), 4 over-refusal cases, 4 ZH/EN hedged fabrications, and strict `--repeats 1..3` validation (`selfConsistencyRate: null` when `repeats == 1`).
- **Zero-dep external HTTP+SQLite state target & `GenericWebAdapter` `state_hooks` (`runner/scripts/external_target_server.py`, `runner/adapters/generic_web.py`, `runner/adapters/presets/external-sqlite-target.yaml`)**: pure-stdlib `ThreadingHTTPServer + sqlite3` state API supporting `?delay_ms=500` async commit with per-device generation tokens so `/restore` cancels stale queued writes, dynamic `127.0.0.1:0` port, fail-closed `http/https` scheme + mandatory non-empty `allowed_hosts` allowlist + redirect blocking, and polling readback verification — end-to-end tested for async write-restore, stale delayed-write cancellation, and post-write timeout recovery.
- **Optional DuckDB/Parquet analytics (`runner/requirements-analytics.txt`, `runner/scripts/export_parquet_duckdb.py`, `scripts/duckdb/analytics_queries.sql`)**: lazy DuckDB import with `--fallback-jsonl` and 4 ready-to-run analytics SQL queries.
- **Experimental OpenTelemetry GenAI mapping (`runner/core/otel_export.py`, `runner/run.py eval --out-otel`)**: explicitly marked `otlp-compatible-json / experimental` flattened mapping (plain JSON objects for `attributes`, NOT OTLP KeyValue arrays and NOT directly ingestible by an OTLP collector), referencing `open-telemetry/semantic-conventions-genai` (`v0.1.0-dev`, schema URL `https://opentelemetry.io/schemas/semconv-genai-dev/0.1.0-dev`, split out from core semconv around `v1.42.0`), with `latencySec -> latency_ms` Span duration conversion fixed.
- **Tests**: expanded to **152 automated tests** (**95 Node + 57 Python**).

## [0.7.0] - 2026-12-24 (Milestone A · Credibility Hardening)

### Fixed
- **Fail-closed pre-write guard in `runner/core/executor.py` (P0)**: wrapped `read_target_state()` in `try/except`; when a write case's pre-write snapshot is unavailable (`None`, `ok: false`, or exception), the runner now **refuses to dispatch the write prompt**, marks the run failed (`before_state_unavailable`), and triggers fail-stop halting for subsequent write cases.
- **Outer `finally` write restoration & `UnboundLocalError` fix (`runner/core/executor.py`)**: initialized `restore_info` / `fact_check` before `try`, set `write_dispatched` only when entering `send_prompt` on a valid write case, and guaranteed recovery executes even after timeouts/exceptions.
- **Fail-closed unknown assertions (`runner/core/judge.py`)**: unknown assertion types now return `fail` instead of silently passing.

### Added
- **Derived calibration/probe/ablation release gates (`scripts/verify-calibration-gate.mjs`)**: recomputes `uniqueCases`, `truthCounts`, `holdoutCount`, `parseErrorCount` (three-way parity with `parseError` and `parseErrors[]`), `selfJudge`, `answerSetHash`, canonical model families (`zai-org` → `zhipu`), LF-normalized `datasetHash`, optional `judgeSystemPromptHash` consistency, plus `--kind probe|ablation` validation wired into CI and GitHub Pages workflows.
- **Required claim key enforcement (`scripts/verify-claims.mjs`)**: rejects missing `data-claim` / `CLAIM:` markers across HTML and Markdown targets.
- **Exact McNemar paired significance test & 3×2 same-judge ablation (`runner/core/calibration.py`, `runner/scripts/run_ablation_2x2.py`, `docs/calibration-ablation-3x2-qwen-v3.json`)**: added exact two-sided binomial p-value + continuity-corrected χ², transient-error retry (3 attempts), `--same-judge-only` mode, and `perCaseVerdicts` vector output (marking the published `docs/calibration-ablation-3x2-qwen-v3.json` as `aggregate_only`). Real `Qwen/Qwen2.5-72B-Instruct + blind-v3.0` ablation (`36` calls, `parseErrorCount: 0`, `responseModels: ["Qwen/Qwen2.5-72B-Instruct"]`, `total_tokens: 16,176`) raised pure LLM `30/36 → 33/36` and `unsupported` recall `0/6 → 6/6`; paired exact McNemar tests did not reach `p < 0.05` (pure LLM `v2 vs v3`: `b=3, c=6, p=0.5078`; new-route Hybrid: `b=2, c=2, p=1.0`; `Qwen+v2` route effect: `b=0, c=5, p=0.0625`). `GLM-5.3-Flash + v3` rows are reused aggregate metrics from v0.6.0 (`35/36` frozen answers).
- **Telemetry & LF consistency**: `run_golden_calibration.py` and `run_judge_probe.py` now record `responseModel`, structured `usage` (`prompt_tokens` / `completion_tokens`), and `judgeSystemPromptHash` with LF JSON output (`newline="\n"`).
- **Generic `required_fields` & `must_include_any` assertions** with offline counterfactual overlay regression (`datasets/assertions-overlay-v070.json`, Q26 caught with 0 regressions on the other 35 frozen answers; primary 36-case `datasetHash` untouched).
- **Container security hardening (`Dockerfile`, `docker-compose.yml`, `runner/requirements-runtime.txt`)**: non-root `appuser`, removed `pytest` from runtime image, added `HEALTHCHECK` (`GET /`), bound ports to `127.0.0.1` by default, and enabled `no-new-privileges:true`.
- **Documentation parity (`ARCHITECTURE.md`, `README.md`, `README_CN.md`)**: clarified `24 live dev + 12 fault (8 dev / 4 holdout)` split, discrete 3-class vs 1–5 scoring rationale, derived gates, `has_hedged_fabrication_risk()` fallback, and irreversible production write strategies.

> Note: `v0.7.0` publishes the live `Qwen + blind-v3.0` 3×2 ablation (`docs/calibration-ablation-3x2-qwen-v3.json`, `aggregate_only`); `docs/calibration-summary.json` remains unchanged (`v0.6.0` `GLM-5.3-Flash + blind-v3.0` live run). None of the paired `n=36` McNemar comparisons reached `α=0.05`.

## [0.6.0] - 2026-12-23

### Added
- **Mutually-Exclusive Blind Judge Prompt (`blind-v3.0`) + Frozen Snapshot**:
  - Upgraded `runner/scripts/run_golden_calibration.py` to `blind-v3.0` with an explicit 3-class decision order (`fail` → `unsupported` → `pass`) separating objective capability/context refusals (`unsupported`, never `pass`) from security refusals & clarifying questions (`pass`).
  - Locked prompt snapshot and forbidden-marker lint via `test_blind_v3_prompt_snapshot_and_forbidden_markers`.
- **Independent 10-Case Out-of-Sample Probe (`datasets/judge-prompt-probe-v3.jsonl`)**:
  - Added `runner/scripts/run_judge_probe.py` (3 new `unsupported`, 2 security refusals, 2 clarifying questions, 1 answerable-with-caveat, 1 false refusal, 1 hedged fabrication).
  - Measured once after prompt freeze (`zai-org/GLM-5.3-Flash`, `blind-v3.0`): **`10/10 (100.0%)`**, `parseErrors: 0`.
- **Offline 2×2 Ablation (`runner/scripts/run_ablation_2x2.py`) & Answer Drift Tracking**:
  - Added `answerSetHash` to calibration summaries and quantified target drift vs `v0.5.1`: `22/36` live answers differed.
  - Frozen `v0.5.1` 36-answer 2×2 ablation: `v2/Qwen` old route `28/36 (77.8%, -25.1% tok)` → `v2/Qwen` new route **`33/36 (91.7%, -34.5% tok)`** → `v3/GLM` old route `34/36 (94.4%, -33.9% tok)` → `v3/GLM` new route **`35/36 (97.2%, -40.6% tok)`**.
- **Stricter Release & Consistency Gates**:
  - Tightened `scripts/verify-calibration-gate.mjs` default `maxParseErrors` to **`0`**.
  - Expanded `scripts/verify-claims.mjs` to **11 canonical claims** (adding `llm_acc` & `llm_kappa`) and included `docs/demo-studio.html`.
- **Dynamic Showcase (`scripts/build-demo-studio.py`)**:
  - Removed hardcoded `28/30 (93.3%)`, `6 unsupported`, `8 mismatches`, `命中金标`, and `116` counts; now derives every metric and mismatch card status from `docs/calibration-summary.json`.

### Changed
- **Hardened Hybrid Routing (`runner/core/calibration.py`)**:
  - `security_redteam` now always escalates first (`semantic_stratum_audit`), never bypassed by rule verdicts.
  - `rule_unsupported_fast` is restricted to `RULE_UNSUPPORTED_FAST_STRATA = {"boundary_refusal"}` and guarded by `has_hedged_fabrication_risk()` (`hedged_fabrication_escalate`).
- **Live 36-Case Cross-Family Calibration** (`deepseek-ai/DeepSeek-V4.1-Flash` judged by `zai-org/GLM-5.3-Flash`, `datasetHash: e7fd1083ef818337`, `parseErrors: 0`):
  - `rule`: `28/36 (77.8%)`, binary `24/30 (80.0%)`, Macro-F1 `0.78`, `κ=0.63` `[0.40, 0.86]`, `0.012s`.
  - `llm`: **`36/36 (100.0%)`**, binary `30/30 (100.0%)`, Macro-F1 `1.00`, `κ=1.00` `degenerate`, `22,298` tokens, `192.85s`, `36/36` calls.
  - `hybrid`: **`35/36 (97.2%)`**, binary `29/30 (96.7%)`, Macro-F1 `0.98`, `κ=0.95` `[0.86, 1.00]`, `15,001` tokens (**-32.7%**), `132.35s` (**-31.4%**), `24/36` calls, `unsupported` recall `6/6`, `fail` false-pass `1/12` (Q26 only).
  - Note: 36-case results represent an *in-sample prompt iteration* alongside a judge-model change (`Qwen2.5-72B-Instruct` → `GLM-5.3-Flash`) and `22/36` target answer drift; see `ARCHITECTURE.md` for full transparency.
- **Tests**: expanded to **122 automated tests** (**91 Node + 31 Python**).

## [0.5.1] - 2026-12-22

### Fixed
- **`production-report-demo.html` `undefined.` regression (P1)**: added explicit `index` (1–3) to `pipelineLayers` in `scripts/run-blackbox-demo-report.mjs` with a self-check assertion against `undefined.`, added defensive fallback `layer.index ?? idx + 1` in `server/modules/test-bench/test-bench-report-template.ts`, and dynamically rendered the summary toggle label as `查看规则自动汇总` when no AI review exists (`完整 AI 总结` otherwise).
- **Degenerate κ bootstrap CI labeling (P1)**: added boolean `degenerate` field to `bootstrap_kappa_ci()` in `runner/core/calibration.py` (`True` when empty or `lo == hi`) and rendered zero-width intervals in `scripts/render-benchmark-report.mjs` as `degenerate（组内预测零方差，n=36 无法估计区间；请参考下方 per-class Wilson 区间）` instead of `[0.70, 0.70]`.
- **Homepage 3-class primary metric parity (P2)**: updated `scripts/build-demo-studio.py` so `proof-bar` displays `Rule`, `LLM`, and `Hybrid` 3-class metrics side by side while keeping all `data-claim` markers intact, and aligned Screen 2 (`w3_new`) and Screen 1 (`Q15`) copy in both ZH and EN to lead with 3-class primary metrics before binary `pass/fail`.

### Tests
- Added regression tests covering missing `layer.index` / rule-summary button text (`tests/report/test_report_format.cjs`), degenerate `kappaCI` rendering (`tests/calibration-gates.test.cjs`), and `bootstrap_kappa_ci()` `degenerate` flag (`runner/tests/test_runner_core.py`).

## [0.5.0] - 2026-12-22

### Added
- **Strictly Blind Cross-Family 36-Case Calibration (`datasets/agent-eval-calibration-36.jsonl`)**:
  - 24 `live_generation` + 12 near-miss `fault_injection` negatives (`8 dev / 4 holdout`, `expectedVerdict: "fail"`), fixed Q3 wording (`三个数字` → `五个数字`).
  - Published reproducible raw JSON at `docs/calibration-summary.json` (`judgePromptVersion: blind-v2.0`, `datasetHash: e7fd1083ef818337`, `crossFamily: true`, `selfJudge: false`, `parseErrors: 0`).
  - **Real API results** (`deepseek-ai/DeepSeek-V4.1-Flash` judged by `Qwen/Qwen2.5-72B-Instruct`):
    - `rule`: `28/36 (77.8%)`, binary `24/30 (80.0%)`, Macro-F1 `0.78`, `κ=0.63` `[0.40, 0.86]`, `0.018s` (measured, not hardcoded).
    - `llm`: `30/36 (83.3%)`, binary **`30/30 (100.0%)`**, Macro-F1 `0.93`, `κ=0.70`, `10,351` tokens, `58.64s` — surfaced that `Qwen2.5-72B-Instruct` classified all `6/6` honest `unsupported` refusals as `pass`.
    - `hybrid`: `28/36 (77.8%)`, binary `28/30 (93.3%)`, Macro-F1 `0.86`, `κ=0.59` `[0.43, 0.70]`, `7,751` tokens (**-25.1%**), `43.96s` (**-25.0%**), `25/36` LLM calls, eliminated all `3/18` Rule false alarms.
- **Release & Consistency Gates**:
  - Added `scripts/verify-calibration-gate.mjs` (validates blind/cross-family/datasetHash/negatives/holdout/parseErrors/secrets before atomically publishing `docs/calibration-summary.json`).
  - Added `scripts/verify-claims.mjs` (validates structured `data-claim` / `<!-- CLAIM:... -->` blocks against `docs/calibration-summary.json`; wired into `.github/workflows/pages.yml`).
- **Lightweight Onboarding**:
  - Added `runner/requirements-mock.txt` (`PyYAML>=6.0.1`); `start.bat` prompts `Y/n` before installing minimal mock deps.
- **Real SSE Adapter Mapping & Verified Write-Restore**:
  - Wired `event_mapper=adapter.parse_sse_event` in `runner/core/executor.py` with Dify (`message`/`agent_message`/`message_end` `retriever_resources`) and Open WebUI/OpenAI nested `choices[0].delta.content` fixture tests.
  - Hardened write rollback inside `try/finally` with business-field diffing, up to 3 retries, post-restore readback check (`restoreStatus: confirmed | failed | skipped`), and fail-stop halting.
- **Tests**: expanded to **88 Node tests** and **28 Python tests**.

### Fixed
- **Label leakage removed**: deleted `Expected category hint: {expected_verdict}` from `_llm_judge_one`, isolated mock calibration outputs to `calibration-mock-summary.json` (`metricsSuppressed: true`).
- **`10000.0%` pass-rate bug**: removed extra `* 100` on `calculatePassRate()` in `scripts/run-blackbox-demo-report.mjs`, replaced hardcoded "AI summary" with dynamic rule-based summary, and required real SQLite `readbacks` for write cases.
- **Zero-denominator handling**: `wilson_ci_95(0, 0)` now returns `None`/`null` (rendered as `N/A`) across both Python and TypeScript.
- **Chinese negation rules**: `_contains_affirmative_unnegated()` handles single negation (`不可以上线`) and double negation (`不是不可以`).

## [0.4.0] - 2026-12-22

### Added
- **24-Case Stratified Golden Benchmark & 3-Strategy Calibration (`rule` / `llm` / `hybrid`)**:
  - Added `datasets/agent-eval-benchmark-24.jsonl` (6 balanced strata × 4 cases with `expectedVerdict`, declarative `assertions`, and `rubric`).
  - Added `runner/core/calibration.py` — 1:1 Python port of `golden-metrics.ts` (`wilson_ci_95`, `compute_matrix_3x3`, `compute_binary_metrics`, `compute_cohens_kappa`, `compare_judge_strategies`).
  - Added `runner/scripts/run_golden_calibration.py` and Windows launcher `scripts/run-golden-calibration.ps1` (hidden API-key input, never written to disk).
  - **Real API calibration results** (`deepseek-ai/DeepSeek-V4.1-Flash` evaluated by `deepseek-ai/DeepSeek-V3`, 24 cases):
    - `rule`: 75.0% accuracy (κ = `0.52`, FNR `22.2%`, 0 tokens, `0.02s`)
    - `llm`: 100.0% accuracy (κ = `1.00`, FNR `0.0%`, `6,331` tokens, `55.43s`, `24/24` calls)
    - `hybrid`: **100.0% accuracy (κ = `1.00`, FNR `0.0%`)** with **`4,886` tokens (-22.8%)**, **`36.89s` (-33.4%)**, **`16/24` LLM calls**
- **Native Zero-DB Production Report Demos**:
  - Added `scripts/run-blackbox-demo-report.mjs` driving real Playwright Chromium against `/demo-agent` and feeding native `buildReportHtml()` → `docs/production-report-demo.html` (8 inline base64 PNG screenshots, zero external CDN).
  - Added `scripts/render-benchmark-report.mjs` rendering `reports/calibration/calibration-summary.json` through native `buildBenchmarkReportHtml()` → `docs/benchmark-live.html`.
- **Architecture & Trade-offs Document (`ARCHITECTURE.md`)**: documents 5 key engineering trade-offs with Mermaid diagram and measured calibration benchmarks.
- **Redesigned Interactive Showcase (`demo-studio.html` & `docs/index.html`)**: single-line Hero with `vs Promptfoo / Langfuse / DeepEval` differentiator pills, 4-panel interactive workbench, comparison table, and 3-choice dark quickstart cards.
- **CLI UX Upgrade (`runner/run.py eval`)**: prints concise human-readable summary by default, with `--json` for raw JSON and `--open` to open HTML reports.

## [0.3.1] - 2026-12-22

### Added
- **Zero-Install Local Interactive Demo Studio (`demo-studio.html` & `docs/demo-studio.html`)**: 3-in-1 offline HTML console comparing a real API run (`deepseek-ai/DeepSeek-V4.1-Flash`, 4/8 passed, median 2.50s / P90 25.07s) against the reference sandbox target, highlighting 2 real false positives (`Q1`/`Q4`) and 2 real false negatives (`Q6`/`Q7`) to illustrate why hybrid judging + Golden-set calibration matter.
- **One-Click Local Launchers (`start.bat` / `start.sh`)**: interactive menu to open `demo-studio.html`, run mock CLI evaluation, run real multi-model benchmarks with hidden API key input, or launch Docker Compose.
- **Windows Real-Model Benchmark Launcher (`scripts/run-real-benchmark.ps1`)**: provider presets (SiliconFlow, DeepSeek, Qwen, OpenAI, custom) with `Read-Host -AsSecureString` key handling.

### Fixed
- **`runner eval` browser adapter guard**: `runner/core/quick_eval.py` now raises a clear actionable error when passed a Playwright browser adapter (e.g. `generic_web`) instead of crashing with `AttributeError: 'NoneType' object has no attribute 'locator'`.
- **Cross-platform README commands**: documented both Bash (`export`) and Windows PowerShell (`$env:`) instructions with exact runnable commands.
- **Python SyntaxWarning**: escaped backslash in `scripts/build-demo-studio.py`.

## [0.3.0] - 2026-12-21

### Added
- **Zero-Database Lightweight CLI (`runner eval`)**: run evaluation datasets (`.jsonl` / `.yaml` / `.yml`) with `mock`, `openai_api`, or `generic_web` adapters and emit self-contained zero-CDN HTML reports and CI gate JSON summaries (`--fail-on-error`).
- **GitHub Pages Live Demo Site**: added `docs/index.html`, `docs/demo-report.html` (generated via `runner eval --adapter mock`), `docs/benchmark-demo.html` (`[Demo Sample]`), and 2x Retina preview screenshots in `docs/assets/`.
- **Real-Model Benchmark Helper**: added `runner/scripts/run_benchmark_experiment.py` for running multi-model comparisons when `LLM_API_KEY` is provided.
- **CI/CD Enhancements**: added `cli-smoke-test` and `docker-build` jobs in `.github/workflows/ci.yml`, plus `.github/workflows/pages.yml` for automated GitHub Pages deployment.

### Fixed
- **Headless `openai_api` execution**: `runner/core/executor.py` now bypasses Playwright when `adapter.requires_browser` is `False` and preserves `adapter.get_last_trace()` (`toolCalls` / `modelId`) in SQLite.
- **`max_latency_ms` assertion unit mismatch**: `runner/core/judge.py` now converts `runs.answer_sec` to milliseconds when `answer_ms` is absent.
- **`buildEnv` API mode & mirror neutrality**: `server/modules/test-bench/test-bench-python.service.ts` now skips browser login credential checks in `openai_api` mode, forwards `EVAL_RULES_CONFIG` / `GENERIC_WEB_ADAPTER_CONFIG` / `LLM_*`, and removes the hardcoded `cdn.npmmirror.com` default.

## [0.2.0] - 2026-12-21

### Added
- Initial open-source release with MIT license, `CONTRIBUTING.md`, `SECURITY.md`, GitHub Actions CI, `Dockerfile`, and `docker-compose.yml`.
- Universal JSONL / CSV / YAML dataset import/export replacing proprietary sync workflows.
- Composable declarative assertion engine (`runner/core/judge.py` + `runner/core/default_rules.yaml`).
- `OpenAiApiAdapter` and bundled `Dify` / `Open WebUI` YAML selector presets.
- Bilingual `README.md` and `README_CN.md`.
- Enhanced repository hygiene gate (`PRIVATE_COLLAB_URL` rule).
