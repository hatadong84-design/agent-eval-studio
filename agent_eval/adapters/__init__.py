"""SiteAdapter registry and factory."""

from __future__ import annotations

from typing import Type

from agent_eval.adapters.base import AdapterConfig, SiteAdapter
from agent_eval.adapters.generic_web import GenericWebAdapter
from agent_eval.adapters.http_agent import HttpAgentAdapter
from agent_eval.adapters.mock_demo import MockDemoAdapter
from agent_eval.adapters.openai_api import OpenAiApiAdapter
from agent_eval.adapters.python_callable import PythonCallableAdapter

_ADAPTER_REGISTRY: dict[str, Type[SiteAdapter]] = {
    "default": MockDemoAdapter,
    "mock_demo": MockDemoAdapter,
    "generic_web": GenericWebAdapter,
    "openai_api": OpenAiApiAdapter,
    "python_callable": PythonCallableAdapter,
    "http_agent": HttpAgentAdapter,
}


def register_adapter(site_key: str, adapter_cls: Type[SiteAdapter]) -> None:
    key = site_key.strip().lower()
    if not key:
        raise ValueError("site_key must be non-empty")
    _ADAPTER_REGISTRY[key] = adapter_cls


def list_registered_adapters() -> list[str]:
    return sorted(_ADAPTER_REGISTRY.keys())


def create_adapter(config: AdapterConfig) -> SiteAdapter:
    key = (config.site_key or "default").strip().lower()
    adapter_cls = _ADAPTER_REGISTRY.get(key)
    if adapter_cls is None:
        available = ", ".join(list_registered_adapters())
        raise KeyError(f"Unknown site_key '{config.site_key}'. Available adapters: {available}")
    return adapter_cls(config)


__all__ = [
    "AdapterConfig",
    "SiteAdapter",
    "MockDemoAdapter",
    "GenericWebAdapter",
    "OpenAiApiAdapter",
    "PythonCallableAdapter",
    "HttpAgentAdapter",
    "register_adapter",
    "list_registered_adapters",
    "create_adapter",
]
