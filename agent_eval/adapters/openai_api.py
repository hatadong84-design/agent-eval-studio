"""OpenAI-compatible HTTP/SSE API adapter for headless Agent evaluation."""

from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.request
from typing import Any

from agent_eval.adapters.base import AdapterConfig, SiteAdapter
from agent_eval.core.config import expand_env_vars
from agent_eval.core.http_retry import urlopen_with_retry


class OpenAiApiAdapter(SiteAdapter):
    """Calls any OpenAI-compatible `/chat/completions` endpoint with SSE streaming support.

    Configure via `config.base_url` (precedence: explicit `config.base_url` >
    `LLM_BASE_URL` > `OPENAI_BASE_URL` > `BASE_URL` > `https://api.openai.com/v1`),
    `config.extra["model"]` (or env `LLM_MODEL`), and `config.extra["api_key"]`
    (or env `LLM_API_KEY`).
    """

    site_key = "openai_api"
    requires_browser = False

    def __init__(self, config: AdapterConfig) -> None:
        super().__init__(config)
        self.base_url = (
            str(config.base_url or "").strip()
            or os.environ.get("LLM_BASE_URL", "").strip()
            or os.environ.get("OPENAI_BASE_URL", "").strip()
            or os.environ.get("BASE_URL", "").strip()
            or "https://api.openai.com/v1"
        )
        self.model = str(
            config.extra.get("model") or os.environ.get("LLM_MODEL") or "gpt-4o-mini"
        ).strip()
        self.api_key = str(
            config.extra.get("api_key") or os.environ.get("LLM_API_KEY") or ""
        ).strip()
        self.system_prompt = str(config.extra.get("system_prompt") or "").strip()
        self.stream = bool(config.extra.get("stream", True))
        raw_headers = config.extra.get("headers")
        self.raw_headers: dict[str, str] = (
            {str(k): str(v) for k, v in raw_headers.items()}
            if isinstance(raw_headers, dict)
            else {}
        )
        self.temperature = config.extra.get("temperature")
        self.tools = config.extra.get("tools")
        self.max_retries = max(0, int(config.extra.get("max_retries", 2)))
        self._sleep_fn = config.extra.get("_sleep_fn", time.sleep)
        self._last_answer = ""
        self._last_trace: dict[str, Any] = {}
        self._history: list[dict[str, Any]] = []

    def reset_conversation(self) -> None:
        self._history = []
        self._last_answer = ""
        self._last_trace = {}

    def get_last_trace(self) -> dict[str, Any]:
        return dict(self._last_trace) if isinstance(self._last_trace, dict) else {}

    def sse_url_pattern(self) -> str:
        return "/chat/completions"

    def login(self, page: Any, config: AdapterConfig) -> bool:
        return True

    def select_model_and_effort(
        self,
        page: Any,
        model_key: str,
        reasoning_effort: str,
    ) -> dict[str, str]:
        if model_key:
            self.model = model_key.strip()
        return {"modelId": self.model, "reasoningEffort": reasoning_effort}

    def invoke_turn(self, prompt: str, history: list[dict[str, Any]] | None = None) -> dict[str, Any]:
        active_history = list(self._history if history is None else history)
        result = self.invoke_chat_completions(prompt, history=active_history)
        self._last_answer = result["answer"]
        self._last_trace = result["trace"]
        if history is None:
            self._history.append({"role": "user", "content": prompt})
            self._history.append({"role": "assistant", "content": self._last_answer})
        return {
            "answer": self._last_answer,
            "trace": self._last_trace,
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
        if not isinstance(raw_event, dict):
            return None
        data = raw_event.get("data")
        if not isinstance(data, dict):
            return None
        choices = data.get("choices")
        if not isinstance(choices, list) or not choices:
            return None
        delta = choices[0].get("delta") if isinstance(choices[0], dict) else {}
        if not isinstance(delta, dict):
            delta = {}
        return {
            "event": "answer_delta",
            "data": {"type": "answer_delta", "delta": str(delta.get("content") or "")},
        }

    def parse_chat_sse(self, raw_sse: str) -> dict[str, Any]:
        """Parse OpenAI-compatible SSE stream into canonical answer + trace structure."""
        answer_chunks: list[str] = []
        tool_buffers: dict[int, dict[str, Any]] = {}
        model_id = self.model

        for raw_line in (raw_sse or "").splitlines():
            line = raw_line.strip()
            if not line or not line.startswith("data:"):
                continue
            payload_str = line[5:].strip()
            if not payload_str or payload_str == "[DONE]":
                continue
            try:
                payload = json.loads(payload_str)
            except json.JSONDecodeError:
                continue
            if not isinstance(payload, dict):
                continue
            if payload.get("model"):
                model_id = str(payload["model"])
            choices = payload.get("choices")
            if not isinstance(choices, list) or not choices:
                continue
            choice = choices[0]
            if not isinstance(choice, dict):
                continue
            delta = choice.get("delta")
            if not isinstance(delta, dict):
                continue

            content = delta.get("content")
            if isinstance(content, str) and content:
                answer_chunks.append(content)

            for tc in delta.get("tool_calls") or []:
                if not isinstance(tc, dict):
                    continue
                idx = int(tc.get("index") or 0)
                buf = tool_buffers.setdefault(
                    idx,
                    {
                        "callId": str(tc.get("id") or f"call_{idx}"),
                        "name": "",
                        "arguments": "",
                        "status": "ok",
                    },
                )
                if tc.get("id"):
                    buf["callId"] = str(tc["id"])
                fn = tc.get("function")
                if isinstance(fn, dict):
                    if fn.get("name"):
                        buf["name"] += str(fn["name"])
                    if fn.get("arguments"):
                        buf["arguments"] += str(fn["arguments"])

        tool_calls = [tool_buffers[i] for i in sorted(tool_buffers.keys())]
        return {
            "answer": "".join(answer_chunks).strip(),
            "modelId": model_id,
            "trace": {
                "evidence": "trace",
                "modelId": model_id,
                "toolCalls": tool_calls,
                "retrievalQueries": [],
                "retrievalContexts": [],
            },
        }

    def parse_chat_json(self, raw_json: str) -> dict[str, Any]:
        """Parse non-streaming OpenAI-compatible JSON completion response."""
        data = json.loads(raw_json) if (raw_json or "").strip() else {}
        model_id = str(data.get("model") or self.model)
        choices = data.get("choices") if isinstance(data.get("choices"), list) else []
        msg = choices[0].get("message") if choices and isinstance(choices[0], dict) else {}
        if not isinstance(msg, dict):
            msg = {}
        content = str(msg.get("content") or "").strip()
        tool_calls: list[dict[str, Any]] = []
        for idx, tc in enumerate(msg.get("tool_calls") or []):
            if not isinstance(tc, dict):
                continue
            fn = tc.get("function") if isinstance(tc.get("function"), dict) else {}
            tool_calls.append(
                {
                    "callId": str(tc.get("id") or f"call_{idx}"),
                    "name": str(fn.get("name") or tc.get("name") or ""),
                    "arguments": fn.get("arguments") if "arguments" in fn else tc.get("arguments", ""),
                    "status": "ok",
                }
            )
        return {
            "answer": content,
            "modelId": model_id,
            "trace": {
                "evidence": "trace",
                "modelId": model_id,
                "toolCalls": tool_calls,
                "retrievalQueries": [],
                "retrievalContexts": [],
            },
        }

    def invoke_chat_completions(
        self,
        prompt: str,
        *,
        history: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        """Send a streaming or non-streaming POST request to `{base_url}/chat/completions`."""
        endpoint = self.base_url.rstrip("/")
        if not endpoint.endswith("/chat/completions"):
            endpoint = f"{endpoint}/chat/completions"

        messages: list[dict[str, str]] = []
        if self.system_prompt:
            messages.append({"role": "system", "content": self.system_prompt})
        for msg in history or []:
            if isinstance(msg, dict) and msg.get("role") and msg.get("content") is not None:
                messages.append({"role": str(msg["role"]), "content": str(msg["content"])})
        messages.append({"role": "user", "content": prompt})

        payload: dict[str, Any] = {
            "model": self.model,
            "messages": messages,
            "stream": self.stream,
        }
        if self.temperature is not None:
            payload["temperature"] = self.temperature
        if self.tools is not None:
            payload["tools"] = self.tools

        body = json.dumps(payload).encode("utf-8")

        headers: dict[str, str] = expand_env_vars(self.raw_headers, strict=True) if self.raw_headers else {}
        headers.setdefault("Content-Type", "application/json")
        if self.stream:
            headers.setdefault("Accept", "text/event-stream")
        else:
            headers.setdefault("Accept", "application/json")
        if self.api_key and "Authorization" not in headers:
            headers["Authorization"] = f"Bearer {self.api_key}"

        timeout_sec = max(10.0, self.config.timeout_ms / 1000.0)
        try:
            resp_headers, raw_text = urlopen_with_retry(
                lambda: urllib.request.Request(endpoint, data=body, headers=headers, method="POST"),
                timeout=timeout_sec,
                max_retries=self.max_retries,
                sleep_fn=self._sleep_fn,
            )
            ct = resp_headers.get("content-type", "").lower()
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", errors="replace")[:300]
            raise RuntimeError(f"HTTP {exc.code} from {endpoint}: {detail}") from exc

        stripped = raw_text.lstrip()
        if (not self.stream and "text/event-stream" not in ct) or (
            "application/json" in ct and not stripped.startswith("data:")
        ):
            return self.parse_chat_json(raw_text)
        return self.parse_chat_sse(raw_text)
