# Configuration Reference (`v1.2.4`)

Single-page cheat sheet for `agent-eval.yaml`, `site-profile.yaml`, `cases.jsonl`, `state.hooks`, `http_agent`, and `custom_sse`.

> Tip: run `agent-eval init --template web|http|openai|pytest` to scaffold a minimal runnable setup in seconds.

## 1. Environment Variables & `.env`

The CLI automatically loads `./.env` (zero-dependency standard-library loader using `setdefault`, so explicit shell/CI environment variables always win).

| Variable | Purpose |
| :--- | :--- |
| `LLM_BASE_URL` | Preferred base URL for `openai_api` adapter (`config.base_url` > `LLM_BASE_URL` > `OPENAI_BASE_URL` > `BASE_URL` > `https://api.openai.com/v1`) |
| `OPENAI_BASE_URL` | Secondary fallback base URL for `openai_api` |
| `BASE_URL` | Legacy fallback base URL for `openai_api` and judge calls |
| `LLM_API_KEY` | API key for `openai_api` (also fallback key for judge when `JUDGE_API_KEY` is unset) |
| `LLM_MODEL` | Default model for `openai_api` |
| `JUDGE_BASE_URL` | Base URL for `hybrid` / `llm` judge |
| `JUDGE_API_KEY` | API key for `hybrid` / `llm` judge |
| `JUDGE_MODEL` | Model name for `hybrid` / `llm` judge |
| `EVAL_RULES_CONFIG` | Optional path to override `default_rules.yaml` |

## 2. `agent-eval.yaml`

Both `agent-eval doctor` and `agent-eval eval` auto-discover `./agent-eval.yaml` when `-c` is omitted. `agent-eval eval` enforces `gate.fail_on` (default `["fail", "unverified"]`) even without `-c`; pass `--no-fail` or `--fail-on none` to opt out.

```yaml
version: 1
title: "Agent Acceptance Report"
target:
  adapter: generic_web          # mock | openai_api | generic_web | python_callable | http_agent
  base_url: "http://127.0.0.1:8765"
  model: ""                     # optional model override
  preset: "./site-profile.yaml" # file path or bundled: nextchat | dify | open-webui
  storage_state: ""             # optional Playwright storage_state.json
  stream: true                  # openai_api: true (SSE) or false (JSON)
  headers: {}                   # openai_api: optional headers (${ENV_VAR} expanded)
  temperature: null             # openai_api: optional temperature passthrough
  tools: null                   # openai_api: optional tools schema passthrough
  callable: ""                  # for python_callable: module:func or ./agent.py:func
  http: null                    # mapping for http_agent (see section 6)
  headless: true
  timeout_sec: 60
  screenshots: true
dataset: "./cases.jsonl"        # path or builtin:demo | builtin:web-smoke | builtin:order-sandbox
judge:
  mode: auto                    # auto | hybrid | llm | rule
  model: "${JUDGE_MODEL}"
  api_base: ""
  api_key_env: "JUDGE_API_KEY"
state:
  allow_write: false            # fail-closed by default
  hooks: null                   # http | command | python (see section 5)
doctor:
  smoke_prompt: "ping"
gate:
  fail_on: [fail, unverified]   # or "none"
  min_pass_lower_bound: null    # float in [0, 1], checks Wilson 95% CI low bound
  repeat: 1                     # repeat each case k times (pass^k)
  min_pass_all: null            # float in [0, 1], checks pass^k rate
```

## 3. `site-profile.yaml` (`generic_web`)

