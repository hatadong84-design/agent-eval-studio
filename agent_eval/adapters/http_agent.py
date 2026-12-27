"""Generic custom REST HTTP Agent adapter (non-OpenAI, non-browser endpoints)."""

from __future__ import annotations

import json
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from typing import Any

from agent_eval.adapters.base import AdapterConfig, SiteAdapter
from agent_eval.core.config import expand_env_vars
from agent_eval.core.http_retry import urlopen_with_retry
from agent_eval.core.state_hooks import get_by_dot_path
from agent_eval.core.stream_parsers import parse_response_stream


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Block HTTP redirects to enforce optional `allowed_hosts` strictly."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: ANN001
        return None


def _render_body_template(value: Any, *, prompt: str, session_id: str, history: list[dict[str, Any]]) -> Any:
    if isinstance(value, str):
        if value == "{history}":
            return history
        return value.replace("{prompt}", prompt).replace("{session_id}", session_id)
    if isinstance(value, dict):
        return {
            k: _render_body_template(v, prompt=prompt, session_id=session_id, history=history)
            for k, v in value.items()
        }
    if isinstance(value, list):
        return [_render_body_template(item, prompt=prompt, session_id=session_id, history=history) for item in value]
    return value


class HttpAgentAdapter(SiteAdapter):
    """Calls any custom JSON HTTP Agent endpoint with configurable request/response mappings."""

    site_key = "http_agent"
    requires_browser = False

    def __init__(self, config: AdapterConfig) -> None:
        super().__init__(config)
        extra = config.extra or {}
        http_cfg = extra.get("http") if isinstance(extra.get("http"), dict) else extra
        self.url = str(http_cfg.get("url") or config.base_url or "").strip()
        if not self.url:
            raise ValueError("http_agent adapter requires target.base_url or target.http.url")
        self.method = str(http_cfg.get("method") or "POST").upper()
        self.raw_headers: dict[str, str] = {
            str(k): str(v) for k, v in (http_cfg.get("headers") or {}).items()
        }
        self.body_template: Any = (
            http_cfg["body_template"]
            if "body_template" in http_cfg
            else {"message": "{prompt}", "session_id": "{session_id}"}
        )
        self.answer_path = str(http_cfg.get("answer_path") or "").strip()
        self.tool_calls_path = str(http_cfg.get("tool_calls_path") or "").strip()
        self.session_id_path = str(http_cfg.get("session_id_path") or "").strip()
        self.protocol = str(http_cfg.get("protocol") or "").strip()
        self.event_mapping = http_cfg.get("event_mapping") if isinstance(http_cfg.get("event_mapping"), dict) else None
        raw_hosts = http_cfg.get("allowed_hosts")
        self.allowed_hosts: set[str] | None = (
            {str(h).strip().lower() for h in raw_hosts if str(h).strip()}
            if isinstance(raw_hosts, list) and len(raw_hosts) > 0
            else None
        )
        self.max_retries = max(0, int(http_cfg.get("max_retries", extra.get("max_retries", 2))))
        self._sleep_fn = extra.get("_sleep_fn", time.sleep)
        self._session_id = ""
        self._history: list[dict[str, Any]] = []
        self._last_answer = ""
        self._last_trace: dict[str, Any] = {}

    def _validate_url(self, raw_url: str) -> str:
        parsed = urllib.parse.urlparse(raw_url)
        if parsed.scheme not in ("http", "https"):
            raise ValueError(f"http_agent URL scheme must be http/https, got {parsed.scheme!r}")
        if not parsed.hostname:
            raise ValueError(f"http_agent URL missing hostname: {raw_url!r}")
        if self.allowed_hosts is not None and parsed.hostname.lower() not in self.allowed_hosts:
            raise ValueError(f"http_agent host {parsed.hostname!r} not in allowed_hosts")
        return raw_url

    def reset_conversation(self) -> None:
        self._session_id = f"aes-{uuid.uuid4().hex[:12]}"
        self._history = []
        self._last_answer = ""
        self._last_trace = {}

    def get_last_trace(self) -> dict[str, Any]:
        return dict(self._last_trace) if isinstance(self._last_trace, dict) else {}

    def login(self, page: Any, config: AdapterConfig) -> bool:
        return True

    def select_model_and_effort(
        self,
        page: Any,
        model_key: str,
        reasoning_effort: str,
    ) -> dict[str, str]:
        return {"modelId": model_key or "http_agent", "reasoningEffort": reasoning_effort}

    def invoke_turn(self, prompt: str, history: list[dict[str, Any]] | None = None) -> dict[str, Any]:
        t0 = time.perf_counter()
        if not self._session_id:
            self._session_id = f"aes-{uuid.uuid4().hex[:12]}"
        active_history = list(self._history if history is None else history)
        url = self._validate_url(self.url)
        headers = expand_env_vars(self.raw_headers, strict=True)
        headers.setdefault("Content-Type", "application/json; charset=utf-8")
        payload = _render_body_template(
            self.body_template,
            prompt=prompt,
            session_id=self._session_id,
            history=active_history,
        )
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8") if self.method in ("POST", "PUT", "PATCH") else None
        timeout_sec = max(5.0, self.config.timeout_ms / 1000.0)
        opener = urllib.request.build_opener(_NoRedirectHandler) if self.allowed_hosts is not None else urllib.request.build_opener()
        try:
            resp_headers, raw_text = urlopen_with_retry(
                lambda: urllib.request.Request(url, data=data, headers=headers, method=self.method),
                opener=opener.open,
                timeout=timeout_sec,
                max_retries=self.max_retries,
                sleep_fn=self._sleep_fn,
            )
            ct = resp_headers.get("content-type", "").lower()
        except urllib.error.HTTPError as exc:
            if 300 <= int(exc.code) < 400 and self.allowed_hosts is not None:
                raise ValueError(
                    f"http_agent HTTP redirect blocked ({exc.code}) for allowed_hosts safety"
                ) from exc
            detail = exc.read().decode("utf-8", errors="replace")[:300]
            raise RuntimeError(f"HTTP {exc.code} from {url}: {detail}") from exc

        stripped = raw_text.lstrip()
        is_sse = (
            "text/event-stream" in ct
            or self.protocol == "custom_sse"
            or stripped.startswith("data:")
            or stripped.startswith("event:")
        )
        if is_sse:
            parsed_stream = parse_response_stream(
                raw_text,
                content_type=ct or "text/event-stream",
                protocol=self.protocol or ("custom_sse" if self.event_mapping else ""),
                event_mapping=self.event_mapping,
            )
            answer = parsed_stream.answer_text()
            trace = parsed_stream.to_trace_dict(endpoint=url)
            trace["sessionId"] = self._session_id
        else:
            parsed = json.loads(raw_text) if raw_text.strip() else {}
            if self.session_id_path:
                found_sid, sid_val = get_by_dot_path(parsed, self.session_id_path)
                if found_sid and sid_val:
                    self._session_id = str(sid_val)

            answer = ""
            if self.answer_path:
                found_ans, ans_val = get_by_dot_path(parsed, self.answer_path)
                answer = str(ans_val) if found_ans and ans_val is not None else ""
            elif isinstance(parsed, dict):
                for key in ("answer", "reply", "content", "text", "message"):
                    if parsed.get(key) is not None:
                        answer = str(parsed[key])
                        break
            else:
                answer = str(parsed)

            tool_calls: list[dict[str, Any]] = []
            if self.tool_calls_path:
                found_tc, tc_val = get_by_dot_path(parsed, self.tool_calls_path)
                if found_tc and isinstance(tc_val, list):
                    tool_calls = [dict(x) for x in tc_val if isinstance(x, dict)]
            elif isinstance(parsed, dict):
                raw_tc = parsed.get("tool_calls") or parsed.get("toolCalls")
                if isinstance(raw_tc, list):
                    tool_calls = [dict(x) for x in raw_tc if isinstance(x, dict)]

            trace = {
                "evidence": "trace",
                "protocol": "json",
                "sessionId": self._session_id,
                "toolCalls": tool_calls,
                "retrievalQueries": [],
                "retrievalContexts": [],
            }
        self._last_answer = answer
        self._last_trace = trace
        if history is None:
            self._history.append({"role": "user", "content": prompt})
            self._history.append({"role": "assistant", "content": answer})
        return {
            "answer": answer,
            "trace": trace,
            "elapsed": round(time.perf_counter() - t0, 3),
            "status": "completed",
            "error": "",
        }

    def send_prompt(self, page: Any, prompt: str) -> None:
        self.invoke_turn(prompt)

    def wait_for_response(self, page: Any, timeout_ms: int) -> None:
        return None

    def extract_answer(self, page: Any) -> str:
        return self._last_answer

    def parse_sse_event(self, raw_event: dict[str, Any]) -> dict[str, Any] | None:
        return None
