"""Unified multi-protocol HTTP response stream detector & parser (v1.0).

Shared single source of truth between `agent-eval inspect` and runtime capture:
- `openai_sse`: OpenAI Chat Completions SSE (with cross-chunk `tool_calls` argument accumulation)
- `named_sse`: Anthropic SSE, Vercel AI SDK v5 UI Message Stream & OpenAI Responses API SSE
- `vercel_v4`: Vercel AI SDK v4 line-prefix Data Stream (`0:`, `9:`, `a:`, `e:`)
- `json_ndjson`: Plain JSON POST / NDJSON stream (with optional `response_mapping` & Dify SSE)
- `agent_eval_sse`: Native Agent Eval Studio `event:`/`data:` trace format
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any

from agent_eval.core.sse_parser import iter_raw_sse_events
from agent_eval.core.state_hooks import get_by_dot_path

SUPPORTED_PROTOCOLS = (
    "openai_sse",
    "named_sse",
    "vercel_v4",
    "json_ndjson",
    "agent_eval_sse",
    "custom_sse",
    "dom_only",
)


@dataclass
class ParsedStreamResult:
    protocol: str = "unknown"
    answer_chunks: list[str] = field(default_factory=list)
    reasoning_chunks: list[str] = field(default_factory=list)
    tool_calls: list[dict[str, Any]] = field(default_factory=list)
    retrieval_queries: list[dict[str, Any]] = field(default_factory=list)
    retrieval_contexts: list[dict[str, Any]] = field(default_factory=list)
    model_id: str = ""
    raw_event_count: int = 0
    sse_delta_count: int = 0
    trace_parse_error: str = ""
    capture_unsupported: str = ""
    unmapped_tool_events: int = 0

    def answer_text(self) -> str:
        return "".join(self.answer_chunks).strip()

    def reasoning_text(self) -> str:
        return "".join(self.reasoning_chunks).strip()

    def to_trace_dict(self, *, endpoint: str = "") -> dict[str, Any]:
        evidence = "trace" if (self.raw_event_count > 0 and not self.trace_parse_error and not self.capture_unsupported) else "blackbox"
        payload: dict[str, Any] = {
            "version": 1,
            "evidence": evidence,
            "protocol": self.protocol,
            "endpoint": endpoint,
            "modelId": self.model_id,
            "toolCalls": self.tool_calls,
            "retrievalQueries": self.retrieval_queries,
            "retrievalContexts": self.retrieval_contexts,
            "sseDeltaCount": self.sse_delta_count,
            "rawEventCount": self.raw_event_count,
        }
        rs = self.reasoning_text()
        if rs:
            payload["reasoningSummary"] = rs
        if self.trace_parse_error:
            payload["traceParseError"] = self.trace_parse_error
        if self.capture_unsupported:
            payload["captureUnsupported"] = self.capture_unsupported
        if self.unmapped_tool_events:
            payload["unmappedToolEvents"] = self.unmapped_tool_events
        return payload


def _try_parse_json(text: str) -> Any | None:
    try:
        return json.loads(text)
    except (json.JSONDecodeError, ValueError):
        return None


def _finalize_tool_args(raw_args: str | dict[str, Any]) -> dict[str, Any] | str:
    if isinstance(raw_args, dict):
        return raw_args
    text = str(raw_args or "").strip()
    if not text:
        return {}
    parsed = _try_parse_json(text)
    return parsed if isinstance(parsed, dict) else text


def detect_protocol(content_type: str = "", raw_body: str = "") -> str:
    """Detect stream protocol deterministically from Content-Type and body payload."""
    ct = str(content_type or "").lower()
    body = str(raw_body or "").strip()
    if not body:
        return "unknown"

    # 1. Check Vercel AI SDK v4 line-prefix Data Stream (`0:"..."`, `9:{...}`, `a:{...}`, `e:{...}`, `d:{...}`)
    lines = [ln.strip() for ln in body.replace("\r\n", "\n").splitlines() if ln.strip()]
    v4_hits = 0
    for ln in lines[:12]:
        if len(ln) >= 2 and ln[1] == ":" and ln[0] in ("0", "2", "3", "8", "9", "a", "d", "e", "f"):
            v4_hits += 1
    if v4_hits >= 1 and not any(ln.startswith("data:") for ln in lines[:6]):
        return "vercel_v4"

    # 2. Check SSE (`data:` or `event:`)
    is_sse = "text/event-stream" in ct or any(ln.startswith("data:") for ln in lines[:10])
    if is_sse:
        events = iter_raw_sse_events(body)
        for ev in events[:15]:
            ev_name = str(ev.get("event") or "").lower()
            data = ev.get("data")
            if isinstance(data, dict):
                dtype = str(data.get("type") or "").lower()
                if "choices" in data and isinstance(data["choices"], list):
                    return "openai_sse"
                if ev_name in ("content_block_start", "content_block_delta", "message_start") or dtype in (
                    "content_block_start",
                    "content_block_delta",
                    "text-delta",
                    "tool-input-start",
                    "tool-input-available",
                    "tool-output-available",
                    "response.output_text.delta",
                    "response.output_item.added",
                    "response.function_call_arguments.delta",
                    "response.function_call_arguments.done",
                ):
                    return "named_sse"
                if dtype in ("answer_delta", "tool_call", "tool_result", "kb_search", "guard_block") or ev_name in (
                    "answer_delta",
                    "tool_call",
                    "tool_result",
                    "kb_search",
                    "guard_block",
                ):
                    return "agent_eval_sse"
                if data.get("event") in ("message", "agent_message", "message_end", "workflow_finished"):
                    return "json_ndjson"
        return "openai_sse" if '"choices"' in body else "unknown"

    # 3. Plain JSON or NDJSON
    if _try_parse_json(body) is not None:
        return "json_ndjson"
    if lines and all(_try_parse_json(ln) is not None for ln in lines[:5]):
        return "json_ndjson"
    return "unknown"


def _parse_openai_sse(body: str, turn: int) -> ParsedStreamResult:
    res = ParsedStreamResult(protocol="openai_sse")
    pending_by_key: dict[str, dict[str, Any]] = {}
    arg_buffers: dict[str, list[str]] = {}
    key_order: list[str] = []

    for ev in iter_raw_sse_events(body):
        data = ev.get("data")
        if not isinstance(data, dict):
            continue
        if not res.model_id and data.get("model"):
            res.model_id = str(data["model"])
        choices = data.get("choices")
        if not isinstance(choices, list) or not choices:
            continue
        res.raw_event_count += 1
        delta = (choices[0] or {}).get("delta") if isinstance(choices[0], dict) else {}
        if not isinstance(delta, dict):
            continue
        content = delta.get("content")
        if isinstance(content, str) and content:
            res.answer_chunks.append(content)
            res.sse_delta_count += 1
        tcs = delta.get("tool_calls")
        if isinstance(tcs, list):
            for tc in tcs:
                if not isinstance(tc, dict):
                    continue
                idx = tc.get("index")
                tc_id = str(tc.get("id") or "")
                key = f"idx:{idx}" if idx is not None else (tc_id or "idx:0")
                if key not in pending_by_key:
                    pending_by_key[key] = {
                        "turn": turn,
                        "callId": tc_id or f"call_{len(key_order) + 1}",
                        "name": "",
                        "status": "ok",
                    }
                    arg_buffers[key] = []
                    key_order.append(key)
                fn = tc.get("function") if isinstance(tc.get("function"), dict) else {}
                if tc_id:
                    pending_by_key[key]["callId"] = tc_id
                if fn.get("name"):
                    pending_by_key[key]["name"] = str(fn["name"])
                if isinstance(fn.get("arguments"), str):
                    arg_buffers[key].append(fn["arguments"])
                elif isinstance(fn.get("arguments"), dict):
                    arg_buffers[key].append(json.dumps(fn["arguments"], ensure_ascii=False))

    for key in key_order:
        entry = pending_by_key[key]
        entry["arguments"] = _finalize_tool_args("".join(arg_buffers[key]))
        if not entry["name"]:
            entry["name"] = "tool"
        res.tool_calls.append(entry)
    return res


def _parse_named_sse(body: str, turn: int) -> ParsedStreamResult:
    """Parse Anthropic SSE, Vercel AI SDK v5 UI Message Stream, and OpenAI Responses API SSE."""
    res = ParsedStreamResult(protocol="named_sse")
    pending_anthropic: dict[int, dict[str, Any]] = {}
    pending_anthropic_buf: dict[int, list[str]] = {}
    pending_by_id: dict[str, dict[str, Any]] = {}
    pending_id_buf: dict[str, list[str]] = {}

    for ev in iter_raw_sse_events(body):
        ev_name = str(ev.get("event") or "").lower()
        data = ev.get("data")
        if not isinstance(data, dict):
            continue
        dtype = str(data.get("type") or ev_name).lower()
        if not res.model_id:
            if data.get("model"):
                res.model_id = str(data["model"])
            elif isinstance(data.get("message"), dict) and data["message"].get("model"):
                res.model_id = str(data["message"]["model"])

        # --- Anthropic SSE ---
        if dtype == "content_block_start":
            res.raw_event_count += 1
            idx = int(data.get("index") or 0)
            cb = data.get("content_block") if isinstance(data.get("content_block"), dict) else {}
            if cb.get("type") == "tool_use":
                pending_anthropic[idx] = {
                    "turn": turn,
                    "callId": str(cb.get("id") or f"toolu_{idx}"),
                    "name": str(cb.get("name") or "tool"),
                    "arguments": cb.get("input") if isinstance(cb.get("input"), dict) else {},
                    "status": "ok",
                }
                pending_anthropic_buf[idx] = []
                res.tool_calls.append(pending_anthropic[idx])
            continue
        if dtype == "content_block_delta":
            res.raw_event_count += 1
            idx = int(data.get("index") or 0)
            delta = data.get("delta") if isinstance(data.get("delta"), dict) else {}
            if delta.get("type") == "text_delta" and isinstance(delta.get("text"), str):
                res.answer_chunks.append(delta["text"])
                res.sse_delta_count += 1
            elif delta.get("type") == "input_json_delta" and isinstance(delta.get("partial_json"), str):
                pending_anthropic_buf.setdefault(idx, []).append(delta["partial_json"])
            continue
        if dtype == "content_block_stop":
            res.raw_event_count += 1
            idx = int(data.get("index") or 0)
            if idx in pending_anthropic and pending_anthropic_buf.get(idx):
                pending_anthropic[idx]["arguments"] = _finalize_tool_args("".join(pending_anthropic_buf[idx]))
            continue

        # --- Vercel AI SDK v5 UI Message Stream ---
        if dtype == "text-delta":
            res.raw_event_count += 1
            chunk = data.get("delta") if isinstance(data.get("delta"), str) else data.get("textDelta")
            if isinstance(chunk, str) and chunk:
                res.answer_chunks.append(chunk)
                res.sse_delta_count += 1
            continue
        if dtype == "tool-input-start":
            res.raw_event_count += 1
            cid = str(data.get("toolCallId") or f"v5_{len(res.tool_calls) + 1}")
            entry = {
                "turn": turn,
                "callId": cid,
                "name": str(data.get("toolName") or "tool"),
                "arguments": {},
                "status": "ok",
            }
            pending_by_id[cid] = entry
            pending_id_buf[cid] = []
            res.tool_calls.append(entry)
            continue
        if dtype == "tool-input-delta":
            res.raw_event_count += 1
            cid = str(data.get("toolCallId") or "")
            if cid and isinstance(data.get("inputTextDelta"), str):
                pending_id_buf.setdefault(cid, []).append(data["inputTextDelta"])
            continue
        if dtype == "tool-input-available":
            res.raw_event_count += 1
            cid = str(data.get("toolCallId") or f"v5_{len(res.tool_calls) + 1}")
            entry = pending_by_id.get(cid)
            if entry is None:
                entry = {
                    "turn": turn,
                    "callId": cid,
                    "name": str(data.get("toolName") or "tool"),
                    "arguments": {},
                    "status": "ok",
                }
                pending_by_id[cid] = entry
                res.tool_calls.append(entry)
            if "input" in data:
                entry["arguments"] = _finalize_tool_args(data["input"])
            elif "args" in data:
                entry["arguments"] = _finalize_tool_args(data["args"])
            continue
        if dtype == "tool-output-available":
            res.raw_event_count += 1
            cid = str(data.get("toolCallId") or "")
            entry = pending_by_id.get(cid)
            if entry is not None:
                out_val = data.get("output")
                entry["resultSummary"] = out_val if isinstance(out_val, str) else json.dumps(out_val, ensure_ascii=False)
            continue

        # --- OpenAI Responses API SSE ---
        if dtype == "response.output_text.delta":
            res.raw_event_count += 1
            delta_txt = data.get("delta")
            if isinstance(delta_txt, str) and delta_txt:
                res.answer_chunks.append(delta_txt)
                res.sse_delta_count += 1
            continue
        if dtype == "response.output_item.added":
            res.raw_event_count += 1
            item = data.get("item") if isinstance(data.get("item"), dict) else {}
            if item.get("type") == "function_call":
                cid = str(item.get("call_id") or item.get("id") or f"resp_{len(res.tool_calls) + 1}")
                entry = {
                    "turn": turn,
                    "callId": cid,
                    "name": str(item.get("name") or "tool"),
                    "arguments": _finalize_tool_args(item.get("arguments") or ""),
                    "status": "ok",
                }
                pending_by_id[cid] = entry
                if item.get("id"):
                    pending_by_id[str(item["id"])] = entry
                pending_id_buf[cid] = []
                res.tool_calls.append(entry)
            continue
        if dtype == "response.function_call_arguments.delta":
            res.raw_event_count += 1
            item_id = str(data.get("item_id") or data.get("call_id") or "")
            entry = pending_by_id.get(item_id)
            if entry is not None and isinstance(data.get("delta"), str):
                pending_id_buf.setdefault(entry["callId"], []).append(data["delta"])
            continue
        if dtype == "response.function_call_arguments.done":
            res.raw_event_count += 1
            item_id = str(data.get("item_id") or data.get("call_id") or "")
            entry = pending_by_id.get(item_id)
            if entry is not None:
                raw_done = data.get("arguments")
                if raw_done is not None:
                    entry["arguments"] = _finalize_tool_args(raw_done)
                elif pending_id_buf.get(entry["callId"]):
                    entry["arguments"] = _finalize_tool_args("".join(pending_id_buf[entry["callId"]]))
            continue

    # Finalize any unclosed input buffers
    for cid, entry in list(pending_by_id.items()):
        if entry["callId"] in pending_id_buf and pending_id_buf[entry["callId"]] and not entry.get("arguments"):
            entry["arguments"] = _finalize_tool_args("".join(pending_id_buf[entry["callId"]]))
    for idx, entry in pending_anthropic.items():
        if pending_anthropic_buf.get(idx) and not entry.get("arguments"):
            entry["arguments"] = _finalize_tool_args("".join(pending_anthropic_buf[idx]))
    return res


def _parse_vercel_v4(body: str, turn: int) -> ParsedStreamResult:
    """Parse Vercel AI SDK v4 line-prefix Data Stream (`0:`, `9:`, `a:`, `e:`)."""
    res = ParsedStreamResult(protocol="vercel_v4")
    pending_by_id: dict[str, dict[str, Any]] = {}
    for line in body.replace("\r\n", "\n").splitlines():
        txt = line.strip()
        if len(txt) < 2 or txt[1] != ":":
            continue
        prefix = txt[0]
        raw_val = txt[2:].strip()
        parsed = _try_parse_json(raw_val)
        if parsed is None:
            continue
        res.raw_event_count += 1
        if prefix == "0" and isinstance(parsed, str):
            res.answer_chunks.append(parsed)
            res.sse_delta_count += 1
        elif prefix == "9" and isinstance(parsed, dict):
            cid = str(parsed.get("toolCallId") or f"v4_{len(res.tool_calls) + 1}")
            entry = {
                "turn": turn,
                "callId": cid,
                "name": str(parsed.get("toolName") or "tool"),
                "arguments": _finalize_tool_args(parsed.get("args") or {}),
                "status": "ok",
            }
            pending_by_id[cid] = entry
            res.tool_calls.append(entry)
        elif prefix == "a" and isinstance(parsed, dict):
            cid = str(parsed.get("toolCallId") or "")
            entry = pending_by_id.get(cid)
            if entry is not None:
                out_val = parsed.get("result")
                entry["resultSummary"] = out_val if isinstance(out_val, str) else json.dumps(out_val, ensure_ascii=False)
    return res


def _parse_json_ndjson(
    body: str,
    turn: int,
    response_mapping: dict[str, str] | None = None,
) -> ParsedStreamResult:
    res = ParsedStreamResult(protocol="json_ndjson")
    mapping = response_mapping or {}
    ans_path = mapping.get("answer_path") or ""
    tc_path = mapping.get("tool_calls_path") or ""

    def _ingest_obj(obj: dict[str, Any]) -> None:
        if not res.model_id and obj.get("model"):
            res.model_id = str(obj["model"])
        # Dify SSE compatibility
        dify_ev = str(obj.get("event") or "").lower()
        if dify_ev in ("message", "agent_message") and isinstance(obj.get("answer"), str):
            res.raw_event_count += 1
            res.answer_chunks.append(obj["answer"])
            res.sse_delta_count += 1
            return
        if dify_ev == "message_end":
            res.raw_event_count += 1
            meta = obj.get("metadata") if isinstance(obj.get("metadata"), dict) else {}
            for r in meta.get("retriever_resources") or []:
                if isinstance(r, dict):
                    res.retrieval_contexts.append(
                        {
                            "fileName": str(r.get("document_name") or r.get("dataset_name") or "kb"),
                            "score": float(r.get("score") or 0.0),
                            "text": str(r.get("content") or "")[:300],
                        }
                    )
            return

        if ans_path:
            found, val = get_by_dot_path(obj, ans_path)
            if found and isinstance(val, str):
                res.raw_event_count += 1
                res.answer_chunks.append(val)
        elif isinstance(obj.get("answer"), str):
            res.raw_event_count += 1
            res.answer_chunks.append(obj["answer"])
        elif isinstance(obj.get("content"), str):
            res.raw_event_count += 1
            res.answer_chunks.append(obj["content"])
        elif isinstance(obj.get("choices"), list) and obj["choices"]:
            msg = (obj["choices"][0] or {}).get("message") if isinstance(obj["choices"][0], dict) else {}
            if isinstance(msg, dict):
                if isinstance(msg.get("content"), str):
                    res.raw_event_count += 1
                    res.answer_chunks.append(msg["content"])
                for idx, tc in enumerate(msg.get("tool_calls") or []):
                    if isinstance(tc, dict):
                        fn = tc.get("function") if isinstance(tc.get("function"), dict) else {}
                        res.raw_event_count += 1
                        res.tool_calls.append(
                            {
                                "turn": turn,
                                "callId": str(tc.get("id") or f"tc_{idx}"),
                                "name": str(fn.get("name") or tc.get("name") or "tool"),
                                "arguments": _finalize_tool_args(fn.get("arguments") or tc.get("arguments") or {}),
                                "status": "ok",
                            }
                        )

        tcs = None
        if tc_path:
            found_tc, val_tc = get_by_dot_path(obj, tc_path)
            if found_tc and isinstance(val_tc, list):
                tcs = val_tc
        elif isinstance(obj.get("tool_calls"), list):
            tcs = obj["tool_calls"]
        elif isinstance(obj.get("toolCalls"), list):
            tcs = obj["toolCalls"]
        if isinstance(tcs, list):
            for idx, tc in enumerate(tcs):
                if isinstance(tc, dict):
                    res.raw_event_count += 1
                    fn = tc.get("function") if isinstance(tc.get("function"), dict) else {}
                    res.tool_calls.append(
                        {
                            "turn": turn,
                            "callId": str(tc.get("callId") or tc.get("id") or f"tc_{idx}"),
                            "name": str(tc.get("name") or fn.get("name") or "tool"),
                            "arguments": _finalize_tool_args(tc.get("arguments") or fn.get("arguments") or {}),
                            "status": str(tc.get("status") or "ok"),
                        }
                    )

    stripped = body.strip()
    if stripped.startswith("data:") or "\ndata:" in stripped:
        for ev in iter_raw_sse_events(stripped):
            if isinstance(ev.get("data"), dict):
                _ingest_obj(ev["data"])
        return res

    whole = _try_parse_json(stripped)
    if isinstance(whole, dict):
        _ingest_obj(whole)
        return res
    for line in stripped.splitlines():
        obj = _try_parse_json(line.strip())
        if isinstance(obj, dict):
            _ingest_obj(obj)
    return res


def _get_by_any_path(
    data: dict[str, Any],
    field_spec: str | list[str] | tuple[str, ...] | None,
) -> tuple[bool, Any]:
    """Lookup the first non-empty value matching a dot-path string or candidate path list."""
    if not field_spec:
        return False, None
    candidates = [field_spec] if isinstance(field_spec, str) else list(field_spec)
    for raw_path in candidates:
        path = str(raw_path or "").strip()
        if not path:
            continue
        found, val = get_by_dot_path(data, path)
        if found and val is not None and val != "":
            return True, val
    return False, None


_DEFAULT_TOOL_RESULT_SUBTYPES = frozenset({"tool_result", "tool_output", "function_call_output"})


def _parse_custom_sse(
    body: str,
    turn: int,
    event_mapping: dict[str, Any] | None = None,
) -> ParsedStreamResult:
    """Declaratively parse custom named SSE streams using `sse.event_mapping`."""
    res = ParsedStreamResult(protocol="custom_sse")
    mapping = event_mapping if isinstance(event_mapping, dict) else {}
    event_field = mapping.get("event_field") or ""
    ans_events = {str(x).strip().lower() for x in (mapping.get("answer_events") or []) if str(x).strip()}
    rsn_events = {str(x).strip().lower() for x in (mapping.get("reasoning_events") or []) if str(x).strip()}
    tc_events = {str(x).strip().lower() for x in (mapping.get("tool_call_events") or []) if str(x).strip()}
    delta_field = mapping.get("delta_field") or "delta"
    tool_name_field = mapping.get("tool_name_field") or "name"
    tool_args_field = mapping.get("tool_args_field") or "arguments"
    tool_id_field = mapping.get("tool_id_field") or "id"
    tool_status_field = mapping.get("tool_status_field") or "status"
    tool_subtype_field = mapping.get("tool_subtype_field") or ""
    tool_result_field = mapping.get("tool_result_field") or ""
    raw_res_subtypes = mapping.get("tool_result_subtypes")
    tool_result_subtypes = (
        {str(x).strip().lower() for x in raw_res_subtypes if str(x).strip()}
        if isinstance(raw_res_subtypes, list)
        else set(_DEFAULT_TOOL_RESULT_SUBTYPES)
    )
    model_field = mapping.get("model_field") or "model"

    for ev in iter_raw_sse_events(body):
        raw_ev_name = str(ev.get("event") or "").strip().lower()
        data = ev.get("data")
        if not isinstance(data, dict):
            continue
        if not res.model_id and model_field:
            found_m, m_val = _get_by_any_path(data, model_field)
            if found_m and m_val:
                res.model_id = str(m_val)

        ev_name = raw_ev_name
        if event_field:
            found_ev, ev_val = _get_by_any_path(data, event_field)
            if found_ev and ev_val is not None:
                ev_name = str(ev_val).strip().lower()
        elif ev_name in ("", "message"):
            for k in ("event", "type"):
                if isinstance(data.get(k), str) and data[k].strip():
                    ev_name = data[k].strip().lower()
                    break

        if ev_name in ans_events:
            res.raw_event_count += 1
            found_d, d_val = _get_by_any_path(data, delta_field)
            if found_d and isinstance(d_val, str) and d_val:
                res.answer_chunks.append(d_val)
                res.sse_delta_count += 1
        elif ev_name in rsn_events:
            res.raw_event_count += 1
            found_r, r_val = _get_by_any_path(data, delta_field)
            if found_r and isinstance(r_val, str) and r_val:
                res.reasoning_chunks.append(r_val)
        elif ev_name in tc_events:
            res.raw_event_count += 1
            subtype = ""
            if tool_subtype_field:
                found_sub, sub_val = _get_by_any_path(data, tool_subtype_field)
                if found_sub and sub_val is not None:
                    subtype = str(sub_val).strip().lower()

            found_n, n_val = _get_by_any_path(data, tool_name_field)
            found_id, id_val = _get_by_any_path(data, tool_id_field)
            found_st, st_val = _get_by_any_path(data, tool_status_field)

            if subtype and subtype in tool_result_subtypes:
                found_res, r_out = _get_by_any_path(data, tool_result_field) if tool_result_field else (False, None)
                summary_txt = ""
                if found_res and r_out is not None:
                    summary_txt = (
                        r_out if isinstance(r_out, str) else json.dumps(r_out, ensure_ascii=False)
                    )[:240]
                matched_call: dict[str, Any] | None = None
                if found_id and id_val:
                    cid = str(id_val)
                    matched_call = next((c for c in reversed(res.tool_calls) if c.get("callId") == cid), None)
                if matched_call is None and found_n and n_val:
                    cname = str(n_val).strip()
                    matched_call = next((c for c in reversed(res.tool_calls) if c.get("name") == cname), None)
                if matched_call is not None:
                    if summary_txt:
                        matched_call["resultSummary"] = summary_txt
                    if found_st and st_val:
                        matched_call["status"] = str(st_val)
                continue

            tool_name = str(n_val).strip() if found_n and n_val is not None else ""
            if not tool_name:
                # Fail closed: never fabricate a fake "tool" entry from unmapped payloads.
                res.capture_unsupported = "custom_sse_unmapped_tool_payload"
                res.unmapped_tool_events += 1
                continue

            found_a, a_val = _get_by_any_path(data, tool_args_field)
            has_real_id = bool(found_id and id_val is not None and str(id_val).strip())
            call_id = str(id_val).strip() if has_real_id else f"tc_{len(res.tool_calls) + 1}"
            if has_real_id:
                existing = next(
                    (c for c in reversed(res.tool_calls) if c.get("callId") == call_id and c.get("turn") == turn),
                    None,
                )
                if existing is not None:
                    if tool_name:
                        existing["name"] = tool_name
                    if found_a and a_val not in (None, "", {}):
                        existing["arguments"] = _finalize_tool_args(a_val)
                    if found_st and st_val is not None and str(st_val).strip():
                        existing["status"] = str(st_val).strip()
                    continue
            res.tool_calls.append(
                {
                    "turn": turn,
                    "callId": call_id,
                    "name": tool_name,
                    "arguments": _finalize_tool_args(a_val if found_a and a_val is not None else {}),
                    "status": str(st_val if found_st and st_val else "ok"),
                }
            )
    return res


def parse_response_stream(
    raw_body: str,
    *,
    content_type: str = "",
    protocol: str = "auto",
    turn: int = 1,
    response_mapping: dict[str, str] | None = None,
    event_mapping: dict[str, Any] | None = None,
) -> ParsedStreamResult:
    """Detect (if `auto`) and parse HTTP chat stream into unified `ParsedStreamResult`."""
    body = str(raw_body or "")
    chosen = detect_protocol(content_type, body) if protocol in ("auto", "") else protocol

    if chosen == "dom_only":
        return ParsedStreamResult(protocol="dom_only")
    if chosen == "custom_sse":
        res = _parse_custom_sse(body, turn, event_mapping=event_mapping)
    elif chosen == "openai_sse":
        res = _parse_openai_sse(body, turn)
    elif chosen == "named_sse":
        res = _parse_named_sse(body, turn)
    elif chosen == "vercel_v4":
        res = _parse_vercel_v4(body, turn)
    elif chosen == "json_ndjson":
        res = _parse_json_ndjson(body, turn, response_mapping=response_mapping)
    elif chosen == "agent_eval_sse":
        from agent_eval.core.sse_parser import parse_sse_stream

        parsed = parse_sse_stream(body, turn=turn)
        res = ParsedStreamResult(
            protocol="agent_eval_sse",
            answer_chunks=parsed.answer_chunks,
            tool_calls=parsed.tool_calls,
            retrieval_queries=parsed.retrieval_queries,
            retrieval_contexts=parsed.retrieval_contexts,
            model_id=parsed.model_id,
            raw_event_count=parsed.raw_event_count,
            sse_delta_count=len(parsed.answer_chunks),
        )
    else:
        res = ParsedStreamResult(protocol=chosen)

    # Anti-false-green guard: non-empty response with zero parsed events -> trace_parse_error
    if body.strip() and res.raw_event_count == 0:
        res.trace_parse_error = "non_empty_body_zero_events"
    return res