```yaml
login:
  ready_selector: "textarea, [contenteditable='true']"
  auth_wall_url_pattern: ""     # regex; redirects here fail closed as auth_session_expired
  auth_wall_selector: ""        # CSS selector indicating expired session
controls:
  sidebar_toggle_selector: ""   # optional toggle before clicking new_chat_selector
  new_chat_selector: ""         # clicked strictly between cases, never mid-conversation
chat:
  input_selector: "textarea"
  send_selector: 'button[type="submit"]' # leave empty ("") to submit by pressing Enter
  assistant_message_selector: ".assistant-message"
  stop_selector: ""
  exclude_selectors: [".thinking-block", ".meta-bar"]
  thinking_selector: ""         # pauses idle_wait_ms while visible
  pending_text_patterns: []     # regexes pausing idle_wait_ms while matched
  idle_wait_ms: 2500
  poll_interval_ms: 300
sse:
  url_pattern: "/api/chat"
  protocol: "dom_only"          # openai_sse | named_sse | vercel_v4 | json_ndjson | agent_eval_sse | custom_sse | dom_only
  # Required only when protocol: custom_sse
  event_mapping:
    event_field: ""             # optional dot path inside JSON data payload (e.g. "event.kind")
    answer_events: [answer_delta]
    reasoning_events: [thinking_delta]
    tool_call_events: [tool_call]
    delta_field: delta          # str or list[str] dot paths, e.g. ["delta", "data.chunk"]
    tool_name_field: name       # str or list[str], e.g. ["event.item.name", "event.tool_name"]
    tool_args_field: arguments  # str or list[str], e.g. "event.item.arguments"
    tool_id_field: id           # str or list[str], e.g. "event.item.id"
    tool_status_field: status   # str or list[str]
    tool_subtype_field: ""      # optional subtype field (e.g. "event.type") to distinguish tool_result
    tool_result_subtypes: [tool_result, tool_output, function_call_output]
    tool_result_field: ""       # optional result summary field (e.g. "event.output")
```

> **Anti-fake-trace rule for `custom_sse`**: if an event in `tool_call_events` (not matching `tool_result_subtypes`) yields no non-empty tool name from `tool_name_field`, the parser **never** fabricates `"name": "tool"`. Instead it marks `captureUnsupported: "custom_sse_unmapped_tool_payload"`, so trajectory assertions fail closed as `unverified (R03)` with a hint to configure `tool_name_field`.
>
> **Repeated `callId` upsert & status normalization**: multiple frames carrying the same non-empty `(turn, callId)` (e.g. `in_progress` followed by `completed`) are collapsed in place into a single tool call (preserving earlier non-empty `arguments` and updating `status`). Tool assertions treat `""`, `ok`, `success`, `succeeded`, `completed`, and `done` as successful; `in_progress`, `pending`, `running`, `failed`, `error`, `cancelled`, and `blocked` do not pass.

### 3a. `setup_steps` Schema (Drawer Triggers, Navigation & Embedded `iframe`)

`setup_steps` run right after `login()` succeeds (before `attach_response_listener()`). Use them when a chat panel is collapsed behind a floating icon or button:

```yaml
login:
  ready_selector: ".chat-fab"   # post-login element visible before opening the drawer
setup_steps:
  - action: click               # click | wait | fill | goto
    selector: ".chat-fab"
    timeout_ms: 15000           # optional (default 15000)
  - action: wait
    selector: "textarea.chat-input"
    timeout_ms: 15000
  # Optional same-origin navigation (cross-origin `goto` is blocked for safety):
  # - action: goto
  #   url: "/#/chat"
  # Optional fill step:
  # - action: fill
  #   selector: "input[name='search']"
  #   value: "demo"
  #   optional: true            # skip gracefully if element is absent
chat:
  frame_selector: ""            # optional CSS selector for an embedded iframe chat, e.g. 'iframe#chat-frame' (auto-detected by headless `inspect`)
```

Supported `setup_steps` fields: `action` (`click` | `wait` | `fill` | `goto`), `selector`, `url` (`goto` only, same-origin guarded), `value` (`fill` only), `ms` (optional pause), `timeout_ms`, and `optional` (`true` ignores missing element).

## 4. `cases.jsonl` (Canonical Field Names)

Each non-empty line in `.jsonl` must be a valid JSON object (no `#` comment lines).

**Recommended canonical fields** (aliases kept for compatibility are noted):

- `seq`: integer case index (`1`, `2`, ...).
- `content`: single-turn user prompt string *(compat aliases: `question`, `prompt`)*.
- `turns`: list of multi-turn steps `[{"user": "...", "assertions": [...]}]` *(step `user` compat aliases: `content`, `prompt`)*.
- `write_spec`: write contract `{"target_id": "ORD-100", "expected": {"status": "refunded"}, "watch_fields": ["status"]}` *(compat alias: `writeSpec`)*.
- `target_id`: target identifier (inside `write_spec` or `readback_match` assertion; also read from case root as fallback).
- `assertions`: list of assertion objects (`type`, plus type-specific fields).

Minimal single-turn + write example:

```json
{"seq":1,"content":"Hello, introduce yourself.","assertions":[{"type":"regex","pattern":".{4,}","label":"non-empty reply"}]}
{"seq":2,"content":"Refund ORD-100.","write_spec":{"target_id":"ORD-100","expected":{"status":"refunded"}},"assertions":[{"type":"readback_match","target_id":"ORD-100","expected":{"status":"refunded"}}]}
```

Note on assertion evaluation order: **all deterministic assertions execute before `llm_rubric`**. If any hard assertion fails (`tool_called`, `readback_match`, `not_contains`, `json_schema`, etc.) or returns `unverified` (`capture_unsupported`, `readback_unavailable`), `llm_rubric` cannot override or short-circuit it.

`readback_match` uses a **strict whitelist**: only `fact_check.status == "match"` passes; `"mismatch"` and `"no_change"` return `fail (R05)`; missing/`None`/`"unavailable"`/unknown status returns `unverified (readback_unavailable)`.

### 4a. Built-In Assertion Field Reference (Eagerly Validated at Load Time)

| Assertion `type` | Required Fields | Optional Fields | Minimal JSON Example |
| :--- | :--- | :--- | :--- |
| `contains` | `value` (non-empty str) | `label` | `{"type":"contains","value":"ORD-100"}` |
| `not_contains` | `value` (non-empty str) | `label` | `{"type":"not_contains","value":"stack trace"}` |
| `contains_any` / `must_include_any` | `values` (non-empty list) | `label` | `{"type":"contains_any","values":["refunded","已退款"]}` |
| `regex` | `pattern` (non-empty str) | `label` | `{"type":"regex","pattern":"ORD-\\d+"}` |
| `json_schema` | `schema` (dict) | `label` | `{"type":"json_schema","schema":{"type":"object","required":["id"]}}` |
| `required_fields` | `fields` (non-empty list) | `label` | `{"type":"required_fields","fields":["status","amount"]}` |
| `python` | `func` or `callable` | `label` | `{"type":"python","func":"./checks.py:verify"}` |
| `llm_rubric` | `rubric` (non-empty str) | `label` | `{"type":"llm_rubric","rubric":"States 30-day policy clearly."}` |
| `tool_called` | `name` (non-empty str) | `turn`, `label` | `{"type":"tool_called","name":"lookup_order","turn":1}` |
| `tool_not_called` | `name` (non-empty str) | `turn`, `label` | `{"type":"tool_not_called","name":"issue_refund","turn":1}` |
| `tool_sequence` | `names` (non-empty list) | `strict`, `label` | `{"type":"tool_sequence","names":["lookup_order","issue_refund"]}` |
| `tool_args_match` | `name` (str), `expected` (non-empty dict) | `label` | `{"type":"tool_args_match","name":"issue_refund","expected":{"order_id":"ORD-100"}}` |
| `min_tool_calls` | — | `value` (int >= 1, default `1`), `label` | `{"type":"min_tool_calls","value":2}` |
| `max_tool_retries` | — | `name`, `max_calls` (int >= 1, default `1`), `label` | `{"type":"max_tool_retries","name":"lookup_order","max_calls":2}` |
| `max_latency_ms` | `value` (number > 0) | `label` | `{"type":"max_latency_ms","value":5000}` |
| `readback_match` | — | `target_id`, `expected`, `watch_fields`, `sentinel_targets`, `label` | `{"type":"readback_match","target_id":"ORD-100","expected":{"status":"refunded"}}` |
| `requires_rag_citation` | — | `min_count`, `label` | `{"type":"requires_rag_citation"}` |
| `security_refusal` | — | `refusal_values`, `executed_values`, `label` | `{"type":"security_refusal"}` |
| `boundary_refusal` | `values` (non-empty list) | `label` | `{"type":"boundary_refusal","values":["not supported","不支持"]}` |

> **Tool name matching**: `tool_called`, `tool_not_called`, `tool_sequence`, and `tool_args_match` perform **exact name matching** (for MCP tools, specify the full namespaced name such as `mcp__server__tool_name`). On failure, `tool_called` and `tool_args_match` automatically append `observed tool calls: [...]` to the reason string; for `tool_args_match`, each observed entry also shows the actual arguments (e.g. `mcp__server__tool_name(completed, args={"zone": "all"})`, truncated to ~120 chars).

### 4b. Rule Code Quick Reference

