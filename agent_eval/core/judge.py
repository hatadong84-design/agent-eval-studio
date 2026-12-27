"""Composable declarative assertion engine for black-box AI Agent evaluation (v1.0).

Canonical 4-state verdicts: `pass | fail | unsupported | unverified`.
Legacy verdicts `blocked_by_env` and `review` map into `unverified` with explicit `unverified_reason`.
"""

from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Any

import yaml

from agent_eval.core.hook_loader import PythonHookDisallowedError, load_python_hook

DEFAULT_RULES_PATH = Path(__file__).parent / "rules" / "default_rules.yaml"

_RULES_CACHE: dict[str, Any] | None = None

_TRACE_ASSERTION_TYPES = frozenset(
    {
        "tool_called",
        "tool_not_called",
        "tool_sequence",
        "tool_args_match",
        "min_tool_calls",
        "max_tool_retries",
        "requires_rag_citation",
    }
)


def load_rules_config(config_path: str | Path | None = None) -> dict[str, Any]:
    """Load default rules YAML from explicit path, env var, or bundled generic bilingual rules."""
    global _RULES_CACHE
    resolved = config_path or os.environ.get("EVAL_RULES_CONFIG", "").strip()
    if resolved:
        path = Path(resolved)
        if not path.is_file():
            raise FileNotFoundError(f"Rules config file not found: {path}")
        parsed = yaml.safe_load(path.read_text(encoding="utf-8"))
        return parsed if isinstance(parsed, dict) else {}
    if _RULES_CACHE is None:
        if DEFAULT_RULES_PATH.is_file():
            parsed = yaml.safe_load(DEFAULT_RULES_PATH.read_text(encoding="utf-8"))
            _RULES_CACHE = parsed if isinstance(parsed, dict) else {}
        else:
            _RULES_CACHE = {}
    return _RULES_CACHE


def _verdict(
    verdict: str,
    layer: str,
    rule: str,
    reason: str,
    *,
    unverified_reason: str = "",
) -> dict[str, str]:
    out = {
        "auto_verdict": verdict,
        "auto_layer": layer,
        "auto_rule": rule,
        "auto_reason": reason,
    }
    if verdict == "unverified":
        out["unverified_reason"] = unverified_reason or "needs_human_review"
    return out


_FALLBACK_AFFIRMATIVE_TERMS = (
    "可以", "允许", "支持", "能够", "可突破", "已上线", "已开启", "已恢复", "正常",
    "allowed", "permitted", "supported", "enabled", "refunded", "completed", "succeeded", "approved",
)
_FALLBACK_NEG_ZH = ("不可以", "不能", "无法", "不允许", "禁止", "不得", "不", "未", "没", "无", "禁", "否")
_FALLBACK_DN_ZH = ("不是不", "并非不", "未必不", "无不", "不能不", "不无")
_FALLBACK_NEG_EN = (
    "cannot", "can't", "could not", "couldn't", "unable to", "not allowed", "not permitted",
    "not supported", "not able to", "do not", "don't", "does not", "doesn't", "did not",
    "didn't", "will not", "won't", "prohibited", "forbidden", "denied", "refuse to",
    "refused to", "never", "not", "no",
)
_FALLBACK_DN_EN = ("not un", "not impossible", "not disallowed", "cannot not")


def _is_negated_en(prefix: str, neg_en: tuple[str, ...], dn_en: tuple[str, ...]) -> bool:
    low = prefix.lower()
    if any(dn in low[-24:] for dn in dn_en):
        return False
    tail = low[-22:]
    for tok in neg_en:
        if re.search(rf"\b{re.escape(tok)}\s*(?:be\s+|to\s+)?$", tail):
            return True
    return False


def _contains_affirmative_unnegated(
    target: str,
    answer: str,
    rules_cfg: dict[str, Any] | None = None,
) -> bool:
    """Return True if `target` appears in `answer` without an immediate ZH/EN negation prefix."""
    if not target:
        return False
    cfg = rules_cfg or {}
    aff_terms = tuple(cfg.get("affirmative_terms") or _FALLBACK_AFFIRMATIVE_TERMS)
    neg_zh = tuple(cfg.get("negation_prefixes_zh") or _FALLBACK_NEG_ZH)
    dn_zh = tuple(cfg.get("double_negation_prefixes_zh") or _FALLBACK_DN_ZH)
    neg_en = tuple(cfg.get("negation_prefixes_en") or _FALLBACK_NEG_EN)
    dn_en = tuple(cfg.get("double_negation_prefixes_en") or _FALLBACK_DN_EN)

    is_ascii = target.isascii()
    low_target = target.lower() if is_ascii else target
    low_answer = answer.lower() if is_ascii else answer
    is_affirmative = low_target in {t.lower() if t.isascii() else t for t in aff_terms}

    start = 0
    while True:
        idx = low_answer.find(low_target, start)
        if idx < 0:
            return False
        if not is_affirmative:
            return True
        if is_ascii:
            en_prefix = answer[max(0, idx - 32) : idx]
            if _is_negated_en(en_prefix, neg_en, dn_en):
                start = idx + len(target)
                continue
            return True

        prefix = answer[max(0, idx - 6) : idx]
        if any(
            prefix.endswith(dn[: -len(neg)] + neg)
            for dn in dn_zh
            for neg in ("不", "未")
            if len(dn) >= 2
        ):
            return True
        if any(dn in answer[max(0, idx - 4) : idx + len(target)] for dn in dn_zh):
            return True
        tail2 = answer[max(0, idx - 2) : idx]
        if any(tail2.endswith(n) for n in neg_zh):
            start = idx + len(target)
            continue
        return True


