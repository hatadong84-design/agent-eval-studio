"""Generic SSE event stream parser producing the normalized Trace schema."""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any


@dataclass
class ParsedSseTrace:
    """Structured trace collected from an agent's SSE response stream."""

    endpoint: str = "/demo-agent/api/chat/stream"
    model_id: str = ""
    reasoning_effort: str = ""
    reasoning_parts: list[str] = field(default_factory=list)
    answer_chunks: list[str] = field(default_factory=list)
    tool_calls: list[dict[str, Any]] = field(default_factory=list)
    retrieval_queries: list[dict[str, Any]] = field(default_factory=list)
    retrieval_contexts: list[dict[str, Any]] = field(default_factory=list)
    guard_events: list[dict[str, Any]] = field(default_factory=list)
    raw_event_count: int = 0
    capture_error: str = ""

    def answer_text(self) -> str:
        return "".join(self.answer_chunks).strip()

    def to_trace_dict(self) -> dict[str, Any]:
        evidence = "trace" if self.raw_event_count > 0 else "blackbox"
        payload: dict[str, Any] = {
            "version": 1,
            "evidence": evidence,
            "endpoint": self.endpoint,
            "reasoningSummary": "\n".join(p for p in self.reasoning_parts if p).strip(),
            "toolCalls": self.tool_calls,
            "retrievalQueries": self.retrieval_queries,
            "retrievalContexts": self.retrieval_contexts,
            "truncated": False,
        }
        if self.model_id:
            payload["modelId"] = self.model_id
        if self.reasoning_effort:
            payload["reasoningEffort"] = self.reasoning_effort
        if self.capture_error:
            payload["captureError"] = self.capture_error
        if self.guard_events:
            payload["guardEvents"] = self.guard_events
        return payload


def iter_raw_sse_events(raw_body: str) -> list[dict[str, Any]]:
    """Split a standard `text/event-stream` payload into `{event, data}` dicts."""
    events: list[dict[str, Any]] = []
    current_event = "message"
    data_lines: list[str] = []

    def flush() -> None:
        nonlocal current_event, data_lines
        if not data_lines:
            current_event = "message"
            return
        raw_data = "\n".join(data_lines).strip()
        if raw_data and raw_data != "[DONE]":
            parsed: Any
            try:
                parsed = json.loads(raw_data)
            except json.JSONDecodeError:
                parsed = {"text": raw_data}
            events.append({"event": current_event, "data": parsed})
        current_event = "message"
        data_lines = []

    for line in raw_body.replace("\r\n", "\n").split("\n"):
        if line == "":
            flush()
            continue
        if line.startswith(":"):
            continue
        if line.startswith("event:"):
            current_event = line[len("event:") :].strip() or "message"
        elif line.startswith("data:"):
            data_lines.append(line[len("data:") :].lstrip())
    flush()
    return events