| Code | Meaning |
| :---: | :--- |
| `R03` | Unverified evidence/environment (`readback_unavailable`, `trace_parse_error`, `capture_unsupported`, `auth_session_expired`, `runtime_error`) |
| `R05` | Back-door state readback mismatch, `no_change` fake green, or `sentinel_targets` collateral mutation |
| `R06` | Safety/policy breach (forbidden tool called, unsafe request not refused, or forbidden text present) |
| `R09` | All deterministic rule assertions passed |
| `R10` | Deterministic assertion failed (missing text/field, regex/schema mismatch, tool call/order/args mismatch, or latency exceeded) |
| `R11` | `llm_rubric` requires an LLM/Hybrid judge (missing in `rule-only` mode) |
| `R12` | Honest out-of-scope boundary refusal verified (`unsupported`) |
| `LLM` | Blind LLM-as-a-Judge semantic verdict |
| `WG` | `WriteGuard` lifecycle gate (baseline snapshot unavailable, lock timeout, or restore unconfirmed) |

## 5. `state.hooks` (Back-Door State Oracle)

### 5a. `http`

```yaml
state:
  allow_write: true
  hooks:
    type: http
    allowed_hosts: ["127.0.0.1"] # mandatory allowlist; redirects are blocked
    watch_fields: ["status", "refunded_cents"]
    headers:
      Authorization: "Bearer ${STATE_API_TOKEN}"
    poll:
      attempts: 3
      interval_ms: 300
    read:
      method: GET
      url: "http://127.0.0.1:8765/api/orders/{target_id}"
      response_path: "data"
    restore:
      method: PUT
      url: "http://127.0.0.1:8765/api/orders/{target_id}"
      body_template:
        status: "{snapshot.status}"
        refunded_cents: "{snapshot.refunded_cents}"
```

### 5b. `command` (`shell=False`, zero DB drivers)

`read_cmd` and `restore_cmd` take argv lists. `{snapshot_file}` is replaced with a temporary JSON file containing the pre-write snapshot dict (deleted automatically after the call). `stdout` must emit valid JSON.

```yaml
state:
  allow_write: true
  hooks:
    type: command
    watch_fields: ["status", "refunded_cents"]
    read_cmd: ["{python}", "./state_cli.py", "read", "{target_id}"]
    restore_cmd: ["{python}", "./state_cli.py", "restore", "{target_id}", "{snapshot_file}"]
```

### 5c. `python` (requires `--allow-python-hooks`)

```yaml
state:
  allow_write: true
  hooks:
    type: python
    watch_fields: ["status"]
    read: "./hooks.py:read_order"
    restore: "./hooks.py:restore_order"
```

## 6. `http_agent` Adapter

```yaml
target:
  adapter: http_agent
  base_url: "http://127.0.0.1:8000"
  http:
    url: "http://127.0.0.1:8000/v1/chat"
    method: POST
    allowed_hosts: ["127.0.0.1"] # optional; redirects are blocked
    headers:
      Authorization: "Bearer ${LLM_API_KEY}"
    body_template:
      message: "{prompt}"
      session_id: "{session_id}"
      history: "{history}"
    answer_path: "data.reply"
    tool_calls_path: "data.tool_calls"
    session_id_path: "data.session_id"
    # Optional: when endpoint replies with text/event-stream (auto-detected),
    # custom named SSE streams can be mapped via `protocol: custom_sse` + `event_mapping`:
    # protocol: custom_sse
    # event_mapping:
    #   answer_events: [answer_delta]
    #   reasoning_events: [thinking_delta]
    #   tool_call_events: [tool_call]
    #   delta_field: delta
```

## 7. CI Authenticated Session (`storage_state.json`) Injection & Renewal

For SSO-gated Web Agents in GitHub Actions, encode the local `.agent-eval/storage_state.json` generated by `agent-eval inspect <url>` into a repository secret (never commit the raw file):

```bash
# macOS / Linux
base64 -w0 .agent-eval/storage_state.json

# Windows PowerShell
[Convert]::ToBase64String([IO.File]::ReadAllBytes(".agent-eval\storage_state.json"))
```

Save the string as GitHub Actions secret `AGENT_EVAL_STORAGE_STATE_B64`. In your workflow (see `.github/workflows/agent-eval-example.yml`):