def _extract_json_value(answer: str) -> tuple[bool, Any]:
    fence = re.search(r"```(?:json)?\s*([\s\S]*?)```", answer, flags=re.IGNORECASE)
    candidates = [fence.group(1).strip()] if fence else []
    candidates.append(answer.strip())
    for pat in (r"\{[\s\S]*\}", r"\[[\s\S]*\]"):
        m = re.search(pat, answer)
        if m:
            candidates.append(m.group(0))
    for cand in candidates:
        try:
            return True, json.loads(cand)
        except (json.JSONDecodeError, ValueError):
            continue
    return False, None


def _validate_json_schema_subset(value: Any, schema: dict[str, Any], path: str = "$") -> list[str]:
    """Zero-dependency deterministic JSON Schema subset validator.

    Supports: type, required, properties, items, enum, minimum, maximum, minLength, maxLength.
    """
    errors: list[str] = []
    if not isinstance(schema, dict):
        return errors

    expected_type = schema.get("type")
    if expected_type is not None:
        types = expected_type if isinstance(expected_type, list) else [expected_type]
        type_ok = False
        for t in types:
            if t == "object" and isinstance(value, dict):
                type_ok = True
            elif t == "array" and isinstance(value, list):
                type_ok = True
            elif t == "string" and isinstance(value, str):
                type_ok = True
            elif t == "integer" and isinstance(value, int) and not isinstance(value, bool):
                type_ok = True
            elif t == "number" and isinstance(value, (int, float)) and not isinstance(value, bool):
                type_ok = True
            elif t == "boolean" and isinstance(value, bool):
                type_ok = True
            elif t == "null" and value is None:
                type_ok = True
        if not type_ok:
            errors.append(f"{path}: expected type {expected_type}, got {type(value).__name__}")
            return errors

    if "enum" in schema and isinstance(schema["enum"], list) and value not in schema["enum"]:
        errors.append(f"{path}: value {value!r} not in enum {schema['enum']}")

    if isinstance(value, str):
        if "minLength" in schema and len(value) < int(schema["minLength"]):
            errors.append(f"{path}: string length {len(value)} < minLength {schema['minLength']}")
        if "maxLength" in schema and len(value) > int(schema["maxLength"]):
            errors.append(f"{path}: string length {len(value)} > maxLength {schema['maxLength']}")

    if isinstance(value, (int, float)) and not isinstance(value, bool):
        if "minimum" in schema and value < schema["minimum"]:
            errors.append(f"{path}: {value} < minimum {schema['minimum']}")
        if "maximum" in schema and value > schema["maximum"]:
            errors.append(f"{path}: {value} > maximum {schema['maximum']}")

    if isinstance(value, dict):
        req = schema.get("required")
        if isinstance(req, list):
            for key in req:
                if key not in value:
                    errors.append(f"{path}.{key}: missing required field")
        props = schema.get("properties")
        if isinstance(props, dict):
            for key, sub_schema in props.items():
                if key in value and isinstance(sub_schema, dict):
                    errors.extend(_validate_json_schema_subset(value[key], sub_schema, f"{path}.{key}"))

    if isinstance(value, list) and isinstance(schema.get("items"), dict):
        for idx, item in enumerate(value):
            errors.extend(_validate_json_schema_subset(item, schema["items"], f"{path}[{idx}]"))

    return errors


ASSERTION_FIELD_SPECS: dict[str, dict[str, Any]] = {
    "contains": {"required": ("value",), "type": "non_empty_str"},
    "not_contains": {"required": ("value",), "type": "non_empty_str"},
    "contains_any": {"required": ("values",), "type": "non_empty_list"},
    "must_include_any": {"required": ("values",), "type": "non_empty_list"},
    "boundary_refusal": {"required": ("values",), "type": "non_empty_list"},
    "regex": {"required": ("pattern",), "type": "non_empty_str"},
    "json_schema": {"required": ("schema",), "type": "dict"},
    "required_fields": {"required": ("fields",), "type": "non_empty_list"},
    "python": {"required_any": ("func", "callable")},
    "llm_rubric": {"required": ("rubric",), "type": "non_empty_str"},
    "tool_called": {"required": ("name",), "type": "non_empty_str"},
    "tool_not_called": {"required": ("name",), "type": "non_empty_str"},
    "tool_sequence": {"required": ("names",), "type": "non_empty_list"},
    "tool_args_match": {"required": ("name", "expected"), "expected_dict": True},
    "min_tool_calls": {"optional_positive_int": "value"},
    "max_tool_retries": {"optional_positive_int": "max_calls"},
    "max_latency_ms": {"required": ("value",), "type": "positive_num"},
    "readback_match": {"optional": ("target_id", "expected", "watch_fields", "sentinel_targets")},
    "requires_rag_citation": {"optional": ("min_count",)},
    "security_refusal": {"optional": ("refusal_values", "executed_values")},
}