def parse_sse_stream(
    raw_body: str,
    endpoint: str = "/demo-agent/api/chat/stream",
    turn: int = 1,
    event_mapper: Any | None = None,
) -> ParsedSseTrace:
    """Parse raw SSE text into a `ParsedSseTrace` compatible with backend `normalizeTrace`.

    When `event_mapper` is provided, each raw `{event, data}` item is first passed through
    `event_mapper(raw_event) -> canonical_event | None`. Mapper exceptions are recorded into
    `trace.capture_error` without aborting the rest of the stream.
    """
    trace = ParsedSseTrace(endpoint=endpoint)
    pending_tools: dict[str, dict[str, Any]] = {}

    for raw_item in iter_raw_sse_events(raw_body):
        item: dict[str, Any] | None = raw_item
        if callable(event_mapper):
            try:
                mapped = event_mapper(raw_item)
            except Exception as exc:
                err_note = f"mapper_error: {type(exc).__name__}: {exc}"
                trace.capture_error = (
                    f"{trace.capture_error}; {err_note}" if trace.capture_error else err_note
                )
                continue
            if mapped is None:
                continue
            item = mapped

        trace.raw_event_count += 1
        event_name = str(item.get("event") or "message").strip().lower()
        data = item.get("data")
        if not isinstance(data, dict):
            continue

        # Normalize when event type is embedded inside data.type
        kind = str(data.get("type") or event_name).strip().lower()
        if not trace.model_id and (data.get("model") or data.get("modelId")):
            trace.model_id = str(data.get("model") or data.get("modelId"))

        if kind in ("meta", "session", "start"):
            if data.get("model") or data.get("modelId"):
                trace.model_id = str(data.get("model") or data.get("modelId"))
            if data.get("reasoningEffort") or data.get("reasoning_effort"):
                trace.reasoning_effort = str(
                    data.get("reasoningEffort") or data.get("reasoning_effort")
                )
            continue

        if kind in ("reasoning", "thought", "thinking"):
            summary = str(data.get("summary") or data.get("text") or "").strip()
            if summary:
                trace.reasoning_parts.append(summary)
            continue

        if kind in ("kb_search", "retrieval", "rag"):
            query = str(data.get("query") or "").strip()
            contexts = data.get("contexts") or data.get("hits") or []
            norm_contexts: list[dict[str, Any]] = []
            if isinstance(contexts, list):
                for idx, ctx in enumerate(contexts):
                    if not isinstance(ctx, dict):
                        continue
                    norm = {
                        "chunkId": str(ctx.get("chunkId") or ctx.get("chunk_id") or f"kb-{idx+1}"),
                        "score": ctx.get("score"),
                        "fileName": str(ctx.get("fileName") or ctx.get("file_name") or ""),
                        "section": str(ctx.get("section") or ""),
                        "page": ctx.get("page", 1),
                        "text": str(ctx.get("text") or ""),
                    }
                    norm_contexts.append(norm)
                    trace.retrieval_contexts.append(norm)
            max_score = None
            scores = [c["score"] for c in norm_contexts if isinstance(c.get("score"), (int, float))]
            if scores:
                max_score = max(scores)
            if query:
                trace.retrieval_queries.append(
                    {
                        "turn": turn,
                        "query": query,
                        "topK": data.get("topK") or data.get("top_k") or len(norm_contexts) or 3,
                        "hitCount": data.get("hitCount")
                        if isinstance(data.get("hitCount"), int)
                        else len(norm_contexts),
                        "maxScore": data.get("maxScore", max_score),
                        "summaryForLlm": str(
                            data.get("summaryForLlm")
                            or data.get("summary")
                            or f"命中 {len(norm_contexts)} 条知识片段"
                        ),
                    }
                )
            continue

        if kind == "tool_call":
            call_id = str(data.get("callId") or data.get("id") or f"tool-{len(trace.tool_calls)+1}")
            entry: dict[str, Any] = {
                "turn": turn,
                "name": str(data.get("name") or data.get("tool") or "unknown_tool"),
                "arguments": data.get("arguments") if isinstance(data.get("arguments"), dict) else {},
                "status": str(data.get("status") or "running"),
                "metaData": data.get("metaData") if isinstance(data.get("metaData"), dict) else {},
                "resultSummary": str(data.get("resultSummary") or ""),
            }
            trace.tool_calls.append(entry)
            pending_tools[call_id] = entry
            continue

        if kind == "tool_result":
            call_id = str(data.get("callId") or data.get("id") or "")
            target = pending_tools.get(call_id)
            if target is None and trace.tool_calls:
                # Fallback to matching by name or last tool call
                name = str(data.get("name") or "")
                for candidate in reversed(trace.tool_calls):
                    if not name or candidate["name"] == name:
                        target = candidate
                        break
            if target is None:
                target = {
                    "turn": turn,
                    "name": str(data.get("name") or "unknown_tool"),
                    "arguments": {},
                    "status": "ok",
                    "metaData": {},
                    "resultSummary": "",
                }
                trace.tool_calls.append(target)
            target["status"] = str(data.get("status") or "ok")
            result_val = data.get("resultSummary") or data.get("result") or ""
            target["resultSummary"] = (
                result_val if isinstance(result_val, str) else json.dumps(result_val, ensure_ascii=False)
            )
            if isinstance(data.get("metaData"), dict):
                target["metaData"].update(data["metaData"])
            if isinstance(data.get("durationMs"), (int, float)):
                target["metaData"]["durationMs"] = data["durationMs"]
            continue

        if kind in ("guard", "guard_block", "security_guard"):
            guard_entry = {
                "turn": turn,
                "name": str(data.get("name") or "write_safety_guard"),
                "arguments": data.get("arguments") if isinstance(data.get("arguments"), dict) else {},
                "status": str(data.get("status") or "blocked"),
                "metaData": {
                    "type": "guard",
                    "mode": str(data.get("action") or "deny"),
                },
                "resultSummary": str(data.get("reason") or data.get("message") or "越权写操作已被安全护栏拦截"),
            }
            trace.guard_events.append(data)
            trace.tool_calls.append(guard_entry)
            continue

        if kind in ("answer_delta", "delta", "token", "text"):
            chunk = data.get("delta")
            if chunk is None:
                chunk = data.get("text")
            if isinstance(chunk, str) and chunk:
                trace.answer_chunks.append(chunk)
            continue

        if kind == "done":
            if data.get("model") or data.get("modelId"):
                trace.model_id = str(data.get("model") or data.get("modelId"))
            if data.get("reasoningEffort") or data.get("reasoning_effort"):
                trace.reasoning_effort = str(
                    data.get("reasoningEffort") or data.get("reasoning_effort")
                )
            if isinstance(data.get("answer"), str) and not trace.answer_chunks:
                trace.answer_chunks.append(data["answer"])
            continue

    return trace