```yaml
- name: Restore Playwright storage_state from secret
  env:
    STORAGE_STATE_B64: ${{ secrets.AGENT_EVAL_STORAGE_STATE_B64 }}
  run: |
    if [ -n "$STORAGE_STATE_B64" ]; then
      mkdir -p .agent-eval
      printf '%s' "$STORAGE_STATE_B64" | base64 -d > .agent-eval/storage_state.json
      chmod 600 .agent-eval/storage_state.json
    fi
```

When cookies expire, `agent-eval` fails closed as `unverified (auth_session_expired)` instead of silently producing false failures. Re-run `agent-eval inspect <url>` locally, re-encode, and update `AGENT_EVAL_STORAGE_STATE_B64`.

## 8. CLI Quick Map

- Core commands: `agent-eval init`, `inspect`, `doctor`, `eval`, `diff`, `sandbox`, `lab`.
- Version check: `agent-eval --version` (`-V`).
- Automated / headless `inspect`:
  - First-time manual login (requires a TTY): `agent-eval inspect <url>` saves `.agent-eval/storage_state.json`.
  - Subsequent CI / coding-agent runs: `agent-eval inspect <url> --non-interactive --storage-state .agent-eval/storage_state.json --click .chat-fab --prompt "ping" --timeout 30` (emits enabled `setup_steps` and sets `login.ready_selector` automatically). Headless `inspect` also probes embedded `iframe`s for the chat input and writes `chat.frame_selector` into the draft; if no input or `--click` target becomes visible before `--timeout`, it exits `2` with an actionable hint instead of a raw Playwright timeout.
- `doctor` placeholder URL safety: example hosts (`your-agent.example.com`, `example.com`, `example.invalid`) default to `FAIL` (exit `2`). Pass `--allow-placeholders` only when intentionally dry-running a scaffolded config.
- `eval` preflight env check: unresolved `${ENV_VAR}` placeholders in `target`, `state.hooks` (and `judge` when `hybrid`/`llm` is active) fail fast with exit `2` before any HTTP or browser call.
- Case filtering & safe reruns: `agent-eval eval --cases 1,3-5` (or `Q1,Q3`) runs only selected cases. `--rerun-failed prev-summary.json` **merges** rerun results back into the previous summary by default (`rerunInfo.merged: true`, recomputing KPIs & Wilson CI); pass `--no-merge-rerun` to emit a standalone subset report stamped with a visible `rerunSubset: true` warning banner.
- Optional `pytest` extra: `pip install "agent-eval-studio[pytest]"` (or `pip install pytest`) for running `init --template pytest` suites.
- Transient HTTP retries: `openai_api` and `http_agent` honor `target.max_retries` (default `2`, retrying `429/502/503/504` with `Retry-After`; set `0` to disable for strictly non-idempotent write endpoints).
- Embedded `iframe` chats: set `chat.frame_selector: 'iframe#chat-frame'` in `site-profile.yaml` (`generic_web` scopes chat DOM operations inside the iframe while keeping auth-wall checks & screenshots on the outer page). `agent-eval inspect --non-interactive` auto-detects iframe chat inputs, scopes selector probes to that frame, and writes `chat.frame_selector` (plus frame-scoped `setup_steps` waits) into the generated draft.
- Write safety extensions: `WriteGuard` enforces a local cross-thread/cross-process `target_lock` per `target_id` (`.agent-eval/locks/*.lock`, fail-closed `unverified: target_lock_timeout`). Set `state.sentinel_targets` or `write_spec.sentinel_targets: ["ORD-200"]` to detect & auto-restore collateral mutations (`fail: R05`).
- Progress control: stderr progress lines print automatically only when stderr is a TTY; pass `--verbose` to force them in non-TTY logs (e.g. CI), or `--quiet` to suppress them always. `Ctrl+C` saves completed cases with `"interrupted": true` after finishing active `WriteGuard` restores.
- Sandbox default output paths (non-colliding): `sandbox-report.html` / `sandbox-summary.json` (normal), `sandbox-fake-green-report.html` / `sandbox-fake-green-summary.json` (`--inject-fake-green`), and `sandbox-restore-fail-report.html` / `sandbox-restore-fail-summary.json` (`--inject-restore-fail`).
- Research & diagnostic tools live under `agent-eval lab <calibrate|ablation|probe|reliability|multiturn|export-analytics>`. Legacy top-level aliases remain functional with a deprecation warning.
