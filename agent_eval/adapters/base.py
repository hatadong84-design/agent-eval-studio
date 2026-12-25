"""Abstract SiteAdapter contract for black-box Web AI Agent evaluation."""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any


@dataclass
class AdapterConfig:
    """Runtime configuration passed to every SiteAdapter instance."""

    site_key: str
    base_url: str
    login_user: str = ""
    login_pass: str = ""
    timeout_ms: int = 120_000
    extra: dict[str, Any] = field(default_factory=dict)


class SiteAdapter(ABC):
    """Standard lifecycle interface for driving any Web-based AI Agent via Playwright or HTTP."""

    site_key: str = "base"
    requires_browser: bool = True

    def __init__(self, config: AdapterConfig) -> None:
        self.config = config

    def get_last_trace(self) -> dict[str, Any]:
        """Return canonical trace captured during the most recent `send_prompt` call."""
        return {}

    @abstractmethod
    def login(self, page: Any, config: AdapterConfig) -> bool:
        """Ensure the browser page is authenticated and ready on the chat UI."""

    @abstractmethod
    def select_model_and_effort(
        self,
        page: Any,
        model_key: str,
        reasoning_effort: str,
    ) -> dict[str, str]:
        """Switch target model & reasoning effort on UI and return actual applied values."""

    @abstractmethod
    def send_prompt(self, page: Any, prompt: str) -> None:
        """Input prompt text into the agent chat box and submit."""

    @abstractmethod
    def wait_for_response(self, page: Any, timeout_ms: int) -> None:
        """Wait until the agent finishes streaming its latest reply."""

    @abstractmethod
    def extract_answer(self, page: Any) -> str:
        """Extract the final rendered assistant answer text from the DOM."""

    @abstractmethod
    def parse_sse_event(self, raw_event: dict[str, Any]) -> dict[str, Any] | None:
        """Normalize a single site-specific SSE event into canonical trace event format."""

    def sse_url_pattern(self) -> str:
        """Substring or regex used by Playwright response listener to capture SSE traffic."""
        return "/api/chat/stream"

    def read_target_state(self, target_id: str) -> dict[str, Any] | None:
        """Optional state-readback hook for controlled write-operation verification."""
        return None

    def restore_target_state(self, target_id: str, value: int) -> dict[str, Any] | None:
        """Optional state-restore hook after controlled write tests."""
        return None
