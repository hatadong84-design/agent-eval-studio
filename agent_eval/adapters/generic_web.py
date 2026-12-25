"""Configurable CSS-selector Web SiteAdapter for connecting external AI Agent UIs."""

from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

import yaml

from agent_eval.adapters.base import AdapterConfig, SiteAdapter


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Block HTTP redirects on state_hooks requests to enforce host allowlist strictly."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: ANN001
        return None

DEFAULT_GENERIC_SELECTORS: dict[str, Any] = {
    "login": {
        "username_selector": 'input[name="username"], input[type="text"]',
        "password_selector": 'input[name="password"], input[type="password"]',
        "submit_selector": 'button[type="submit"]',
        "ready_selector": "textarea, [contenteditable='true']",
    },
    "controls": {
        "model_selector": 'select[name="model"]',
        "model_option_selector": "",
        "effort_selector": 'select[name="reasoning_effort"]',
        "effort_option_selector": "",
        "new_chat_selector": "",
        "new_chat_confirm_selector": "",
    },
    "setup_steps": [],
    "chat": {
        "input_selector": "textarea",
        "send_selector": 'button[type="submit"]',
        "assistant_message_selector": ".assistant-message",
        "stop_selector": "",
        "stop_grace_ms": 1500,
        "done_selector": "",
        "idle_wait_ms": 3500,
        "poll_interval_ms": 300,
    },
    "sse": {
        "url_pattern": "/api/chat",
        "event_type_field": "type",
        "delta_field": "delta",
    },
}


def _deep_merge(base: dict[str, Any], override: dict[str, Any]) -> dict[str, Any]:
    merged: dict[str, Any] = dict(base)
    for key, val in override.items():
        if isinstance(val, dict) and isinstance(merged.get(key), dict):
            merged[key] = _deep_merge(merged[key], val)
        else:
            merged[key] = val
    return merged


def load_generic_web_profile(config_path: str | Path | None = None) -> dict[str, Any]:
    """Load selector profile from JSON or YAML file; falls back to safe defaults."""
    resolved = config_path or os.environ.get("GENERIC_WEB_ADAPTER_CONFIG", "").strip()
    if not resolved:
        return _deep_merge(DEFAULT_GENERIC_SELECTORS, {})
    path = Path(resolved)
    if not path.is_file():
        raise FileNotFoundError(f"GenericWebAdapter config file not found: {path}")
    raw_text = path.read_text(encoding="utf-8")
    if path.suffix.lower() in (".yaml", ".yml"):
        parsed = yaml.safe_load(raw_text)
    else:
        parsed = json.loads(raw_text)
    if parsed is None:
        return _deep_merge(DEFAULT_GENERIC_SELECTORS, {})
    if not isinstance(parsed, dict):
        raise ValueError("GenericWebAdapter config root must be a JSON/YAML object")
    return _deep_merge(DEFAULT_GENERIC_SELECTORS, parsed)


