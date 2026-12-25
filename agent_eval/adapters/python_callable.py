"""Local Python callable adapter for direct LangGraph / OpenAI SDK / custom Agent testing."""

from __future__ import annotations

import inspect
import time
from pathlib import Path
from typing import Any, Callable

from agent_eval.adapters.base import AdapterConfig, SiteAdapter
from agent_eval.core.hook_loader import load_python_hook


def _accepts_history(fn: Callable[..., Any]) -> bool:
    try:
        sig = inspect.signature(fn)
    except (TypeError, ValueError):
        return False
    params = list(sig.parameters.values())
    if any(p.kind == inspect.Parameter.VAR_POSITIONAL for p in params):
        return True
    positional = [
        p
        for p in params
        if p.kind in (inspect.Parameter.POSITIONAL_ONLY, inspect.Parameter.POSITIONAL_OR_KEYWORD)
    ]
    return len(positional) >= 2


def _normalize_callable_output(raw: Any) -> dict[str, Any]:
    if hasattr(raw, "answer") and hasattr(raw, "trace"):
        trace = dict(getattr(raw, "trace") or {})
        turns = list(getattr(raw, "turns", None) or [])
        if turns and "turns" not in trace:
            trace["turns"] = turns
        return {
            "answer": str(getattr(raw, "answer") or ""),
            "trace": trace,
            "error": str(getattr(raw, "error", "") or ""),
            "status": str(getattr(raw, "status", "completed") or "completed"),
        }
    if isinstance(raw, dict):
        trace = dict(raw.get("trace") or {}) if isinstance(raw.get("trace"), dict) else {}
        turns = list(raw.get("turns") or []) if isinstance(raw.get("turns"), list) else []
        if turns and "turns" not in trace:
            trace["turns"] = turns
        return {
            "answer": str(raw.get("answer") or ""),
            "trace": trace,
            "error": str(raw.get("error") or ""),
            "status": str(raw.get("status") or "completed"),
        }
    return {
        "answer": str(raw or ""),
        "trace": {"evidence": "trace", "toolCalls": []},
        "error": "",
        "status": "completed",
    }


class PythonCallableAdapter(SiteAdapter):
    """Adapter invoking a local Python function `(prompt)` or `(prompt, history)`.

    String targets (`"pkg.mod:fn"` or `"path/to/agent.py:fn"`) are fail-closed
    and require `config.extra["allow_python_hooks"] = True` (`--allow-python-hooks`).
    Direct Python callables passed in-process bypass the string loader.
    """

    site_key = "python_callable"
    requires_browser = False

    def __init__(self, config: AdapterConfig) -> None:
        super().__init__(config)
        extra = config.extra or {}
        target = extra.get("target") or extra.get("callable") or config.base_url
        if callable(target):
            self._fn: Callable[..., Any] = target
        elif isinstance(target, str) and target.strip():
            allow_hooks = bool(extra.get("allow_python_hooks", False))
            base_dir_raw = extra.get("base_dir")
            base_dir = Path(str(base_dir_raw)) if base_dir_raw else None
            self._fn = load_python_hook(
                target.strip(),
                allow_python_hooks=allow_hooks,
                base_dir=base_dir,
            )
        else:
            raise ValueError("python_callable adapter requires a callable or 'module:func' / 'file.py:func' target")
        self._takes_history = _accepts_history(self._fn)
        self._history: list[dict[str, Any]] = []
        self._last_answer = ""
        self._last_trace: dict[str, Any] = {}
        self._last_error = ""
        self._last_status = "completed"

    def reset_conversation(self) -> None:
        self._history = []
        self._last_answer = ""
        self._last_trace = {}
        self._last_error = ""
        self._last_status = "completed"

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
        return {"modelId": model_key or "python_callable", "reasoningEffort": reasoning_effort}

    def invoke_turn(self, prompt: str, history: list[dict[str, Any]] | None = None) -> dict[str, Any]:
        t0 = time.perf_counter()
        active_history = list(self._history if history is None else history)
        raw = self._fn(prompt, active_history) if self._takes_history else self._fn(prompt)
        out = _normalize_callable_output(raw)
        out["elapsed"] = round(time.perf_counter() - t0, 3)
        self._last_answer = out["answer"]
        self._last_trace = out["trace"]
        self._last_error = out["error"]
        self._last_status = out["status"]
        if history is None:
            self._history.append({"role": "user", "content": prompt})
            self._history.append({"role": "assistant", "content": out["answer"]})
        return out

    def send_prompt(self, page: Any, prompt: str) -> None:
        self.invoke_turn(prompt)

    def wait_for_response(self, page: Any, timeout_ms: int) -> None:
        return None

    def extract_answer(self, page: Any) -> str:
        return self._last_answer

    def parse_sse_event(self, raw_event: dict[str, Any]) -> dict[str, Any] | None:
        return None