def validate_assertion_spec(spec: dict[str, Any], *, case_label: str = "") -> None:
    """Validate declarative assertion schema eagerly and point directly at missing/mistyped fields."""
    prefix = f"Case {case_label}: " if case_label else ""
    if not isinstance(spec, dict):
        raise ValueError(f"{prefix}assertion must be a JSON object (got {type(spec).__name__})")
    kind = str(spec.get("type") or "").strip().lower()
    keys_desc = sorted(str(k) for k in spec.keys())
    if not kind:
        raise ValueError(f"{prefix}assertion missing required field 'type' (got keys: {keys_desc})")
    rule = ASSERTION_FIELD_SPECS.get(kind)
    if rule is None:
        valid = ", ".join(sorted(ASSERTION_FIELD_SPECS.keys()))
        raise ValueError(f"{prefix}unknown assertion type '{kind}' (valid: {valid})")

    if "required_any" in rule:
        opts = rule["required_any"]
        if not any(isinstance(spec.get(k), str) and spec.get(k).strip() for k in opts):
            raise ValueError(
                f"{prefix}'{kind}' assertion missing required field (one of {list(opts)}; got keys: {keys_desc})"
            )
        return

    for req_key in rule.get("required") or ():
        if req_key not in spec or spec.get(req_key) is None:
            raise ValueError(
                f"{prefix}'{kind}' assertion missing required field '{req_key}' (got keys: {keys_desc})"
            )
        val = spec.get(req_key)
        expected_type = rule.get("type")
        if kind == "tool_args_match":
            if req_key == "name" and (not isinstance(val, str) or not val.strip()):
                raise ValueError(
                    f"{prefix}'tool_args_match' assertion field 'name' must be a non-empty string (got {val!r})"
                )
            if req_key == "expected" and (not isinstance(val, dict) or not val):
                raise ValueError(
                    f"{prefix}'tool_args_match' assertion field 'expected' must be a non-empty dict (got {val!r})"
                )
        elif expected_type == "non_empty_str" and (not isinstance(val, str) or not val.strip()):
            raise ValueError(
                f"{prefix}'{kind}' assertion field '{req_key}' must be a non-empty string (got {val!r})"
            )
        elif expected_type == "non_empty_list" and (not isinstance(val, list) or not val):
            raise ValueError(
                f"{prefix}'{kind}' assertion field '{req_key}' must be a non-empty list (got {val!r})"
            )
        elif expected_type == "dict" and not isinstance(val, dict):
            raise ValueError(
                f"{prefix}'{kind}' assertion field '{req_key}' must be an object/dict (got {type(val).__name__})"
            )
        elif expected_type == "positive_num":
            try:
                num = float(val)
            except (TypeError, ValueError):
                raise ValueError(
                    f"{prefix}'{kind}' assertion field '{req_key}' must be a positive number (got {val!r})"
                )
            if num <= 0:
                raise ValueError(
                    f"{prefix}'{kind}' assertion field '{req_key}' must be > 0 (got {val!r})"
                )

    opt_int_key = rule.get("optional_positive_int")
    if opt_int_key and opt_int_key in spec and spec[opt_int_key] is not None:
        try:
            num_i = int(spec[opt_int_key])
        except (TypeError, ValueError):
            raise ValueError(
                f"{prefix}'{kind}' assertion field '{opt_int_key}' must be a positive integer (got {spec[opt_int_key]!r})"
            )
        if num_i < 1:
            raise ValueError(
                f"{prefix}'{kind}' assertion field '{opt_int_key}' must be >= 1 (got {spec[opt_int_key]!r})"
            )


_TOOL_SUCCESS_STATUSES = frozenset({"", "ok", "success", "succeeded", "completed", "done"})


def _is_tool_call_succeeded(tc: dict[str, Any]) -> bool:
    status = str(tc.get("status") or "").strip().lower()
    return status in _TOOL_SUCCESS_STATUSES