class GenericWebAdapter(SiteAdapter):
    """Selector-driven adapter template for quickly onboarding third-party Web Agents.

    Configure via `config.extra["profile"]`, `config.extra["config_path"]`,
    or environment variable `GENERIC_WEB_ADAPTER_CONFIG` (JSON/YAML).
    """

    site_key = "generic_web"

    def __init__(self, config: AdapterConfig) -> None:
        super().__init__(config)
        if isinstance(config.extra.get("profile"), dict):
            self.profile = _deep_merge(DEFAULT_GENERIC_SELECTORS, config.extra["profile"])
        else:
            self.profile = load_generic_web_profile(config.extra.get("config_path"))
        hooks = self.profile.get("state_hooks") if isinstance(self.profile.get("state_hooks"), dict) else {}
        self.state_source_name = str(hooks.get("source_name") or "generic_web_state_api")
        self._last_read_level: dict[str, Any] = {}
        self._captured_responses: list[Any] = []
        self._captured_ws_urls: list[str] = []
        self._response_handler: Any = None
        self._ws_handler: Any = None
        self._response_page: Any = None
        self._turn_index: int = 0
        self._pre_send_count: int = 0
        self._pre_send_last_text: str = ""
        self._last_trace: dict[str, Any] = {}
        self.storage_state_path = str(config.extra.get("storage_state_path") or "").strip()

    def _validate_hook_url(self, raw_url: str, hooks: dict[str, Any]) -> str:
        parsed = urllib.parse.urlparse(raw_url)
        if parsed.scheme not in ("http", "https"):
            raise ValueError(f"state_hooks URL scheme must be http/https, got {parsed.scheme!r}")
        if not parsed.hostname:
            raise ValueError(f"state_hooks URL missing hostname: {raw_url!r}")
        allowed_hosts = hooks.get("allowed_hosts")
        norm_allowed = (
            {str(h).strip().lower() for h in allowed_hosts if str(h).strip()}
            if isinstance(allowed_hosts, list)
            else set()
        )
        if not norm_allowed:
            raise ValueError("state_hooks requires a non-empty allowed_hosts allowlist (fail-closed)")
        if parsed.hostname.lower() not in norm_allowed:
            raise ValueError(f"state_hooks host {parsed.hostname!r} not in allowed_hosts")
        return raw_url

    def _open_hook_request(self, req_or_url: Any, timeout_sec: float) -> dict[str, Any]:
        opener = urllib.request.build_opener(_NoRedirectHandler)
        try:
            with opener.open(req_or_url, timeout=timeout_sec) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            if 300 <= int(exc.code) < 400:
                raise ValueError(
                    f"state_hooks HTTP redirect blocked ({exc.code}) for host allowlist safety"
                ) from exc
            raise

    def _http_get_json(self, url: str, timeout_sec: float) -> dict[str, Any]:
        return self._open_hook_request(url, timeout_sec)

    def read_target_state(self, target_id: str) -> dict[str, Any] | None:
        hooks = self.profile.get("state_hooks")
        if not isinstance(hooks, dict) or not hooks.get("read_url"):
            return None
        tid = urllib.parse.quote(str(target_id), safe="")
        url = self._validate_hook_url(str(hooks["read_url"]).format(target_id=tid), hooks)
        timeout_sec = float(hooks.get("timeout_sec") or 5.0)
        attempts = max(1, int(hooks.get("readback_poll_attempts") or 1))
        interval_sec = max(0.0, float(hooks.get("readback_poll_interval_ms") or 0.0) / 1000.0)

        prev_exists = target_id in self._last_read_level
        prev_level = self._last_read_level.get(target_id)
        data: dict[str, Any] | None = None
        for idx in range(attempts):
            data = self._http_get_json(url, timeout_sec)
            if not prev_exists:
                break
            if isinstance(data, dict) and data.get("level") != prev_level:
                break
            if idx + 1 < attempts and interval_sec > 0:
                time.sleep(interval_sec)
        if isinstance(data, dict):
            if not prev_exists:
                self._last_read_level[target_id] = data.get("level")
            else:
                self._last_read_level.pop(target_id, None)
        return data

    def restore_target_state(self, target_id: str, value: Any) -> dict[str, Any] | None:
        hooks = self.profile.get("state_hooks")
        if not isinstance(hooks, dict) or not hooks.get("restore_url"):
            return None
        tid = urllib.parse.quote(str(target_id), safe="")
        url = self._validate_hook_url(str(hooks["restore_url"]).format(target_id=tid), hooks)
        timeout_sec = float(hooks.get("timeout_sec") or 5.0)
        payload = json.dumps({"target": str(target_id), "level": value}).encode("utf-8")
        req = urllib.request.Request(
            url,
            data=payload,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        self._last_read_level.pop(target_id, None)
        return self._open_hook_request(req, timeout_sec)

    def sse_url_pattern(self) -> str:
        return str(self.profile.get("sse", {}).get("url_pattern") or "/api/chat")

    def login(self, page: Any, config: AdapterConfig) -> bool:
        login_cfg = self.profile["login"]
        page.goto(config.base_url, wait_until="domcontentloaded", timeout=min(config.timeout_ms, 30_000))
        ready_sel = login_cfg.get("ready_selector", "")
        if ready_sel and page.locator(ready_sel).count() > 0 and page.locator(ready_sel).first.is_visible():
            return True

        if config.login_user and login_cfg.get("username_selector"):
            page.locator(login_cfg["username_selector"]).first.fill(config.login_user)
        if config.login_pass and login_cfg.get("password_selector"):
            page.locator(login_cfg["password_selector"]).first.fill(config.login_pass)
        if login_cfg.get("submit_selector") and (config.login_user or config.login_pass):
            page.locator(login_cfg["submit_selector"]).first.click()
        if ready_sel:
            page.locator(ready_sel).first.wait_for(state="visible", timeout=20_000)
        return True

    def _select_control_value(
        self,
        page: Any,
        control_sel: str,
        value: str,
        option_sel_tmpl: str = "",
    ) -> str:
        loc = page.locator(control_sel).first
        tag_name = ""
        try:
            tag_name = str(loc.evaluate("el => el.tagName.toLowerCase()") or "").strip().lower()
        except Exception:
            tag_name = ""
        if tag_name == "select":
            loc.select_option(value)
            return str(loc.input_value() or value)
        # Non-native dropdown (button/combobox/menu): click trigger, then click matching option
        loc.click()
        if option_sel_tmpl:
            opt_sel = option_sel_tmpl.format(value=value)
            opt_loc = page.locator(opt_sel)
            if opt_loc.count() > 0:
                opt_loc.first.click()
                return str(opt_loc.first.inner_text() or value).strip() or value
        return value

    def select_model_and_effort(
        self,
        page: Any,
        model_key: str,
        reasoning_effort: str,
    ) -> dict[str, str]:
        controls = self.profile["controls"]
        applied_model = model_key
        applied_effort = reasoning_effort

        model_sel = controls.get("model_selector")
        if model_key and model_sel and page.locator(model_sel).count() > 0:
            applied_model = self._select_control_value(
                page,
                model_sel,
                model_key,
                str(controls.get("model_option_selector") or ""),
            )

        effort_sel = controls.get("effort_selector")
        if reasoning_effort and effort_sel and page.locator(effort_sel).count() > 0:
            applied_effort = self._select_control_value(
                page,
                effort_sel,
                reasoning_effort,
                str(controls.get("effort_option_selector") or ""),
            )

        return {"modelId": applied_model, "reasoningEffort": applied_effort}

    def attach_response_listener(self, page: Any) -> None:
        """Attach an idempotent, NON-BLOCKING response listener that only records matching Response objects.

        Playwright sync API forbids calling blocking APIs such as `response.text()` inside event callbacks.
        Repeated calls detach the previous listener first to prevent duplicate frame counting.
        Call `collect_captured_sse_events()` after `wait_for_response()` completes.
        """
        pattern = self.sse_url_pattern()
        self._captured_responses = []

        if self._response_handler is not None and self._response_page is not None:
            remove_fn = getattr(self._response_page, "remove_listener", None)
            if callable(remove_fn):
                try:
                    remove_fn("response", self._response_handler)
                except Exception:
                    pass
                if self._ws_handler is not None:
                    try:
                        remove_fn("websocket", self._ws_handler)
                    except Exception:
                        pass
            if self._response_page is page:
                # Re-register cleanly so tests using fake pages without remove_listener still don't double-count
                self._response_handler = None
                self._ws_handler = None
                self._response_page = None
                if not callable(remove_fn):
                    return

        def _on_response(resp: Any) -> None:
            url = str(getattr(resp, "url", "") or "")
            if pattern and pattern in url:
                self._captured_responses.append(resp)

        def _on_ws(ws: Any) -> None:
            ws_url = str(getattr(ws, "url", "") or "")
            if ws_url:
                self._captured_ws_urls.append(ws_url)

        self._response_handler = _on_response
        self._ws_handler = _on_ws
        self._response_page = page
        page.on("response", _on_response)
        try:
            page.on("websocket", _on_ws)
        except Exception:
            pass

    def collect_captured_sse_events(self) -> tuple[list[dict[str, Any]], int]:
        """Read recorded responses outside the event callback, parsing SSE `data:` frames safely."""
        events: list[dict[str, Any]] = []
        error_count = 0
        for resp in list(self._captured_responses):
            try:
                body = resp.text()
            except Exception:
                error_count += 1
                continue
            for line in str(body or "").splitlines():
                stripped = line.strip()
                if not stripped.startswith("data:"):
                    continue
                payload_str = stripped[5:].strip()
                if not payload_str or payload_str == "[DONE]":
                    continue
                try:
                    raw_obj = json.loads(payload_str)
                except (json.JSONDecodeError, ValueError):
                    continue
                parsed_ev = self.parse_sse_event({"event": "message", "data": raw_obj})
                if parsed_ev is not None:
                    events.append(parsed_ev)
        self._captured_responses = []
        return events, error_count

    @staticmethod
    def redact_storage_state(state: dict[str, Any]) -> dict[str, Any]:
        """Return a redacted copy of Playwright storage_state safe for logs or audit artifacts."""
        cloned = json.loads(json.dumps(state or {}, ensure_ascii=False))
        for cookie in cloned.get("cookies") or []:
            if isinstance(cookie, dict) and "value" in cookie:
                cookie["value"] = "[REDACTED]"
        for origin in cloned.get("origins") or []:
            if not isinstance(origin, dict):
                continue
            for item in origin.get("localStorage") or []:
                if isinstance(item, dict) and "name" in item:
                    k = str(item.get("name") or "").lower()
                    if any(tok in k for tok in ("key", "token", "auth", "secret", "session", "cookie")):
                        item["value"] = "[REDACTED]"
        return cloned

    def _resolve_same_origin_url(self, raw_target: str) -> str:
        """Resolve a relative path or hash against `config.base_url`, rejecting cross-origin targets."""
        base = urllib.parse.urlparse(self.config.base_url)
        target_str = str(raw_target or "").strip()
        if not target_str:
            return self.config.base_url
        parsed = urllib.parse.urlparse(target_str)
        if parsed.scheme or parsed.netloc:
            if parsed.scheme != base.scheme or parsed.netloc.lower() != base.netloc.lower():
                raise ValueError(
                    f"setup_steps goto must be same-origin with {self.config.base_url!r}, got {target_str!r}"
                )
            return target_str
        base_clean = self.config.base_url.rstrip("/")
        if target_str.startswith("/#/"):
            return f"{base_clean}{target_str}"
        if target_str.startswith("#"):
            return f"{base_clean}/{target_str}"
        if target_str.startswith("/"):
            return f"{base.scheme}://{base.netloc}{target_str}"
        return f"{base_clean}/{target_str}"

    def run_setup_steps(self, page: Any, *, model: str = "") -> None:
        """Execute optional declarative `setup_steps` once after login (pure config-driven)."""
        steps = self.profile.get("setup_steps")
        if not isinstance(steps, list) or not steps:
            return
        model_val = str(model or self.config.extra.get("model") or "").strip()
        for step in steps:
            if not isinstance(step, dict):
                continue
            action = str(step.get("action") or "").strip().lower()
            optional = bool(step.get("optional", False))
            if action == "goto":
                url = self._resolve_same_origin_url(str(step.get("url") or ""))
                wait_until = str(step.get("wait_until") or "domcontentloaded")
                page.goto(url, wait_until=wait_until, timeout=min(self.config.timeout_ms, 30_000))
            elif action == "fill":
                sel = str(step.get("selector") or "").strip()
                raw_val = str(step.get("value") or "")
                if ("{model}" in raw_val or "{targetModelLabel}" in raw_val) and not model_val:
                    if optional:
                        continue
                    raise ValueError("setup_steps fill requires non-empty model value")
                val = raw_val.replace("{model}", model_val).replace("{targetModelLabel}", model_val)
                loc = page.locator(sel)
                if loc.count() == 0:
                    if optional:
                        continue
                    raise RuntimeError(f"setup_steps fill selector not found: {sel}")
                loc.first.fill(val)
            elif action == "click":
                sel = str(step.get("selector") or "").strip()
                loc = page.locator(sel)
                if loc.count() == 0:
                    if optional:
                        continue
                    raise RuntimeError(f"setup_steps click selector not found: {sel}")
                loc.first.click()
            elif action == "wait":
                sel = str(step.get("selector") or "").strip()
                ms = step.get("ms")
                if sel:
                    timeout_ms = int(step.get("timeout_ms") or min(self.config.timeout_ms, 20_000))
                    try:
                        page.locator(sel).first.wait_for(state="visible", timeout=timeout_ms)
                    except Exception:
                        if not optional:
                            raise
                elif ms is not None:
                    page.wait_for_timeout(max(0, int(ms)))
            else:
                raise ValueError(f"Unsupported setup_steps action: {action!r}")

    def _safe_extract_last_message(self, page: Any) -> tuple[int, str]:
        msg_sel = self.profile["chat"]["assistant_message_selector"]
        loc = page.locator(msg_sel)
        cnt = loc.count()
        if cnt <= 0:
            return 0, ""
        try:
            text = str(loc.nth(cnt - 1).inner_text(timeout=1500) or "").strip()
        except TypeError:
            text = str(loc.nth(cnt - 1).inner_text() or "").strip()
        except Exception:
            text = ""
        return cnt, text

    def _finalize_captured_trace(self) -> dict[str, Any]:
        """Drain queued HTTP responses once outside callbacks using the shared multi-protocol parser."""
        from agent_eval.core.stream_parsers import parse_response_stream

        sse_cfg = self.profile.get("sse") if isinstance(self.profile.get("sse"), dict) else {}
        configured_proto = str(sse_cfg.get("protocol") or "auto").strip().lower()
        response_mapping = sse_cfg.get("response_mapping") if isinstance(sse_cfg.get("response_mapping"), dict) else None

        requested_models: list[str] = []
        raw_items: list[tuple[str, str]] = []
        sse_err = 0
        for resp in list(self._captured_responses):
            try:
                req = getattr(resp, "request", None)
                post_data = getattr(req, "post_data", None) if req is not None else None
                if post_data:
                    m_name = json.loads(post_data).get("model")
                    if m_name and str(m_name) not in requested_models:
                        requested_models.append(str(m_name))
            except Exception:
                pass
            try:
                headers = getattr(resp, "headers", None) or {}
                ct = str(headers.get("content-type") or headers.get("Content-Type") or "") if isinstance(headers, dict) else ""
                raw_items.append((ct, str(resp.text() or "")))
            except Exception:
                sse_err += 1
        self._captured_responses = []

        tool_calls: list[dict[str, Any]] = []
        retrieval_contexts: list[dict[str, Any]] = []
        retrieval_queries: list[dict[str, Any]] = []
        sse_models_set: set[str] = set()
        sse_delta_count = 0
        detected_proto = configured_proto
        trace_parse_error = ""
        capture_unsupported = ""

        for ct, body in raw_items:
            parsed = parse_response_stream(
                body,
                content_type=ct,
                protocol=configured_proto,
                turn=1,
                response_mapping=response_mapping,
            )
            detected_proto = parsed.protocol
            if parsed.model_id:
                sse_models_set.add(parsed.model_id)
            sse_delta_count += parsed.sse_delta_count
            tool_calls.extend(parsed.tool_calls)
            retrieval_queries.extend(parsed.retrieval_queries)
            retrieval_contexts.extend(parsed.retrieval_contexts)
            if parsed.trace_parse_error and not trace_parse_error:
                trace_parse_error = parsed.trace_parse_error

        if not raw_items and self._captured_ws_urls:
            capture_unsupported = "websocket_not_supported"
            detected_proto = "websocket"

        sse_models = sorted(sse_models_set)
        evidence = (
            "trace"
            if ((sse_delta_count > 0 or tool_calls or retrieval_contexts) and not trace_parse_error and not capture_unsupported)
            else "blackbox"
        )
        trace_obj: dict[str, Any] = {
            "version": 1,
            "evidence": evidence,
            "protocol": detected_proto,
            "endpoint": self.sse_url_pattern(),
            "modelId": (sse_models[0] if sse_models else (requested_models[0] if requested_models else "")),
            "toolCalls": tool_calls,
            "retrievalQueries": retrieval_queries,
            "retrievalContexts": retrieval_contexts,
            "sseDeltaCount": sse_delta_count,
            "sseReadErrors": sse_err,
            "requestedModels": requested_models,
            "sseModels": sse_models,
        }
        if trace_parse_error:
            trace_obj["traceParseError"] = trace_parse_error
        if capture_unsupported:
            trace_obj["captureUnsupported"] = capture_unsupported
        self._last_trace = trace_obj
        return dict(self._last_trace)

    def get_last_trace(self) -> dict[str, Any]:
        """Return cached whitelist trace summary from the last completed/timed-out response."""
        return dict(self._last_trace)

    def send_prompt(self, page: Any, prompt: str) -> None:
        controls = self.profile["controls"]
        chat = self.profile["chat"]
        input_sel = chat["input_selector"]

        new_chat = controls.get("new_chat_selector")
        new_chat_confirm = controls.get("new_chat_confirm_selector")
        if self._turn_index > 0 and new_chat and page.locator(new_chat).count() > 0:
            page.locator(new_chat).first.click()
            page.wait_for_timeout(400)
            if page.locator(input_sel).count() == 0 and new_chat_confirm:
                confirm_loc = page.locator(new_chat_confirm)
                if confirm_loc.count() > 0:
                    confirm_loc.first.click()
                    page.wait_for_timeout(300)
            try:
                page.locator(input_sel).first.wait_for(state="visible", timeout=10_000)
            except Exception:
                pass

        # Capture pre-send baseline before dispatching the new prompt
        self._pre_send_count, self._pre_send_last_text = self._safe_extract_last_message(page)
        self._captured_responses.clear()
        self._captured_ws_urls.clear()
        self._last_trace = {}

        page.locator(input_sel).first.fill(prompt)
        send_sel = chat.get("send_selector")
        if send_sel and page.locator(send_sel).count() > 0:
            page.locator(send_sel).first.click()
        else:
            page.locator(input_sel).first.press("Enter")
        self._turn_index += 1

    def wait_for_response(self, page: Any, timeout_ms: int) -> None:
        chat = self.profile["chat"]
        stop_sel = chat.get("stop_selector")
        grace_ms = max(100, int(chat.get("stop_grace_ms") or 1500))
        if stop_sel:
            loc = page.locator(stop_sel)
            saw_stop = False
            try:
                loc.first.wait_for(state="visible", timeout=min(grace_ms, timeout_ms))
                saw_stop = True
            except Exception:
                saw_stop = False
            if saw_stop:
                try:
                    loc.first.wait_for(state="hidden", timeout=timeout_ms)
                except Exception:
                    pass
        done_sel = chat.get("done_selector")
        if done_sel:
            page.locator(done_sel).first.wait_for(state="attached", timeout=timeout_ms)
            self._finalize_captured_trace()
            return

        # Poll until a NEW assistant message appears (beyond pre-send baseline)
        # and remains unchanged for `idle_wait_ms` (capped by `timeout_ms`).
        idle_ms = max(100, int(chat.get("idle_wait_ms") or 3500))
        poll_ms = max(50, int(chat.get("poll_interval_ms") or 300))
        deadline = time.monotonic() + (max(timeout_ms, poll_ms) / 1000.0)
        last_text = ""
        last_change = time.monotonic()
        saw_new = False

        while time.monotonic() < deadline:
            cnt, cur_text = self._safe_extract_last_message(page)
            if cnt > self._pre_send_count or (cnt > 0 and cur_text and cur_text != self._pre_send_last_text):
                saw_new = True
            if saw_new and cur_text:
                if cur_text != last_text:
                    last_text = cur_text
                    last_change = time.monotonic()
                elif (time.monotonic() - last_change) * 1000.0 >= idle_ms:
                    self._finalize_captured_trace()
                    return
            remaining_ms = max(0, int((deadline - time.monotonic()) * 1000.0))
            if remaining_ms <= 0:
                break
            page.wait_for_timeout(min(poll_ms, remaining_ms))

        self._finalize_captured_trace()
        raise TimeoutError("timeout_waiting_for_stable_dom_answer")

    def extract_answer(self, page: Any) -> str:
        _cnt, text = self._safe_extract_last_message(page)
        return text

    def parse_sse_event(self, raw_event: dict[str, Any]) -> dict[str, Any] | None:
        if not isinstance(raw_event, dict):
            return None
        sse_cfg = self.profile.get("sse", {})
        type_field = str(sse_cfg.get("event_type_field") or "type")
        delta_field = str(sse_cfg.get("delta_field") or "delta")
        event_name = str(raw_event.get("event") or "message").strip().lower()
        data = raw_event.get("data")
        if not isinstance(data, dict):
            return None

        # OpenAI / Open WebUI nested streaming chunk: choices[0].delta.content / model
        choices = data.get("choices")
        if isinstance(choices, list) and choices:
            first = choices[0] if isinstance(choices[0], dict) else {}
            delta_obj = first.get("delta") if isinstance(first.get("delta"), dict) else {}
            if isinstance(delta_obj.get("content"), str) and delta_obj["content"]:
                return {
                    "event": "answer_delta",
                    "data": {
                        "type": "answer_delta",
                        "delta": delta_obj["content"],
                        **({"model": data["model"]} if data.get("model") else {}),
                    },
                }
            if isinstance(delta_obj.get("tool_calls"), list) and delta_obj["tool_calls"]:
                tc = delta_obj["tool_calls"][0]
                fn = tc.get("function") if isinstance(tc.get("function"), dict) else {}
                return {
                    "event": "tool_call",
                    "data": {
                        "type": "tool_call",
                        "callId": str(tc.get("id") or f"call_{tc.get('index', 0)}"),
                        "name": str(fn.get("name") or "tool"),
                        "arguments": fn.get("arguments") or "",
                        "status": "ok",
                    },
                }
            if data.get("model") and not delta_obj.get("content"):
                return {
                    "event": "meta",
                    "data": {"type": "meta", "model": str(data["model"])},
                }

        # Dify workflow / chat SSE events
        dify_event = str(data.get("event") or event_name).strip().lower()
        if dify_event in ("message", "agent_message") and isinstance(data.get("answer"), str):
            return {
                "event": "answer_delta",
                "data": {"type": "answer_delta", "delta": data["answer"]},
            }
        if dify_event == "message_end":
            meta = data.get("metadata") if isinstance(data.get("metadata"), dict) else {}
            retriever = meta.get("retriever_resources")
            if isinstance(retriever, list) and retriever:
                return {
                    "event": "kb_search",
                    "data": {
                        "type": "kb_search",
                        "query": str(data.get("query") or ""),
                        "contexts": [
                            {
                                "fileName": str(r.get("document_name") or r.get("dataset_name") or "kb"),
                                "score": float(r.get("score") or 0.0),
                                "text": str(r.get("content") or "")[:300],
                            }
                            for r in retriever
                            if isinstance(r, dict)
                        ],
                    },
                }
            return {
                "event": "done",
                "data": {"type": "done"},
            }
        if dify_event == "workflow_finished":
            outputs = (data.get("data") or {}).get("outputs") if isinstance(data.get("data"), dict) else None
            if isinstance(outputs, dict) and isinstance(outputs.get("answer"), str):
                return {
                    "event": "answer_delta",
                    "data": {"type": "answer_delta", "delta": outputs["answer"]},
                }
            return {"event": "done", "data": {"type": "done"}}

        # Generic flat-field mapping fallback
        normalized = dict(data)
        if type_field in data and "type" not in normalized:
            normalized["type"] = data[type_field]
        if delta_field in data and "delta" not in normalized:
            normalized["delta"] = data[delta_field]
        return {
            "event": str(raw_event.get("event") or normalized.get("type") or "message"),
            "data": normalized,
        }
