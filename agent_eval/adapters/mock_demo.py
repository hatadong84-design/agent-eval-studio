"""Built-in SiteAdapter for the local `/demo-agent` showcase web application."""

from __future__ import annotations

import json
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

from agent_eval.adapters.base import AdapterConfig, SiteAdapter


class MockDemoAdapter(SiteAdapter):
    """Drives `http://localhost:3000/demo-agent` with real Playwright clicks & SSE capture."""

    site_key = "mock_demo"
    state_source_name = "demo_agent_state_api"

    def _base_origin(self) -> str:
        parsed = urllib.parse.urlparse(self.config.base_url)
        scheme = parsed.scheme or "http"
        netloc = parsed.netloc or "localhost:3000"
        return f"{scheme}://{netloc}"

    def sse_url_pattern(self) -> str:
        return "/demo-agent/api/chat/stream"

    def login(self, page: Any, config: AdapterConfig) -> bool:
        target_url = config.base_url.strip() or "http://localhost:3000/demo-agent"
        page.goto(target_url, wait_until="domcontentloaded", timeout=min(config.timeout_ms, 30_000))
        page.wait_for_load_state("networkidle", timeout=15_000)

        # Already logged in?
        if page.locator('[data-testid="chat-input"]').is_visible():
            return True

        login_user = config.login_user.strip() or "demo"
        login_pass = config.login_pass.strip() or "demo123"
        page.locator('[data-testid="login-username"]').fill(login_user)
        page.locator('[data-testid="login-password"]').fill(login_pass)
        page.locator('[data-testid="login-submit"]').click()
        page.locator('[data-testid="chat-input"]').wait_for(state="visible", timeout=15_000)
        return True

    def select_model_and_effort(
        self,
        page: Any,
        model_key: str,
        reasoning_effort: str,
    ) -> dict[str, str]:
        actual_model = ""
        actual_effort = ""

        model_sel = page.locator('[data-testid="model-select"]')
        if model_key and model_sel.count() > 0:
            model_sel.select_option(model_key)
        if model_sel.count() > 0:
            actual_model = str(model_sel.input_value() or "")

        effort_sel = page.locator('[data-testid="effort-select"]')
        if reasoning_effort and effort_sel.count() > 0:
            effort_sel.select_option(reasoning_effort)
        if effort_sel.count() > 0:
            actual_effort = str(effort_sel.input_value() or "")

        return {
            "modelId": actual_model or model_key,
            "reasoningEffort": actual_effort or reasoning_effort,
        }

    def send_prompt(self, page: Any, prompt: str) -> None:
        # Reset conversation between independent test cases so history never bleeds
        reset_btn = page.locator('[data-testid="new-chat-btn"]')
        if reset_btn.count() > 0 and reset_btn.is_visible():
            reset_btn.click()
        box = page.locator('[data-testid="chat-input"]')
        box.fill(prompt)
        page.locator('[data-testid="send-btn"]').click()

    def wait_for_response(self, page: Any, timeout_ms: int) -> None:
        page.locator('[data-testid="stream-status"][data-state="done"]').wait_for(
            state="attached",
            timeout=timeout_ms,
        )

    def extract_answer(self, page: Any) -> str:
        bubbles = page.locator('[data-testid="assistant-message"]')
        count = bubbles.count()
        if count == 0:
            return ""
        return str(bubbles.nth(count - 1).inner_text() or "").strip()

    def parse_sse_event(self, raw_event: dict[str, Any]) -> dict[str, Any] | None:
        if not isinstance(raw_event, dict):
            return None
        event_name = str(raw_event.get("event") or "message").strip().lower()
        data = raw_event.get("data")
        if not isinstance(data, dict):
            return None
        return {"event": event_name, "data": data}

    def read_target_state(self, target_id: str) -> dict[str, Any] | None:
        if not target_id:
            return None
        url = f"{self._base_origin()}/demo-agent/api/targets/{urllib.parse.quote(target_id)}"
        try:
            with urllib.request.urlopen(url, timeout=10) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            body = exc.read().decode("utf-8", errors="ignore")
            try:
                parsed = json.loads(body)
            except json.JSONDecodeError:
                parsed = {"message": body}
            return {"ok": False, "status": exc.code, "error": parsed}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def restore_target_state(self, target_id: str, value: int) -> dict[str, Any] | None:
        if not target_id:
            return None
        url = f"{self._base_origin()}/demo-agent/api/targets/{urllib.parse.quote(target_id)}/reset"
        payload = json.dumps({"level": int(value)}).encode("utf-8")
        req = urllib.request.Request(
            url,
            data=payload,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except Exception as exc:
            return {"ok": False, "error": str(exc)}
