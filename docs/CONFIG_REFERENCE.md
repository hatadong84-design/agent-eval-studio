# Configuration Reference (`v1.2.1`)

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
  send_selector: 'button[type="submit"]'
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
    answer_events: [answer_delta]
    reasoning_events: [thinking_delta]
    tool_call_events: [tool_call]
    delta_field: delta          # supports dot paths, e.g. data.chunk
```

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
- Case filtering & fast reruns: `agent-eval eval --cases 1,3-5` (or `Q1,Q3`) runs only selected cases; `--rerun-failed prev-summary.json` reruns only `fail` and `unverified` cases.
- Transient HTTP retries: `openai_api` and `http_agent` honor `target.max_retries` (default `2`, retrying `429/502/503/504` with `Retry-After`; set `0` to disable for strictly non-idempotent write endpoints).
- Embedded `iframe` chats: set `chat.frame_selector: 'iframe#chat-frame'` in `site-profile.yaml` (`generic_web` scopes chat DOM operations inside the iframe while keeping auth-wall checks & screenshots on the outer page).
- Write safety extensions: `WriteGuard` enforces a local cross-thread/cross-process `target_lock` per `target_id` (`.agent-eval/locks/*.lock`, fail-closed `unverified: target_lock_timeout`). Set `state.sentinel_targets` or `write_spec.sentinel_targets: ["ORD-200"]` to detect & auto-restore collateral mutations (`fail: R05`).
- Progress control: `agent-eval eval --quiet` suppresses per-case progress lines on `stderr`; `Ctrl+C` saves completed cases with `"interrupted": true` after finishing active `WriteGuard` restores.
- Research & diagnostic tools live under `agent-eval lab <calibrate|ablation|probe|reliability|multiturn|export-analytics>`. Legacy top-level aliases remain functional with a deprecation warning.