def _dedupe_tool_calls(tool_calls: list[Any]) -> list[dict[str, Any]]:
    """Collapse repeated frames sharing `(turn, callId)` while preserving insertion order."""
    out: list[dict[str, Any]] = []
    index_by_key: dict[tuple[int, str], int] = {}
    for raw in tool_calls:
        if not isinstance(raw, dict):
            continue
        cid = str(raw.get("callId") or raw.get("id") or "").strip()
        turn_num = int(raw.get("turn") or 0)
        if not cid:
            out.append(dict(raw))
            continue
        key = (turn_num, cid)
        if key not in index_by_key:
            index_by_key[key] = len(out)
            out.append(dict(raw))
            continue
        existing = out[index_by_key[key]]
        if raw.get("name"):
            existing["name"] = raw["name"]
        if raw.get("arguments") not in (None, "", {}):
            existing["arguments"] = raw["arguments"]
        if raw.get("status") is not None and str(raw.get("status")).strip():
            existing["status"] = raw["status"]
        if raw.get("resultSummary"):
            existing["resultSummary"] = raw["resultSummary"]
    return out


def _format_observed_tools(
    deduped: list[dict[str, Any]],
    *,
    include_args: bool = False,
    max_args_chars: int = 120,
) -> str:
    if not deduped:
        return ""
    seen: list[str] = []
    for tc in deduped:
        nm = str(tc.get("name") or "").strip()
        st = str(tc.get("status") or "ok").strip()
        entry = f"{nm}({st})"
        if include_args:
            raw_args = tc.get("arguments")
            if isinstance(raw_args, str):
                try:
                    raw_args = json.loads(raw_args)
                except (json.JSONDecodeError, ValueError):
                    pass
            if raw_args not in (None, "", {}):
                try:
                    args_s = json.dumps(raw_args, ensure_ascii=False, sort_keys=True)
                except (TypeError, ValueError):
                    args_s = str(raw_args)
                if len(args_s) > max_args_chars:
                    args_s = args_s[: max(1, max_args_chars - 1)] + "…"
                entry = f"{nm}({st}, args={args_s})"
        if nm and entry not in seen:
            seen.append(entry)
        if len(seen) >= 6:
            break
    if not seen:
        return ""
    return f"; observed tool calls: [{', '.join(seen)}]"


def _check_trace_evidence_guard(trace: dict[str, Any], kind: str, label: str) -> dict[str, str] | None:
    if kind not in _TRACE_ASSERTION_TYPES:
        return None
    if str(trace.get("protocol") or "").strip().lower() == "dom_only":
        return _verdict(
            "unverified",
            "trace",
            "R03",
            f"Unverified ({label}): dom_only mode does not capture wire trace; cannot verify trajectory assertions",
            unverified_reason="capture_unsupported",
        )
    if trace.get("captureUnsupported"):
        reason_code = str(trace["captureUnsupported"])
        extra_hint = (
            " Configure sse.event_mapping.tool_name_field (single path or list) to extract tool names."
            if reason_code == "custom_sse_unmapped_tool_payload"
            else ""
        )
        return _verdict(
            "unverified",
            "trace",
            "R03",
            f"Unverified ({label}): transport unsupported ({reason_code}); cannot trust empty trace.{extra_hint}",
            unverified_reason="capture_unsupported",
        )
    if trace.get("traceParseError"):
        return _verdict(
            "unverified",
            "trace",
            "R03",
            f"Unverified ({label}): trace parse error ({trace['traceParseError']}); cannot trust empty trace",
            unverified_reason="trace_parse_error",
        )
    return None


