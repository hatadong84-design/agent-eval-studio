"""Read-only configuration & connectivity doctor (`agent-eval doctor [-c agent-eval.yaml] [--live]`)."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

from agent_eval.adapters import AdapterConfig, create_adapter
from agent_eval.adapters.generic_web import AuthSessionExpiredError, redact_url
from agent_eval.core.config import (
    ConfigError,
    discover_default_config,
    expand_env_vars,
    find_unresolved_env_vars,
    load_config,
)
from agent_eval.core.quick_eval import load_dataset, resolve_preset_path
from agent_eval.core.state_hooks import create_state_hook, extract_fields
from agent_eval.core.write_guard import extract_write_spec


def _add_check(checks: list[dict[str, str]], status: str, name: str, detail: str) -> None:
    checks.append({"status": status, "name": name, "detail": detail})


def _format_live_smoke_error(exc: Exception, *, current_url: str = "") -> str:
    msg = f"{type(exc).__name__}: {exc}"
    safe_url = redact_url(current_url) if current_url else ""
    if safe_url:
        msg += f" (current_url={safe_url})"
    low = f"{type(exc).__name__} {exc}".lower()
    if isinstance(exc, AuthSessionExpiredError) or "auth_session_expired" in low:
        msg += (
            " Hint: login session is missing or expired. Re-run `agent-eval inspect <url>` "
            "in a TTY to refresh .agent-eval/storage_state.json, then retry `doctor --live`."
        )
    elif "timeout" in low or "wait_for" in low:
        msg += (
            " Hint: verify login.ready_selector matches a visible post-login element, "
            "or add setup_steps in site-profile.yaml to open the chat panel:\n"
            "  setup_steps:\n"
            "    - action: click\n"
            "      selector: '.chat-open-button'\n"
            "    - action: wait\n"
            "      selector: 'textarea'"
        )
    return msg


_find_unresolved_env_vars = find_unresolved_env_vars
_EXAMPLE_PLACEHOLDER_HOSTS = ("your-agent.example.com", "example.com", "example.invalid")


def run_doctor(
    *,
    config_path: str | Path | None = None,
    live: bool = False,
    sample_target: str = "",
    allow_python_hooks: bool = False,
    allow_placeholders: bool = False,
    env: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Run offline checks (default) plus optional `--live` smoke prompt verification."""
    checks: list[dict[str, str]] = []
    environ = env if env is not None else os.environ

    resolved_cfg: Path | None = None
    if config_path:
        resolved_cfg = Path(config_path)
    else:
        resolved_cfg = discover_default_config()
        if resolved_cfg is None:
            _add_check(
                checks,
                "FAIL",
                "config",
                "No agent-eval.yaml found in current directory. Run `agent-eval init` or pass `-c <path>`.",
            )
            return {"ok": False, "checks": checks}

    try:
        cfg, base_dir = load_config(resolved_cfg, env=environ)
        _add_check(checks, "PASS", "config", f"Loaded valid config: {resolved_cfg}")
    except (ConfigError, FileNotFoundError) as exc:
        _add_check(checks, "FAIL", "config", str(exc))
        return {"ok": False, "checks": checks}

    # Check unresolved ${ENV_VAR} placeholders across target, judge & state.hooks
    target = cfg["target"]
    target_missing = _find_unresolved_env_vars(target, "target")
    if target_missing:
        desc = ", ".join(f"{p}=${{{v}}}" for p, v in target_missing)
        _add_check(checks, "FAIL", "env.target", f"Unresolved environment variable(s) in target: {desc}")

    judge_cfg = cfg.get("judge") if isinstance(cfg.get("judge"), dict) else {}
    judge_missing = _find_unresolved_env_vars(judge_cfg, "judge")
    if judge_missing:
        desc = ", ".join(f"{p}=${{{v}}}" for p, v in judge_missing)
        j_mode = str(judge_cfg.get("mode") or "auto").strip().lower()
        if j_mode in ("hybrid", "llm"):
            _add_check(checks, "FAIL", "env.judge", f"Unresolved environment variable(s) for judge mode={j_mode}: {desc}")
        else:
            _add_check(
                checks,
                "WARN",
                "env.judge",
                f"Unresolved environment variable(s) in judge ({desc}); judge.mode=auto will fall back to rule-only.",
            )

    hooks_cfg = (cfg.get("state") or {}).get("hooks")
    if hooks_cfg:
        hooks_missing = _find_unresolved_env_vars(hooks_cfg, "state.hooks")
        if hooks_missing:
            desc = ", ".join(f"{p}=${{{v}}}" for p, v in hooks_missing)
            _add_check(checks, "FAIL", "env.state_hooks", f"Unresolved environment variable(s) in state.hooks: {desc}")

    base_url_low = str(target.get("base_url") or "").strip().lower()
    if base_url_low and any(host in base_url_low for host in _EXAMPLE_PLACEHOLDER_HOSTS):
        _add_check(
            checks,
            "WARN" if allow_placeholders else "FAIL",
            "target.base_url",
            f"target.base_url uses example placeholder URL ({target.get('base_url')}); replace it with your real endpoint"
            + (" (allowed via --allow-placeholders)." if allow_placeholders else " (or pass --allow-placeholders)."),
        )
    ds_path = str(cfg.get("dataset") or "").strip()
    if ds_path:
        try:
            cases = load_dataset(ds_path)
            _add_check(checks, "PASS", "dataset", f"Loaded {len(cases)} case(s) from {ds_path}")
        except Exception as exc:
            cases = []
            _add_check(checks, "FAIL", "dataset", str(exc))
    else:
        cases = []
        _add_check(checks, "WARN", "dataset", "No dataset configured in agent-eval.yaml")

    if target.get("storage_state"):
        sp = Path(str(target["storage_state"]))
        if sp.is_file() and sp.stat().st_size > 2:
            _add_check(checks, "PASS", "storage_state", f"Found session file ({sp.stat().st_size} bytes)")
        else:
            _add_check(checks, "FAIL", "storage_state", f"Missing or empty storage_state: {sp}")

    if target.get("preset"):
        try:
            pp = resolve_preset_path(str(target["preset"]))
            _add_check(checks, "PASS", "preset", f"Resolved preset: {pp}")
        except FileNotFoundError as exc:
            _add_check(checks, "FAIL", "preset", str(exc))

    # Read-only state_hooks probe
    hooks_spec = (cfg.get("state") or {}).get("hooks")
    if hooks_spec:
        try:
            expand_env_vars(hooks_spec, env=environ, strict=True)
            hook = create_state_hook(
                hooks_spec,
                allow_python_hooks=allow_python_hooks,
                base_dir=base_dir,
                env=environ,
            )
            tid = sample_target
            if not tid:
                for c in cases:
                    ws = extract_write_spec(c)
                    if ws.get("target_id"):
                        tid = str(ws["target_id"])
                        break
            if hook and tid:
                raw = hook.read(tid)
                extracted = extract_fields(raw, hook.watch_fields)
                missing = [f for f in (hook.watch_fields or []) if f not in extracted]
                if missing:
                    _add_check(checks, "FAIL", "state_hooks.read", f"Missing watch_fields {missing} on target {tid!r}")
                else:
                    _add_check(checks, "PASS", "state_hooks.read", f"Read OK for {tid!r} (fields={list(extracted.keys())})")
            else:
                _add_check(checks, "WARN", "state_hooks.read", "Hooks configured; pass --sample-target <id> to probe read()")
        except Exception as exc:
            _add_check(checks, "FAIL", "state_hooks.read", f"{type(exc).__name__}: {exc}")

    # Optional `--live` smoke prompt verification
    if live and target.get("adapter") != "mock":
        smoke_prompt = str((cfg.get("doctor") or {}).get("smoke_prompt") or "ping")
        last_url = ""
        try:
            extra: dict[str, Any] = {}
            if target.get("model"):
                extra["model"] = str(target["model"])
            if target.get("preset"):
                extra["config_path"] = str(resolve_preset_path(str(target["preset"])))
            if target.get("storage_state"):
                extra["storage_state_path"] = str(target["storage_state"])
            if target.get("callable"):
                extra["target"] = target["callable"]
                extra["allow_python_hooks"] = allow_python_hooks
                if base_dir is not None:
                    extra["base_dir"] = str(base_dir)
            if target.get("http") is not None:
                extra["http"] = target["http"]
            for k in ("stream", "headers", "temperature", "tools", "system_prompt", "max_retries"):
                if k in target and target[k] is not None:
                    extra.setdefault(k, target[k])
            adapter_key = str(target["adapter"])
            default_url = "http://127.0.0.1:3000" if adapter_key in ("generic_web", "default") else ""
            adapter = create_adapter(
                AdapterConfig(
                    site_key=adapter_key,
                    base_url=str(target.get("base_url") or default_url),
                    timeout_ms=int(target.get("timeout_sec") or 60) * 1000,
                    extra=extra,
                )
            )
            if getattr(adapter, "requires_browser", True):
                from playwright.sync_api import sync_playwright

                with sync_playwright() as pw:
                    browser = pw.chromium.launch(headless=bool(target.get("headless", True)))
                    ctx_kw: dict[str, Any] = {"viewport": {"width": 1280, "height": 840}}
                    if target.get("storage_state"):
                        ctx_kw["storage_state"] = str(target["storage_state"])
                    ctx = browser.new_context(**ctx_kw)
                    page: Any = None
                    try:
                        page = ctx.new_page()
                        adapter.login(page, adapter.config)
                        setup_fn = getattr(adapter, "run_setup_steps", None)
                        if callable(setup_fn):
                            setup_fn(page, model=str(target.get("model") or ""))
                        attach_fn = getattr(adapter, "attach_response_listener", None)
                        if callable(attach_fn):
                            attach_fn(page)
                        adapter.send_prompt(page, smoke_prompt)
                        adapter.wait_for_response(page, int(target.get("timeout_sec") or 60) * 1000)
                        ans = adapter.extract_answer(page)
                        tr = adapter.get_last_trace()
                    except Exception:
                        if page is not None:
                            try:
                                last_url = str(getattr(page, "url", "") or "")
                            except Exception:
                                last_url = ""
                        raise
                    finally:
                        ctx.close()
                        browser.close()
            else:
                adapter.send_prompt(None, smoke_prompt)
                adapter.wait_for_response(None, int(target.get("timeout_sec") or 60) * 1000)
                ans = adapter.extract_answer(None)
                tr = adapter.get_last_trace()

            proto = tr.get("protocol") or ("native_trace" if tr.get("evidence") == "trace" else "unknown")
            tcs = len(tr.get("toolCalls") or [])
            if not ans:
                _add_check(checks, "FAIL", "live_smoke", "Empty answer extracted; check assistant_message_selector")
            elif proto == "dom_only":
                _add_check(
                    checks,
                    "PASS",
                    "live_smoke",
                    f"protocol=dom_only, chars={len(ans)}, tool_calls=0",
                )
            elif tr.get("captureUnsupported"):
                cu = str(tr["captureUnsupported"])
                if cu == "custom_sse_unmapped_tool_payload":
                    _add_check(
                        checks,
                        "FAIL",
                        "live_smoke",
                        (
                            f"Unsupported transport ({cu}): custom_sse tool payload could not extract tool name; "
                            'configure sse.event_mapping.tool_name_field (e.g. ["event.item.name", "event.tool_name"]) '
                            "in site-profile.yaml."
                        ),
                    )
                else:
                    _add_check(checks, "FAIL", "live_smoke", f"Unsupported transport: {cu}")
            elif tr.get("traceParseError"):
                tpe = str(tr["traceParseError"])
                if tpe == "non_empty_body_zero_events" and proto == "named_sse":
                    _add_check(
                        checks,
                        "FAIL",
                        "live_smoke",
                        (
                            f"Trace parse error ({tpe}): stream may use vendor-specific SSE event names; "
                            "switch sse.protocol to custom_sse (with event_mapping) or dom_only in site-profile.yaml."
                        ),
                    )
                else:
                    _add_check(checks, "FAIL", "live_smoke", f"Trace parse error: {tpe}")
            else:
                _add_check(
                    checks,
                    "PASS",
                    "live_smoke",
                    f"protocol={proto}, chars={len(ans)}, tool_calls={tcs}",
                )
        except Exception as exc:
            _add_check(checks, "FAIL", "live_smoke", _format_live_smoke_error(exc, current_url=last_url))

    ok = not any(c["status"] == "FAIL" for c in checks)
    return {"ok": ok, "checks": checks}
