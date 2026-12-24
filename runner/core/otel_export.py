"""Experimental OTLP-compatible JSON mapping aligned with OpenTelemetry GenAI SemConv.

Reference repository: `open-telemetry/semantic-conventions-genai` (split out from core
`open-telemetry/semantic-conventions` around v1.42.0; independently versioned starting at `v0.1.0`).
Status: `development` / `experimental` — attribute names may evolve upstream.
"""

from __future__ import annotations

import hashlib
import time
from typing import Any

GENAI_SEMCONV_REPO = "open-telemetry/semantic-conventions-genai"
GENAI_SEMCONV_VERSION = "v0.1.0-dev"
GENAI_SCHEMA_URL = "https://opentelemetry.io/schemas/semconv-genai-dev/0.1.0-dev"


def _stable_id(seed: str, length: int = 16) -> str:
    return hashlib.sha256(seed.encode("utf-8")).hexdigest()[:length]


def trace_to_otel_genai_json(
    trace: dict[str, Any],
    *,
    request_model: str = "",
    response_model: str | None = None,
    input_tokens: int | None = None,
    output_tokens: int | None = None,
    latency_ms: float = 0.0,
    trace_id: str | None = None,
    service_name: str = "agent-eval-studio",
) -> dict[str, Any]:
    """Convert an Agent Eval Studio v1 trace into an experimental OTLP-compatible JSON Span tree."""
    t_now_ns = time.time_ns()
    dur_ns = max(0, int(float(latency_ms) * 1_000_000))
    tid = trace_id or _stable_id(f"{request_model}:{t_now_ns}:{trace.get('endpoint', '')}", 32)
    root_span_id = _stable_id(f"{tid}:root", 16)

    root_attrs: dict[str, Any] = {
        "gen_ai.operation.name": "chat",
        "gen_ai.request.model": request_model or str(trace.get("modelId") or ""),
        "server.address": str(trace.get("endpoint") or ""),
        "aes.evidence.mode": str(trace.get("evidence") or "trace"),
    }
    if response_model:
        root_attrs["gen_ai.response.model"] = response_model
    if input_tokens is not None:
        root_attrs["gen_ai.usage.input_tokens"] = int(input_tokens)
    if output_tokens is not None:
        root_attrs["gen_ai.usage.output_tokens"] = int(output_tokens)

    spans: list[dict[str, Any]] = [
        {
            "traceId": tid,
            "spanId": root_span_id,
            "name": f"chat {root_attrs['gen_ai.request.model'] or 'agent'}",
            "kind": "SPAN_KIND_CLIENT",
            "startTimeUnixNano": str(t_now_ns - dur_ns),
            "endTimeUnixNano": str(t_now_ns),
            "attributes": root_attrs,
            "events": [
                {
                    "name": "gen_ai.retrieval.context",
                    "attributes": {
                        "fileName": str(ctx.get("fileName") or ""),
                        "score": float(ctx.get("score") or 0.0),
                    },
                }
                for ctx in (trace.get("retrievalContexts") or [])
                if isinstance(ctx, dict)
            ],
        }
    ]

    for idx, tc in enumerate(trace.get("toolCalls") or [], start=1):
        if not isinstance(tc, dict):
            continue
        t_name = str(tc.get("name") or "tool")
        call_id = str(tc.get("callId") or f"call_{idx}")
        spans.append(
            {
                "traceId": tid,
                "spanId": _stable_id(f"{tid}:tool:{idx}:{call_id}", 16),
                "parentSpanId": root_span_id,
                "name": f"execute_tool {t_name}",
                "kind": "SPAN_KIND_INTERNAL",
                "startTimeUnixNano": str(t_now_ns - dur_ns),
                "endTimeUnixNano": str(t_now_ns),
                "attributes": {
                    "gen_ai.operation.name": "execute_tool",
                    "gen_ai.tool.name": t_name,
                    "gen_ai.tool.call.id": call_id,
                    "aes.tool.status": str(tc.get("status") or "ok"),
                    "aes.tool.turn": int(tc.get("turn") or 1),
                },
            }
        )

    return {
        "metadata": {
            "mappingType": "otlp-compatible-json",
            "stability": "experimental",
            "semconvRepo": GENAI_SEMCONV_REPO,
            "semconvVersion": GENAI_SEMCONV_VERSION,
            "schemaUrl": GENAI_SCHEMA_URL,
            "serviceName": service_name,
            "note": (
                "Experimental flattened JSON mapping aligned with open-telemetry/semantic-conventions-genai "
                "(attributes use plain JSON objects, NOT OTLP KeyValue arrays); NOT directly ingestible by an OTLP collector."
            ),
        },
        "spans": spans,
    }