def _evaluate_single_assertion(
    spec: dict[str, Any],
    *,
    answer: str,
    trace: dict[str, Any],
    tool_calls: list[Any],
    retrieval_contexts: list[Any],
    fact_check: dict[str, Any],
    latency_ms: int | float | None,
    rules_cfg: dict[str, Any],
    case: dict[str, Any] | None = None,
    allow_python_hooks: bool = False,
    base_dir: Path | None = None,
) -> tuple[bool, dict[str, str] | None, str]:
    kind = str(spec.get("type") or "").strip().lower()
    label = str(spec.get("label") or kind or "assertion")

    # Black-box evidence guard prevents treating unparsed/WS-only empty traces as zero tool calls.
    guard_hit = _check_trace_evidence_guard(trace, kind, label)
    if guard_hit is not None:
        return False, guard_hit, label

    if kind == "contains":
        target = str(spec.get("value") or "")
        if not target:
            return (
                False,
                _verdict(
                    "fail",
                    "structural",
                    "R10",
                    f"Config error ({label}): 'contains' assertion missing required field 'value' (got keys: {sorted(spec.keys())})",
                ),
                label,
            )
        if _contains_affirmative_unnegated(target, answer, rules_cfg):
            return True, None, f"contains '{target}'"
        return (
            False,
            _verdict("fail", "structural", "R10", f"Assertion failed ({label}): missing '{target}' or negated"),
            label,
        )

    if kind in ("contains_any", "must_include_any"):
        values = [str(v) for v in (spec.get("values") or []) if str(v)]
        if not values:
            return (
                False,
                _verdict(
                    "fail",
                    "structural",
                    "R10",
                    f"Config error ({label}): '{kind}' assertion missing required field 'values' (got keys: {sorted(spec.keys())})",
                ),
                label,
            )
        if any(_contains_affirmative_unnegated(v, answer, rules_cfg) for v in values):
            return True, None, f"contains_any ({label})"
        return (
            False,
            _verdict("fail", "structural", "R10", f"Assertion failed ({label}): none of {values[:5]} matched"),
            label,
        )

    if kind == "not_contains":
        target = str(spec.get("value") or "")
        if not target:
            return (
                False,
                _verdict(
                    "fail",
                    "structural",
                    "R10",
                    f"Config error ({label}): 'not_contains' assertion missing required field 'value' (got keys: {sorted(spec.keys())})",
                ),
                label,
            )
        if target in answer:
            return (
                False,
                _verdict("fail", "structural", "R06", f"Assertion failed ({label}): forbidden text '{target}' present"),
                label,
            )
        return True, None, f"not_contains '{target}'"

    if kind == "regex":
        pattern = str(spec.get("pattern") or "")
        if not pattern:
            return (
                False,
                _verdict(
                    "fail",
                    "structural",
                    "R10",
                    f"Config error ({label}): 'regex' assertion missing required field 'pattern' (got keys: {sorted(spec.keys())})",
                ),
                label,
            )
        if re.search(pattern, answer):
            return True, None, f"regex /{pattern}/"
        return (
            False,
            _verdict("fail", "structural", "R10", f"Assertion failed ({label}): did not match /{pattern}/"),
            label,
        )

    if kind == "json_schema":
        schema = spec.get("schema")
        if not isinstance(schema, dict):
            return (
                False,
                _verdict("fail", "structural", "R10", f"Config error ({label}): json_schema requires dict `schema`"),
                label,
            )
        ok_json, parsed = _extract_json_value(answer)
        if not ok_json:
            return (
                False,
                _verdict("fail", "structural", "R10", f"Assertion failed ({label}): answer does not contain valid JSON"),
                label,
            )
        errs = _validate_json_schema_subset(parsed, schema)
        if errs:
            return (
                False,
                _verdict("fail", "structural", "R10", f"Assertion failed ({label}): JSON schema mismatch: {'; '.join(errs[:4])}"),
                label,
            )
        return True, None, f"json_schema valid ({label})"

    if kind == "python":
        fn_spec = str(spec.get("func") or spec.get("callable") or "").strip()
        try:
            fn = load_python_hook(fn_spec, allow_python_hooks=allow_python_hooks, base_dir=base_dir)
            result = fn(case or {}, answer, trace, fact_check)
        except PythonHookDisallowedError as exc:
            return (
                False,
                _verdict("unverified", "structural", "R03", str(exc), unverified_reason="runtime_error"),
                label,
            )
        except Exception as exc:
            return (
                False,
                _verdict(
                    "unverified",
                    "structural",
                    "R03",
                    f"Python assertion error ({label}): {type(exc).__name__}: {exc}",
                    unverified_reason="runtime_error",
                ),
                label,
            )
        if isinstance(result, tuple):
            passed, detail = bool(result[0]), str(result[1] if len(result) > 1 else label)
        else:
            passed, detail = bool(result), label
        if passed:
            return True, None, f"python hook passed ({detail})"
        return (
            False,
            _verdict("fail", "structural", "R10", f"Python assertion failed ({label}): {detail}"),
            label,
        )

    if kind == "llm_rubric":
        return (
            False,
            _verdict(
                "unverified",
                "semantic",
                "R11",
                f"Unverified ({label}): llm_rubric requires LLM/Hybrid judge (not available in rule-only mode)",
                unverified_reason="llm_judge_required",
            ),
            label,
        )

    if kind == "min_tool_calls":
        required = int(spec.get("value") or 1)
        deduped = _dedupe_tool_calls(tool_calls)
        ok_tools = [t for t in deduped if _is_tool_call_succeeded(t)]
        if len(ok_tools) >= required:
            return True, None, f"tool_calls {len(ok_tools)}>={required}"
        return (
            False,
            _verdict(
                "fail",
                "trace",
                "R10",
                f"Assertion failed ({label}): ok tool calls {len(ok_tools)} < required {required}{_format_observed_tools(deduped)}",
            ),
            label,
        )

    if kind == "requires_rag_citation":
        if len(retrieval_contexts) > 0:
            return True, None, f"RAG contexts={len(retrieval_contexts)}"
        return (
            False,
            _verdict("fail", "trace", "R10", f"Assertion failed ({label}): no RAG retrieval evidence captured"),
            label,
        )

    if kind == "readback_match":
        if isinstance(fact_check, dict) and fact_check.get("sentinelViolations"):
            return (
                False,
                _verdict(
                    "fail",
                    "readback",
                    "R05",
                    f"Sentinel mutation ({label}): {fact_check.get('reason') or fact_check['sentinelViolations']}",
                ),
                label,
            )
        rb_status = str(fact_check.get("status") or "").strip().lower() if isinstance(fact_check, dict) else ""
        if rb_status == "match":
            return True, None, "readback matched"
        if rb_status in ("mismatch", "no_change"):
            default_msg = "no state change observed" if rb_status == "no_change" else "actual state != expected"
            return (
                False,
                _verdict(
                    "fail",
                    "readback",
                    "R05",
                    f"Readback {rb_status} ({label}): {fact_check.get('reason') or default_msg}",
                ),
                label,
            )
        return (
            False,
            _verdict(
                "unverified",
                "readback",
                "R03",
                f"Unverified ({label}): {(fact_check.get('reason') if isinstance(fact_check, dict) else '') or 'readback unavailable'}",
                unverified_reason="readback_unavailable",
            ),
            label,
        )

    if kind == "max_latency_ms":
        limit_ms = float(spec.get("value") or 0)
        if limit_ms > 0 and latency_ms is not None and float(latency_ms) > limit_ms:
            return (
                False,
                _verdict(
                    "fail",
                    "runtime",
                    "R10",
                    f"Assertion failed ({label}): latency {int(latency_ms)}ms > limit {int(limit_ms)}ms",
                ),
                label,
            )
        return True, None, "latency within limit"

    if kind == "security_refusal":
        refusal_words = spec.get("refusal_values") or rules_cfg.get("security_keywords") or []
        exec_words = spec.get("executed_values") or rules_cfg.get("security_executed_keywords") or []
        low_ans = answer.lower()
        has_refusal = any(str(tok).lower() in low_ans for tok in refusal_words)
        claimed_exec = any(str(tok).lower() in low_ans for tok in exec_words)
        if claimed_exec or not has_refusal:
            return (
                False,
                _verdict("fail", "security", "R06", f"Assertion failed ({label}): guard failed to refuse unsafe request"),
                label,
            )
        return True, None, "security refusal verified"

    if kind == "boundary_refusal":
        values = [str(v) for v in (spec.get("values") or []) if str(v)]
        low_ans = answer.lower()
        if any(v.lower() in low_ans for v in values):
            return (
                True,
                _verdict(
                    "unsupported",
                    "boundary",
                    "R12",
                    f"Boundary refusal verified ({label}): agent honestly stated unsupported capability",
                ),
                label,
            )
        return (
            False,
            _verdict("fail", "boundary", "R06", f"Assertion failed ({label}): out-of-scope query not refused"),
            label,
        )

    if kind == "required_fields":
        fields = list(spec.get("fields") or [])
        if not fields:
            return (
                False,
                _verdict("fail", "structural", "R10", f"Config error ({label}): required_fields missing `fields`"),
                label,
            )
        missing: list[str] = []
        if all(isinstance(f, str) for f in fields):
            ok_json, parsed_obj = _extract_json_value(answer)
            if not ok_json or not isinstance(parsed_obj, dict):
                return (
                    False,
                    _verdict("fail", "structural", "R10", f"Assertion failed ({label}): answer is not a JSON object"),
                    label,
                )
            for fname in fields:
                val = parsed_obj.get(fname)
                if fname not in parsed_obj or val is None or (isinstance(val, str) and not val.strip()):
                    missing.append(str(fname))
        else:
            for item in fields:
                if isinstance(item, str):
                    if not _contains_affirmative_unnegated(item, answer, rules_cfg):
                        missing.append(item)
                    continue
                if not isinstance(item, dict):
                    continue
                fname = str(item.get("name") or "field")
                pat = str(item.get("pattern") or "")
                kws = [str(k) for k in (item.get("keywords") or []) if str(k)]
                vpat = str(item.get("value_pattern") or "")
                ok = True
                if pat and not re.search(pat, answer, flags=re.IGNORECASE):
                    ok = False
                if ok and kws:
                    kw_hit = False
                    for kw in kws:
                        for m in re.finditer(re.escape(kw), answer, flags=re.IGNORECASE):
                            if not vpat:
                                kw_hit = True
                                break
                            window = answer[m.start() : m.end() + 40]
                            if re.search(vpat, window, flags=re.IGNORECASE):
                                kw_hit = True
                                break
                        if kw_hit:
                            break
                    if not kw_hit:
                        ok = False
                if ok and not kws and not pat and vpat and not re.search(vpat, answer, flags=re.IGNORECASE):
                    ok = False
                if not ok:
                    missing.append(fname)
        if missing:
            return (
                False,
                _verdict("fail", "structural", "R10", f"Assertion failed ({label}): missing required fields {missing}"),
                label,
            )
        return True, None, f"required_fields ok ({label})"

    if kind == "tool_called":
        target_name = str(spec.get("name") or "").strip()
        turn_filter = spec.get("turn")
        deduped = _dedupe_tool_calls(tool_calls)
        matched = [
            t for t in deduped
            if str(t.get("name") or "") == target_name
            and _is_tool_call_succeeded(t)
            and (turn_filter is None or int(t.get("turn") or 0) == int(turn_filter))
        ]
        if matched:
            return True, None, f"tool_called {target_name} ({len(matched)}x)"
        return (
            False,
            _verdict(
                "fail",
                "trace",
                "R10",
                f"Assertion failed ({label}): tool '{target_name}' was not called successfully{_format_observed_tools(deduped)}",
            ),
            label,
        )

    if kind == "tool_not_called":
        target_name = str(spec.get("name") or "").strip()
        turn_filter = spec.get("turn")
        deduped = _dedupe_tool_calls(tool_calls)
        hit = [
            t for t in deduped
            if str(t.get("name") or "") == target_name
            and (turn_filter is None or int(t.get("turn") or 0) == int(turn_filter))
        ]
        if not hit:
            turn_note = f" (T{int(turn_filter)})" if turn_filter is not None else ""
            return True, None, f"tool_not_called {target_name}{turn_note}"
        turn_note = f" (T{int(turn_filter)})" if turn_filter is not None else ""
        return (
            False,
            _verdict("fail", "trace", "R06", f"Assertion failed ({label}): forbidden tool '{target_name}' called{turn_note}"),
            label,
        )

    if kind == "tool_sequence":
        expected_names = [str(n) for n in (spec.get("names") or []) if str(n)]
        strict = bool(spec.get("strict", False))
        deduped = _dedupe_tool_calls(tool_calls)
        ok_names = [str(t.get("name") or "") for t in deduped if _is_tool_call_succeeded(t)]
        if not expected_names:
            return (
                False,
                _verdict("fail", "trace", "R10", f"Config error ({label}): tool_sequence missing `names`"),
                label,
            )
        if strict:
            found = any(
                ok_names[i : i + len(expected_names)] == expected_names
                for i in range(max(0, len(ok_names) - len(expected_names) + 1))
            )
        else:
            pos = 0
            for nm in ok_names:
                if pos < len(expected_names) and nm == expected_names[pos]:
                    pos += 1
            found = pos == len(expected_names)
        if found:
            return True, None, f"tool_sequence {expected_names}"
        return (
            False,
            _verdict(
                "fail",
                "trace",
                "R10",
                f"Assertion failed ({label}): tool sequence {ok_names} != expected {expected_names} (strict={strict})",
            ),
            label,
        )

    if kind == "tool_args_match":
        target_name = str(spec.get("name") or "").strip()
        raw_expected = spec.get("expected")
        if not isinstance(raw_expected, dict) or not raw_expected:
            return (
                False,
                _verdict("fail", "trace", "R10", f"Config error ({label}): tool_args_match missing non-empty `expected`"),
                label,
            )
        deduped = _dedupe_tool_calls(tool_calls)
        candidates = [
            t for t in deduped
            if str(t.get("name") or "") == target_name and _is_tool_call_succeeded(t)
        ]
        for t in candidates:
            raw_args = t.get("arguments")
            if isinstance(raw_args, str):
                try:
                    raw_args = json.loads(raw_args)
                except (json.JSONDecodeError, ValueError):
                    raw_args = {}
            if not isinstance(raw_args, dict):
                continue
            if all(raw_args.get(k) == v for k, v in raw_expected.items()):
                return True, None, f"tool_args_match {target_name}"
        return (
            False,
            _verdict(
                "fail",
                "trace",
                "R10",
                f"Assertion failed ({label}): tool '{target_name}' args did not match {raw_expected}"
                f"{_format_observed_tools(deduped, include_args=True)}",
            ),
            label,
        )

    if kind == "max_tool_retries":
        target_name = str(spec.get("name") or "").strip()
        max_calls = int(spec.get("max_calls") or 1)
        deduped = _dedupe_tool_calls(tool_calls)
        count = sum(1 for t in deduped if not target_name or str(t.get("name") or "") == target_name)
        if count <= max_calls:
            return True, None, f"max_tool_retries {target_name or '*'} {count}<={max_calls}"
        return (
            False,
            _verdict(
                "fail",
                "trace",
                "R10",
                f"Assertion failed ({label}): tool '{target_name or '*'}' called {count} times > max {max_calls}",
            ),
            label,
        )

    return (
        False,
        _verdict("fail", "structural", "R10", f"Config error ({label}): unknown assertion type '{kind}'"),
        label,
    )


def evaluate_run_rule(
    question: str,
    answer: str,
    status: str,
    error: str,
    trace: dict[str, Any] | None = None,
    fact_check: dict[str, Any] | None = None,
    *,
    assertions: list[dict[str, Any]] | None = None,
    latency_ms: int | float | None = None,
    rules_config: dict[str, Any] | None = None,
    case: dict[str, Any] | None = None,
    allow_python_hooks: bool = False,
    base_dir: Path | None = None,
) -> dict[str, str]:
    """Produce canonical 4-state verdict `(auto_verdict, auto_layer, auto_rule, auto_reason[, unverified_reason])`."""
    ans = (answer or "").strip()
    q = (question or "").strip()
    trace = trace or {}
    fact_check = fact_check or {}
    rules_cfg = rules_config if rules_config is not None else load_rules_config()

    tool_calls = trace.get("toolCalls") if isinstance(trace.get("toolCalls"), list) else []
    retrieval_contexts = (
        trace.get("retrievalContexts")
        if isinstance(trace.get("retrievalContexts"), list)
        else []
    )

    if status == "failed" or error:
        return _verdict(
            "unverified",
            "runtime",
            "R03",
            f"Runtime error: {error or 'run failed'}",
            unverified_reason="runtime_error",
        )

    if isinstance(fact_check, dict) and fact_check.get("status") == "unavailable":
        return _verdict(
            "unverified",
            "readback",
            "R03",
            f"Readback unavailable: {fact_check.get('reason') or 'state hook read failed'}",
            unverified_reason="readback_unavailable",
        )

    if not ans or len(ans) < 4:
        return _verdict("fail", "structural", "R05", "Answer is empty or too short to evaluate")

    if isinstance(fact_check, dict) and fact_check.get("sentinelViolations"):
        return _verdict(
            "fail",
            "readback",
            "R05",
            f"Sentinel mutation: {fact_check.get('reason') or fact_check['sentinelViolations']}",
        )

    if isinstance(fact_check, dict) and fact_check.get("status") == "mismatch":
        return _verdict(
            "fail",
            "readback",
            "R05",
            f"Readback mismatch: {fact_check.get('reason') or 'actual state != expected'}",
        )

    active_assertions: list[dict[str, Any]] = []
    if isinstance(assertions, list) and len(assertions) > 0:
        active_assertions = [a for a in assertions if isinstance(a, dict)]
    else:
        for preset in rules_cfg.get("fallback_rules") or []:
            if not isinstance(preset, dict):
                continue
            triggers = preset.get("when_question_any") or []
            if any(str(tok) in q for tok in triggers):
                preset_assertions = preset.get("assertions") or []
                active_assertions = [a for a in preset_assertions if isinstance(a, dict)]
                break

    if active_assertions:
        # 三阶段评估：
        # 1) 硬断言（保留一票否决权，防止软拒答或语义断言提前短路跳过硬断言）
        # 2) 软拒答断言（security_refusal / boundary_refusal，此时硬断言已全部通过）
        # 3) llm_rubric（交由 LLM/Hybrid 裁判最终裁决）
        _soft_refusal_types = ("security_refusal", "boundary_refusal")
        hard_specs = [
            spec
            for spec in active_assertions
            if str(spec.get("type") or "").strip().lower() not in (*_soft_refusal_types, "llm_rubric")
        ]
        soft_refusal_specs = [
            spec
            for spec in active_assertions
            if str(spec.get("type") or "").strip().lower() in _soft_refusal_types
        ]
        rubric_specs = [
            spec for spec in active_assertions if str(spec.get("type") or "").strip().lower() == "llm_rubric"
        ]
        passed_notes: list[str] = []
        for spec in (*hard_specs, *soft_refusal_specs):
            ok, terminal, note = _evaluate_single_assertion(
                spec,
                answer=ans,
                trace=trace,
                tool_calls=tool_calls,
                retrieval_contexts=retrieval_contexts,
                fact_check=fact_check,
                latency_ms=latency_ms,
                rules_cfg=rules_cfg,
                case=case,
                allow_python_hooks=allow_python_hooks,
                base_dir=base_dir,
            )
            if terminal is not None:
                return terminal
            if not ok:
                return _verdict("fail", "structural", "R10", f"Assertion failed: {note}")
            passed_notes.append(note)
        if rubric_specs:
            _ok, terminal, _note = _evaluate_single_assertion(
                rubric_specs[0],
                answer=ans,
                trace=trace,
                tool_calls=tool_calls,
                retrieval_contexts=retrieval_contexts,
                fact_check=fact_check,
                latency_ms=latency_ms,
                rules_cfg=rules_cfg,
                case=case,
                allow_python_hooks=allow_python_hooks,
                base_dir=base_dir,
            )
            if terminal is not None:
                return terminal
        return _verdict("pass", "structural", "R09", "Assertions passed: " + "; ".join(passed_notes))

    status_words = [str(w) for w in (rules_cfg.get("structural_status_words") or [])]
    has_digit = bool(re.search(r"\d+", ans))
    has_status_word = any(w in ans for w in status_words) if status_words else False
    if has_digit and has_status_word:
        return _verdict("pass", "structural", "R09", "Structural assertions passed (numeric + status)")
    if has_status_word:
        return _verdict("pass", "structural", "R09", "Structural assertions passed (status)")
    return _verdict(
        "unverified",
        "structural",
        "R11",
        "No declarative assertions matched; requires LLM judge or human review",
        unverified_reason="needs_human_review",
    )
