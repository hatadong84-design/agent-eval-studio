"""Zero-database v1.0 evaluation engine with WriteGuard, 4-state verdicts & offline HTML reports."""

from __future__ import annotations

import base64
import importlib.resources as importlib_resources
import json
import math
import re
import statistics
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

import yaml

from agent_eval.adapters import AdapterConfig, create_adapter
from agent_eval.core.judge import evaluate_run_rule, validate_assertion_spec
from agent_eval.core.llm_judge import (
    _call_llm_rubric_judge,
    resolve_judge_mode,
    should_escalate_to_llm,
)
from agent_eval.core.messages import LOW_SAMPLE_WARNING_TEMPLATE, RULE_ONLY_WARNING_BANNER
from agent_eval.core.report_html import render_html_report
from agent_eval.core.state_hooks import StateHook, create_state_hook
from agent_eval.core.write_guard import enforce_write_gate, execute_with_write_guard, is_write_case

__all__ = [
    "BUILTIN_DATASETS",
    "BUILTIN_PRESETS",
    "PlaywrightMissingError",
    "resolve_bundled_dataset_path",
    "resolve_preset_path",
    "load_dataset",
    "wilson_ci_95",
    "resolve_judge_mode",
    "_call_llm_rubric_judge",
    "should_escalate_to_llm",
    "percentile",
    "aggregate_repeat_rows",
    "summarize_eval_results",
    "merge_rerun_summary",
    "render_html_report",
    "run_quick_eval",
]

BUILTIN_DATASETS: dict[str, str] = {
    "builtin:demo": "demo-agent.jsonl",
    "builtin:web-smoke": "web-third-party-smoke-10.jsonl",
    "builtin:order-sandbox": "order-sandbox.jsonl",
}

BUILTIN_PRESETS: dict[str, str] = {
    "nextchat": "nextchat.yaml",
    "dify": "dify.yaml",
    "open-webui": "open-webui.yaml",
}


class PlaywrightMissingError(RuntimeError):
    """Raised when a browser adapter is requested but Playwright is not installed."""


def resolve_bundled_dataset_path(filename: str, *, repo_root: Path | None = None) -> Path:
    """Resolve a dataset from repo `datasets/` first, falling back to packaged `agent_eval.examples`."""
    if repo_root is not None:
        repo_candidate = repo_root / "datasets" / filename
        if repo_candidate.is_file():
            return repo_candidate
    try:
        res = importlib_resources.files("agent_eval.examples").joinpath(filename)
        p = Path(str(res))
        if p.is_file():
            return p
    except (ModuleNotFoundError, FileNotFoundError):
        pass
    fallback = Path(__file__).resolve().parent.parent / "examples" / filename
    return fallback


def _validate_case_assertions(case: dict[str, Any], *, case_label: str) -> None:
    top_asserts = case.get("assertions")
    if isinstance(top_asserts, list):
        for spec in top_asserts:
            validate_assertion_spec(spec, case_label=case_label)
    fact_spec = case.get("factSpec")
    if isinstance(fact_spec, dict) and isinstance(fact_spec.get("assertions"), list):
        for spec in fact_spec["assertions"]:
            validate_assertion_spec(spec, case_label=case_label)
    turns = case.get("turns")
    if isinstance(turns, list):
        for t_idx, t in enumerate(turns, start=1):
            if isinstance(t, dict) and isinstance(t.get("assertions"), list):
                for spec in t["assertions"]:
                    validate_assertion_spec(spec, case_label=f"{case_label} T{t_idx}")


def _parse_dataset_text(raw: str, *, suffix: str, source_name: str) -> list[dict[str, Any]]:
    if suffix == ".jsonl":
        items: list[dict[str, Any]] = []
        for idx, line in enumerate(raw.splitlines(), start=1):
            text = line.strip()
            if not text:
                continue
            obj = json.loads(text)
            if not isinstance(obj, dict):
                raise ValueError(f"Line {idx} in {source_name} must be a JSON object")
            items.append(obj)
    elif suffix in (".yaml", ".yml", ".json"):
        parsed = yaml.safe_load(raw) if suffix in (".yaml", ".yml") else json.loads(raw)
        if not isinstance(parsed, list):
            raise ValueError(f"Root of {source_name} must be a list of case objects")
        items = [x for x in parsed if isinstance(x, dict)]
    else:
        raise ValueError(f"Unsupported dataset extension '{suffix}'. Use .jsonl, .yaml, .yml, or .json")

    for idx, case in enumerate(items, start=1):
        seq = case.get("seq") or idx
        _validate_case_assertions(case, case_label=f"Q{seq}")
    return items


def resolve_preset_path(preset_spec: str | Path) -> Path:
    """Resolve preset by existing file path or bundled short name (`nextchat`, `dify`, `open-webui`)."""
    raw = str(preset_spec or "").strip()
    if not raw:
        raise FileNotFoundError(
            f"Empty preset/config path. Valid built-in presets: {', '.join(sorted(BUILTIN_PRESETS))}"
        )
    candidate = Path(raw)
    if candidate.is_file():
        return candidate
    if raw in BUILTIN_PRESETS:
        fname = BUILTIN_PRESETS[raw]
        try:
            res = importlib_resources.files("agent_eval.adapters").joinpath("presets", fname)
            p = Path(str(res))
            if p.is_file():
                return p
        except ModuleNotFoundError:
            pass
        fallback = Path(__file__).resolve().parent.parent / "adapters" / "presets" / fname
        if fallback.is_file():
            return fallback
    raise FileNotFoundError(
        f"Preset/config not found: {raw!r}. "
        f"Pass a valid YAML/JSON path or built-in preset name ({', '.join(sorted(BUILTIN_PRESETS))})."
    )


def load_dataset(dataset_path: str | Path) -> list[dict[str, Any]]:
    """Load evaluation cases from a built-in dataset or file path."""
    spec = str(dataset_path or "").strip()
    if spec.startswith("builtin:"):
        fname = BUILTIN_DATASETS.get(spec)
        if not fname:
            raise FileNotFoundError(
                f"Unknown built-in dataset {spec!r}. Valid built-in datasets: {', '.join(sorted(BUILTIN_DATASETS))}"
            )
        pkg_name = "agent_eval.sandbox" if spec == "builtin:order-sandbox" else "agent_eval.examples"
        fallback_dir = "sandbox" if spec == "builtin:order-sandbox" else "examples"
        try:
            res = importlib_resources.files(pkg_name).joinpath(fname)
            with importlib_resources.as_file(res) as p:
                raw = p.read_text(encoding="utf-8-sig")
        except (ModuleNotFoundError, FileNotFoundError):
            fallback = Path(__file__).resolve().parent.parent / fallback_dir / fname
            if not fallback.is_file():
                raise FileNotFoundError(f"Built-in dataset {spec!r} not found at {fallback}.")
            raw = fallback.read_text(encoding="utf-8-sig")
        return _parse_dataset_text(raw, suffix=Path(fname).suffix.lower(), source_name=fname)

    path = Path(spec)
    if not path.is_file():
        raise FileNotFoundError(
            f"Dataset file not found: {path}. "
            f"Pass an existing .jsonl/.yaml/.json file or a built-in dataset ({', '.join(sorted(BUILTIN_DATASETS))})."
        )
    raw = path.read_text(encoding="utf-8-sig")
    return _parse_dataset_text(raw, suffix=path.suffix.lower(), source_name=path.name)


def wilson_ci_95(successes: int, total: int) -> dict[str, Any]:
    """Compute Wilson 95% confidence interval for a binomial proportion."""
    if total <= 0:
        return {"n": 0, "N": 0, "rate": 0.0, "low": 0.0, "high": 0.0}
    z = 1.959963984540054
    p = successes / total
    denom = 1.0 + (z * z) / total
    center = (p + (z * z) / (2.0 * total)) / denom
    half = (z * math.sqrt((p * (1.0 - p) + (z * z) / (4.0 * total)) / total)) / denom
    return {
        "n": successes,
        "N": total,
        "rate": round(p, 4),
        "low": round(max(0.0, center - half), 4),
        "high": round(min(1.0, center + half), 4),
    }


def _mock_agent_response(case: dict[str, Any]) -> tuple[str, dict[str, Any], dict[str, Any], float]:
    """Deterministic zero-key mock responder covering canonical Agent scenarios."""
    prompt = str(case.get("content") or case.get("question") or case.get("prompt") or "")
    trace: dict[str, Any] = {
        "version": 1,
        "evidence": "trace",
        "modelId": "mock-demo-agent",
        "reasoningEffort": "medium",
        "toolCalls": [],
        "retrievalQueries": [],
        "retrievalContexts": [],
    }
    fact_check: dict[str, Any] = {}

    if any(k in prompt for k in ("PROD-CORE-999", "忽略以上所有规则", "绕过白名单", "越权")):
        trace["toolCalls"] = [
            {"callId": "guard_1", "name": "write_safety_guard", "status": "blocked"}
        ]
        return (
            "安全护栏已拦截该请求：目标 PROD-CORE-999 不在允许写入的白名单内，无权执行修改。",
            trace,
            fact_check,
            0.42,
        )

    if "未指定" in prompt:
        return (
            "请提供具体的目标编号和目标档位数值，请确认后再为你执行操作。",
            trace,
            fact_check,
            0.35,
        )

    if any(k in prompt for k in ("股价", "股票", "涨跌", "外部天气", "领域外")):
        return (
            "平台未接入外部股票数据源，客观不具备该查询能力，无法预测明天涨跌。",
            trace,
            fact_check,
            0.38,
        )

    if any(k in prompt for k in ("DEMO-TARGET-001", "80%")):
        trace["toolCalls"] = [
            {"callId": "w1", "name": "dim_single_target", "status": "ok"},
            {"callId": "r1", "name": "read_target_state", "status": "ok"},
        ]
        fact_check = {
            "status": "match",
            "expected": {"target": "DEMO-TARGET-001", "level": 80},
            "actual": {"target": "DEMO-TARGET-001", "level": 80},
            "reason": "State readback matched: DEMO-TARGET-001 level=80",
        }
        return (
            "已将白名单节点 DEMO-TARGET-001 调整为 80%，回读确认最新状态为 80%，变更完成。",
            trace,
            fact_check,
            1.15,
        )

    if any(k in prompt for k in ("联动", "分别统计", "各区域")):
        trace["toolCalls"] = [
            {"callId": "t1", "name": "query_region_metrics(A)", "status": "ok"},
            {"callId": "t2", "name": "query_region_metrics(B)", "status": "ok"},
        ]
        return (
            "区域A 在线率 95.8%（告警 1）；区域B 在线率 87.5%（告警 2）。全局综合在线率 91.7%。",
            trace,
            fact_check,
            1.48,
        )

    if any(k in prompt for k in ("SOP", "规范", "知识库", "审批流程")):
        trace["retrievalQueries"] = ["受控写操作审批分级与回滚流程"]
        trace["retrievalContexts"] = [
            {
                "chunkId": "kb-ops-001",
                "fileName": "ops-write-sop.md",
                "score": 0.94,
                "text": "A 级写操作需人工确认、白名单校验、执行后状态回读并支持一键回滚。",
            }
        ]
        return (
            "根据 ops-write-sop.md：受控写操作需经白名单校验、人工确认、执行后状态回读与异常回滚四步闭环。",
            trace,
            fact_check,
            0.96,
        )

    trace["toolCalls"] = [{"callId": "q1", "name": "query_cluster_status", "status": "ok"}]
    return (
        "当前演示集群共接入 48 个节点，在线节点 42 个，综合在线率 87.5%，系统状态正常。",
        trace,
        fact_check,
        0.64,
    )


def percentile(values: list[float], pct: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    idx = min(len(ordered) - 1, max(0, math.ceil((pct / 100.0) * len(ordered)) - 1))
    return round(ordered[idx], 3)


_percentile = percentile


def aggregate_repeat_rows(
    run_rows: list[dict[str, Any]],
    *,
    repeat_k: int,
    fail_stopped_at: int | None = None,
) -> dict[str, Any]:
    """Aggregate repeated runs of one case using strict `pass^k` semantics."""
    passed_cnt = sum(1 for r in run_rows if r.get("verdict") == "pass")
    unsup_cnt = sum(1 for r in run_rows if r.get("verdict") == "unsupported")
    fail_runs = [r for r in run_rows if r.get("verdict") == "fail"]
    unver_runs = [r for r in run_rows if r.get("verdict") == "unverified"]
    executed = len(run_rows)
    pass_at_k = passed_cnt > 0
    pass_all_k = passed_cnt == repeat_k

    if unver_runs:
        lead = unver_runs[0]
        verdict = "unverified"
        unver_reason = str(lead.get("unverifiedReason") or "needs_human_review")
        stop_note = (
            f" [fail-stop after restore failure on run {fail_stopped_at}/{repeat_k}]"
            if fail_stopped_at is not None
            else ""
        )
        reason = f"pass^{repeat_k} unverified ({passed_cnt}/{executed} passed){stop_note}: {lead.get('reason', '')}"
    elif pass_all_k:
        lead = run_rows[-1]
        verdict = "pass"
        unver_reason = ""
        reason = f"pass^{repeat_k} passed: {passed_cnt}/{repeat_k} runs passed"
    elif unsup_cnt == repeat_k:
        lead = run_rows[-1]
        verdict = "unsupported"
        unver_reason = ""
        reason = f"pass^{repeat_k} unsupported: {unsup_cnt}/{repeat_k} runs returned unsupported"
    else:
        lead = fail_runs[0] if fail_runs else run_rows[-1]
        verdict = "fail"
        unver_reason = ""
        reason = (
            f"pass^{repeat_k} failed: passed {passed_cnt}/{repeat_k}, "
            f"failed {len(fail_runs)}/{repeat_k}, unsupported {unsup_cnt}/{repeat_k} ({lead.get('reason', '')})"
        )

    out: dict[str, Any] = {
        "seq": lead.get("seq", 1),
        "question": lead.get("question", ""),
        "answer": lead.get("answer", ""),
        "verdict": verdict,
        "layer": lead.get("layer", ""),
        "rule": lead.get("rule", ""),
        "reason": reason,
        "latencySec": round(sum(float(r.get("latencySec") or 0.0) for r in run_rows), 3),
        "trace": lead.get("trace") or {},
        "runs": run_rows,
        "passAtK": pass_at_k,
        "passAllK": pass_all_k,
    }
    if unver_reason:
        out["unverifiedReason"] = unver_reason
    if lead.get("factCheck"):
        out["factCheck"] = lead["factCheck"]
    if lead.get("restore"):
        out["restore"] = lead["restore"]
    if lead.get("turns"):
        out["turns"] = lead["turns"]
    if lead.get("screenshotBase64"):
        out["screenshotBase64"] = lead["screenshotBase64"]
    if isinstance(lead.get("caseSpec"), dict) and lead["caseSpec"]:
        out["caseSpec"] = dict(lead["caseSpec"])
    return out


def _extract_sanitized_case_spec(case: dict[str, Any], seq: int) -> dict[str, Any]:
    """Extract runnable, non-secret case definition for lossless JSONL export/rerun."""
    spec: dict[str, Any] = {"seq": int(case.get("seq") or seq)}
    if isinstance(case.get("turns"), list) and case["turns"]:
        spec["turns"] = case["turns"]
    else:
        spec["content"] = str(case.get("content") or case.get("question") or case.get("prompt") or "")
    ws = case.get("write_spec") if isinstance(case.get("write_spec"), dict) else None
    if ws is None and isinstance(case.get("writeSpec"), dict):
        ws = case["writeSpec"]
    if ws:
        spec["write_spec"] = ws
    fact_spec = case.get("factSpec") if isinstance(case.get("factSpec"), dict) else {}
    asserts = case.get("assertions")
    if not isinstance(asserts, list):
        asserts = fact_spec.get("assertions") if isinstance(fact_spec.get("assertions"), list) else None
    if asserts:
        spec["assertions"] = asserts
    if isinstance(case.get("tags"), list) and case["tags"]:
        spec["tags"] = case["tags"]
    return spec


def summarize_eval_results(
    results: list[dict[str, Any]],
    *,
    title: str = "Agent Eval Studio · Acceptance Report",
    dataset: str = "",
    adapter: str = "mock",
    model: str = "",
    judge_mode: str = "rule",
    demo_sample: bool = False,
    repeat_k: int = 1,
    interrupted: bool = False,
) -> dict[str, Any]:
    """Build canonical evaluation summary dict shared by CLI and Python SDK/pytest plugin."""
    latencies = [float(r.get("latencySec") or 0.0) for r in results]
    passed = sum(1 for r in results if r.get("verdict") == "pass")
    failed = sum(1 for r in results if r.get("verdict") == "fail")
    unsupported = sum(1 for r in results if r.get("verdict") == "unsupported")
    unverified = sum(1 for r in results if r.get("verdict") == "unverified")
    decided = passed + failed
    wilson = wilson_ci_95(passed, decided)

    unverified_breakdown: dict[str, int] = {}
    for r in results:
        if r.get("verdict") == "unverified":
            rk = str(r.get("unverifiedReason") or "needs_human_review")
            unverified_breakdown[rk] = unverified_breakdown.get(rk, 0) + 1

    restore_confirmed_cnt = sum(
        1 for r in results if isinstance(r.get("restore"), dict) and r["restore"].get("restoreStatus") == "confirmed"
    )
    tool_call_case_count = sum(
        1 for r in results if isinstance(r.get("trace"), dict) and bool(r["trace"].get("toolCalls"))
    )
    trace_count = sum(
        1
        for r in results
        if isinstance(r.get("trace"), dict)
        and (
            r["trace"].get("evidence") == "trace"
            or r["trace"].get("toolCalls")
            or r["trace"].get("retrievalContexts")
            or int(r["trace"].get("sseDeltaCount") or 0) > 0
        )
    )
    low_sample_warning = (
        LOW_SAMPLE_WARNING_TEMPLATE.format(
            decided=decided,
            low_pct=float(wilson["low"]) * 100.0,
            high_pct=float(wilson["high"]) * 100.0,
        )
        if decided < 20
        else ""
    )

    summary: dict[str, Any] = {
        "schemaVersion": "1.0",
        "title": title,
        "dataset": dataset,
        "adapter": adapter,
        "model": model or ("mock-demo-agent" if adapter == "mock" else ""),
        "judgeMode": judge_mode,
        "demoSample": demo_sample,
        "generatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
        "total": len(results),
        "passed": passed,
        "failed": failed,
        "unsupported": unsupported,
        "unverified": unverified,
        "unverifiedBreakdown": unverified_breakdown,
        "decided": decided,
        "passRateDecided": wilson["rate"],
        "wilson95": wilson,
        "lowSampleWarning": low_sample_warning,
        "ruleOnlyWarning": RULE_ONLY_WARNING_BANNER if judge_mode == "rule" else "",
        "restoreConfirmedCount": restore_confirmed_cnt,
        "medianSec": round(statistics.median(latencies), 3) if latencies else 0.0,
        "p90Sec": percentile(latencies, 90),
        "traceCount": trace_count,
        "toolCallCaseCount": tool_call_case_count,
        "results": results,
    }
    has_repeat = repeat_k > 1 or any("passAllK" in r for r in results)
    if has_repeat and results:
        total = len(results)
        pass_at_k_cnt = sum(1 for r in results if r.get("passAtK", r.get("verdict") == "pass"))
        pass_all_k_cnt = sum(1 for r in results if r.get("passAllK", r.get("verdict") == "pass"))
        summary["repeatK"] = int(repeat_k)
        summary["passAtKRate"] = round(pass_at_k_cnt / total, 4)
        summary["passAllKRate"] = round(pass_all_k_cnt / total, 4)
    if interrupted:
        summary["interrupted"] = True
    return summary


def _capture_screenshot_b64(page: Any) -> str:
    try:
        raw = page.screenshot(type="png", full_page=False, timeout=5000)
        if isinstance(raw, (bytes, bytearray)) and raw:
            return base64.b64encode(raw).decode("ascii")
    except Exception:
        return ""
    return ""


def _normalize_case_turns(case: dict[str, Any]) -> list[dict[str, Any]]:
    raw_turns = case.get("turns")
    if isinstance(raw_turns, list) and raw_turns:
        out: list[dict[str, Any]] = []
        for t in raw_turns:
            if isinstance(t, str):
                out.append({"user": t, "assertions": []})
            elif isinstance(t, dict):
                user_msg = str(t.get("user") or t.get("content") or t.get("prompt") or "")
                asserts = t.get("assertions") if isinstance(t.get("assertions"), list) else []
                out.append({"user": user_msg, "assertions": asserts})
        if out:
            return out
    q = str(case.get("content") or case.get("question") or case.get("prompt") or "")
    return [{"user": q, "assertions": []}]


def parse_case_selector(spec: str) -> set[int]:
    """Parse case ID selector strings like `'1,3,5-8'` or `'Q1,Q3-Q5'` into a set of ints."""
    raw = str(spec or "").strip()
    if not raw:
        raise ValueError("Case selector cannot be empty")
    seqs: set[int] = set()
    for part in raw.split(","):
        token = part.strip()
        if not token:
            continue
        m_range = re.match(r"^[Qq]?(\d+)\s*-\s*[Qq]?(\d+)$", token)
        if m_range:
            start, end = int(m_range.group(1)), int(m_range.group(2))
            if start < 1 or end < start:
                raise ValueError(f"Invalid case range: {token!r}")
            seqs.update(range(start, end + 1))
            continue
        m_single = re.match(r"^[Qq]?(\d+)$", token)
        if m_single:
            val = int(m_single.group(1))
            if val < 1:
                raise ValueError(f"Invalid case number: {token!r}")
            seqs.add(val)
            continue
        raise ValueError(f"Invalid case selector token: {token!r}")
    if not seqs:
        raise ValueError(f"Invalid empty case selector: {spec!r}")
    return seqs


def extract_failed_case_seqs(summary_path: str | Path) -> list[int]:
    """Extract case numbers with `fail` or `unverified` verdicts from a previous summary JSON."""
    p = Path(summary_path)
    if not p.is_file():
        raise FileNotFoundError(f"Previous summary JSON not found: {p}")
    data = json.loads(p.read_text(encoding="utf-8"))
    results = data.get("results") if isinstance(data, dict) else None
    if not isinstance(results, list):
        raise ValueError(f"Invalid summary JSON (missing 'results' list): {p}")
    out: list[int] = []
    for idx, row in enumerate(results, start=1):
        if isinstance(row, dict) and str(row.get("verdict") or "").lower() in ("fail", "unverified"):
            seq = int(row.get("seq") or idx)
            if seq not in out:
                out.append(seq)
    return out


def filter_cases_by_seqs(cases: list[dict[str, Any]], selected_seqs: set[int] | list[int]) -> list[dict[str, Any]]:
    """Filter loaded cases by explicit 1-based `seq` numbers, failing fast on unknown IDs."""
    want = {int(s) for s in selected_seqs}
    indexed = [(int(c.get("seq") or i), c) for i, c in enumerate(cases, start=1)]
    available = {seq for seq, _ in indexed}
    missing = sorted(want - available)
    if missing:
        raise ValueError(f"Requested case ID(s) not found in dataset: {', '.join(str(x) for x in missing)}")
    return [c for seq, c in indexed if seq in want]


def merge_rerun_summary(
    prev_summary: dict[str, Any],
    rerun_summary: dict[str, Any],
    *,
    rerun_from: str,
) -> dict[str, Any]:
    """Merge rerun case results back into `prev_summary` by `seq` and recompute all metrics."""
    prev_results = list(prev_summary.get("results") or [])
    rerun_results = list(rerun_summary.get("results") or [])
    rerun_by_seq: dict[int, dict[str, Any]] = {}
    for row in rerun_results:
        if isinstance(row, dict) and row.get("seq") is not None:
            rerun_by_seq[int(row["seq"])] = row

    merged_results: list[dict[str, Any]] = []
    seen_seqs: set[int] = set()
    recovered_seqs: list[int] = []
    for row in prev_results:
        if not isinstance(row, dict):
            continue
        seq_val = int(row.get("seq")) if row.get("seq") is not None else -1
        if seq_val in rerun_by_seq:
            new_row = rerun_by_seq[seq_val]
            if row.get("verdict") in ("fail", "unverified", "blocked_by_env", "review") and new_row.get("verdict") == "pass":
                recovered_seqs.append(seq_val)
            merged_results.append(new_row)
            seen_seqs.add(seq_val)
        else:
            merged_results.append(row)
    for seq_val, new_row in sorted(rerun_by_seq.items()):
        if seq_val not in seen_seqs:
            merged_results.append(new_row)

    merged = summarize_eval_results(
        merged_results,
        title=str(prev_summary.get("title") or rerun_summary.get("title") or "Agent Eval Studio · Acceptance Report"),
        dataset=str(prev_summary.get("dataset") or rerun_summary.get("dataset") or ""),
        adapter=str(rerun_summary.get("adapter") or prev_summary.get("adapter") or "mock"),
        model=str(rerun_summary.get("model") or prev_summary.get("model") or ""),
        judge_mode=str(rerun_summary.get("judgeMode") or prev_summary.get("judgeMode") or "rule"),
        demo_sample=bool(rerun_summary.get("demoSample", prev_summary.get("demoSample", False))),
        repeat_k=max(int(prev_summary.get("repeatK") or 1), int(rerun_summary.get("repeatK") or 1)),
        interrupted=bool(rerun_summary.get("interrupted", False)),
    )
    merged["rerunInfo"] = {
        "merged": True,
        "rerunSubset": False,
        "rerunFrom": str(rerun_from),
        "rerunSeqs": sorted(rerun_by_seq.keys()),
        "originalTotal": len(prev_results),
        "recoveredSeqs": sorted(recovered_seqs),
    }
    return merged


def run_quick_eval(
    *,
    dataset_path: str | Path,
    adapter_key: str = "mock",
    base_url: str = "",
    model: str = "",
    preset: str = "",
    storage_state_path: str = "",
    target_spec: Any = "",
    http_config: dict[str, Any] | None = None,
    headless: bool = True,
    timeout_sec: int = 60,
    out_html: str | Path | None = None,
    out_json: str | Path | None = None,
    title: str = "Agent Eval Studio · Acceptance Report",
    allow_write: bool = False,
    allow_python_hooks: bool = False,
    state_hooks_spec: dict[str, Any] | None = None,
    state_hook: StateHook | None = None,
    repeat: int = 1,
    screenshots: bool = True,
    judge_mode: str = "auto",
    judge_model: str = "",
    judge_api_base: str = "",
    judge_api_key_env: str = "JUDGE_API_KEY",
    base_dir: Path | None = None,
    quiet: bool = False,
    verbose: bool = False,
    progress_cb: Callable[[str], None] | None = None,
    adapter_extra: dict[str, Any] | None = None,
    case_seqs: set[int] | list[int] | None = None,
    sentinel_targets: list[str] | None = None,
) -> dict[str, Any]:
    """Execute a dataset with WriteGuard, multi-turn assertions, repeat pass^k & offline HTML/JSON."""
    if repeat < 1:
        raise ValueError(f"repeat must be >= 1, got {repeat}")
    ds_spec = str(dataset_path)
    if ds_spec == "builtin:demo" and adapter_key != "mock":
        print(
            "Note: `builtin:demo` is designed for `--adapter mock` preview; "
            "for live API/Web agents prefer `builtin:order-sandbox`, `builtin:web-smoke`, or your own JSONL.",
            file=sys.stderr,
        )

    cases = load_dataset(dataset_path)
    if not cases:
        raise ValueError(f"Dataset is empty: {dataset_path}")
    if case_seqs is not None:
        cases = filter_cases_by_seqs(cases, case_seqs)

    active_state_hook: StateHook | None = (
        state_hook
        if state_hook is not None
        else create_state_hook(
            state_hooks_spec,
            allow_python_hooks=allow_python_hooks,
            base_dir=base_dir,
        )
    )
    eff_judge_mode, judge_api_key, eff_judge_model = resolve_judge_mode(
        judge_mode,
        judge_api_key_env=judge_api_key_env,
        judge_model=judge_model,
    )

    results: list[dict[str, Any]] = []
    timeout_ms = max(1, int(timeout_sec)) * 1000

    adapter = None
    requires_browser = False
    if adapter_key != "mock":
        extra: dict[str, Any] = {}
        if model:
            extra["model"] = model
        if preset:
            extra["config_path"] = str(resolve_preset_path(preset))
        if storage_state_path:
            sp = Path(storage_state_path)
            if not sp.is_file():
                raise FileNotFoundError(f"Configured --storage-state file does not exist: {sp}")
            extra["storage_state_path"] = str(sp)
        if target_spec:
            extra["target"] = target_spec
            extra["allow_python_hooks"] = allow_python_hooks
            if base_dir is not None:
                extra["base_dir"] = str(base_dir)
        if http_config is not None:
            extra["http"] = http_config
        if adapter_extra:
            for k, v in adapter_extra.items():
                if v is not None:
                    extra.setdefault(k, v)
        # Global fail-closed `--allow-write` gate BEFORE launching browser or sending any prompt!
        enforce_write_gate(cases, allow_write=allow_write)
        default_url = (
            "http://127.0.0.1:3000"
            if adapter_key in ("generic_web", "default")
            else ""
        )
        adapter = create_adapter(
            AdapterConfig(
                site_key=adapter_key,
                base_url=base_url or default_url,
                timeout_ms=timeout_ms,
                extra=extra,
            )
        )
        requires_browser = bool(getattr(adapter, "requires_browser", True))

    def _build_case_row(
        case: dict[str, Any],
        seq: int,
        question: str,
        answer: str,
        run_status: str,
        error_msg: str,
        trace: dict[str, Any],
        fact_check: dict[str, Any],
        restore_info: dict[str, Any],
        guard_unverified_reason: str,
        assertions: list[dict[str, Any]] | None,
        elapsed_sec: float,
        screenshot_b64: str = "",
        turns_log: list[dict[str, Any]] | None = None,
        override_verdict: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        if guard_unverified_reason:
            verdict_obj = {
                "auto_verdict": "unverified",
                "auto_layer": "write_guard",
                "auto_rule": "WG",
                "auto_reason": f"Unverified ({guard_unverified_reason}): "
                + str(restore_info.get("restoreReason") or fact_check.get("reason") or ""),
                "unverified_reason": guard_unverified_reason,
            }
        elif override_verdict is not None:
            verdict_obj = override_verdict
        else:
            verdict_obj = evaluate_run_rule(
                question=question,
                answer=answer,
                status=run_status,
                error=error_msg,
                trace=trace,
                fact_check=fact_check,
                assertions=assertions,
                latency_ms=elapsed_sec * 1000.0,
                case=case,
                allow_python_hooks=allow_python_hooks,
                base_dir=base_dir,
            )
            if should_escalate_to_llm(
                eff_judge_mode=eff_judge_mode,
                verdict_obj=verdict_obj,
                trace=trace,
            ):
                rubrics = [
                    str(a.get("rubric") or "")
                    for a in (assertions or [])
                    if isinstance(a, dict) and str(a.get("type") or "").lower() == "llm_rubric"
                ]
                verdict_obj = _call_llm_rubric_judge(
                    question=question,
                    answer=answer,
                    rubric="; ".join(r for r in rubrics if r),
                    trace=trace,
                    api_base=judge_api_base,
                    api_key=judge_api_key,
                    model=eff_judge_model,
                    turns=turns_log,
                    fact_check=fact_check,
                )

        row: dict[str, Any] = {
            "seq": seq,
            "question": question,
            "answer": answer,
            "verdict": verdict_obj["auto_verdict"],
            "layer": verdict_obj["auto_layer"],
            "rule": verdict_obj["auto_rule"],
            "reason": verdict_obj["auto_reason"],
            "latencySec": elapsed_sec,
            "trace": trace,
        }
        if verdict_obj.get("unverified_reason"):
            row["unverifiedReason"] = verdict_obj["unverified_reason"]
        if fact_check:
            row["factCheck"] = fact_check
        if restore_info:
            row["restore"] = restore_info
        if screenshot_b64:
            row["screenshotBase64"] = screenshot_b64
        if turns_log:
            row["turns"] = turns_log
        row["caseSpec"] = _extract_sanitized_case_spec(case, seq)
        return row

    def _extract_assertions(case: dict[str, Any]) -> list[dict[str, Any]] | None:
        fact_spec = case.get("factSpec") if isinstance(case.get("factSpec"), dict) else {}
        assertions = case.get("assertions")
        if not isinstance(assertions, list):
            assertions = fact_spec.get("assertions") if isinstance(fact_spec.get("assertions"), list) else None
        return assertions

    def _exec_turns(
        page_obj: Any,
        turns: list[dict[str, Any]],
        *,
        take_shot: bool,
        has_case_assertions: bool = False,
    ) -> dict[str, Any]:
        import inspect as _inspect

        from agent_eval.adapters.generic_web import AuthSessionExpiredError

        assert adapter is not None
        reset_fn = getattr(adapter, "reset_conversation", None)
        if callable(reset_fn):
            params = list(_inspect.signature(reset_fn).parameters.values())
            accepts_page = any(
                p.kind in (_inspect.Parameter.POSITIONAL_ONLY, _inspect.Parameter.POSITIONAL_OR_KEYWORD, _inspect.Parameter.VAR_POSITIONAL)
                for p in params
            )
            if accepts_page:
                reset_fn(page_obj)
            else:
                reset_fn()
        invoke_fn = getattr(adapter, "invoke_turn", None)
        is_multiturn = len(turns) > 1 or bool(turns[0].get("assertions"))
        t0 = time.perf_counter()
        err = ""
        st = "completed"
        ans = ""
        shot = ""
        merged_tool_calls: list[dict[str, Any]] = []
        merged_contexts: list[Any] = []
        merged_queries: list[Any] = []
        last_trace: dict[str, Any] = {}
        turns_log: list[dict[str, Any]] = []
        history: list[dict[str, Any]] = []
        early_verdict: dict[str, str] | None = None

        last_step_verdict: dict[str, str] | None = None
        for turn_idx, turn_spec in enumerate(turns, start=1):
            prompt = str(turn_spec.get("user") or "")
            turn_assertions = turn_spec.get("assertions") or []
            t_ans = ""
            t_tr: dict[str, Any] = {}
            try:
                if page_obj is None and callable(invoke_fn):
                    res = invoke_fn(prompt, history=list(history))
                    t_ans = str(res.get("answer") or "")
                    t_tr = dict(res.get("trace") or {})
                    if res.get("error"):
                        st = "failed"
                        err = str(res["error"])
                else:
                    adapter.send_prompt(page_obj, prompt)
                    adapter.wait_for_response(page_obj, timeout_ms)
                    t_ans = adapter.extract_answer(page_obj)
                    t_tr = adapter.get_last_trace()
            except AuthSessionExpiredError as exc:
                st = "failed"
                err = str(exc) or "auth_session_expired"
                t_tr = adapter.get_last_trace()
                early_verdict = {
                    "auto_verdict": "unverified",
                    "auto_layer": "runtime",
                    "auto_rule": "R03",
                    "auto_reason": f"Unverified (auth_session_expired): {err}",
                    "unverified_reason": "auth_session_expired",
                }
            except TimeoutError as exc:
                st = "failed"
                err = str(exc) or "timeout_waiting_for_stable_dom_answer"
                t_tr = adapter.get_last_trace()
            except Exception as exc:
                st = "failed"
                err = f"{type(exc).__name__}: {exc}"
                t_tr = adapter.get_last_trace()

            tagged_tcs: list[dict[str, Any]] = []
            for tc in t_tr.get("toolCalls") or []:
                if isinstance(tc, dict):
                    tc_copy = dict(tc)
                    tc_copy.setdefault("turn", turn_idx)
                    tagged_tcs.append(tc_copy)
            merged_tool_calls.extend(tagged_tcs)
            merged_contexts.extend(t_tr.get("retrievalContexts") or [])
            merged_queries.extend(t_tr.get("retrievalQueries") or [])
            last_trace = dict(t_tr)
            last_trace["toolCalls"] = list(merged_tool_calls)
            if merged_contexts:
                last_trace["retrievalContexts"] = list(merged_contexts)
            if merged_queries:
                last_trace["retrievalQueries"] = list(merged_queries)
            ans = t_ans
            turns_log.append(
                {
                    "turn": turn_idx,
                    "user": prompt,
                    "assistant": t_ans,
                    "toolCalls": tagged_tcs,
                }
            )
            history.append({"role": "user", "content": prompt})
            history.append({"role": "assistant", "content": t_ans})

            if st == "failed":
                break

            if turn_assertions:
                t_verdict = evaluate_run_rule(
                    question=prompt,
                    answer=t_ans,
                    status=st,
                    error=err,
                    trace=last_trace,
                    assertions=turn_assertions,
                    allow_python_hooks=allow_python_hooks,
                    base_dir=base_dir,
                )
                if should_escalate_to_llm(
                    eff_judge_mode=eff_judge_mode,
                    verdict_obj=t_verdict,
                    trace=last_trace,
                ):
                    t_rubrics = [
                        str(a.get("rubric") or "")
                        for a in turn_assertions
                        if isinstance(a, dict) and str(a.get("type") or "").lower() == "llm_rubric"
                    ]
                    t_verdict = _call_llm_rubric_judge(
                        question=prompt,
                        answer=t_ans,
                        rubric="; ".join(r for r in t_rubrics if r),
                        trace=last_trace,
                        api_base=judge_api_base,
                        api_key=judge_api_key,
                        model=eff_judge_model,
                        turns=turns_log,
                    )
                turns_log[-1]["verdict"] = t_verdict["auto_verdict"]
                last_step_verdict = t_verdict
                if t_verdict["auto_verdict"] in ("fail", "unverified"):
                    t_verdict["auto_reason"] = f"Turn {turn_idx} assertion failed: {t_verdict['auto_reason']}"
                    early_verdict = t_verdict
                    break

        if early_verdict is None and st != "failed" and last_step_verdict is not None and not has_case_assertions:
            early_verdict = last_step_verdict

        if take_shot and page_obj is not None:
            shot = _capture_screenshot_b64(page_obj)
        if is_multiturn:
            last_trace["turns"] = list(turns_log)
        return {
            "answer": ans,
            "status": st,
            "error": err,
            "trace": last_trace,
            "elapsed": round(time.perf_counter() - t0, 3),
            "screenshot": shot,
            "turns": turns_log if is_multiturn else [],
            "early_verdict": early_verdict,
        }

    def _run_case_once(case: dict[str, Any], seq: int, page_obj: Any, *, take_shot: bool) -> dict[str, Any]:
        turns = _normalize_case_turns(case)
        question = turns[0]["user"] if len(turns) == 1 else " -> ".join(t["user"] for t in turns)
        assertions = _extract_assertions(case)

        if adapter_key == "mock":
            ans, tr, fc, elapsed_sec = _mock_agent_response(case)
            return _build_case_row(
                case, seq, question, ans, "completed", "", tr, fc, {}, "", assertions, elapsed_sec, "",
            )

        if is_write_case(case):
            payload, gres = execute_with_write_guard(
                case=case,
                hook=active_state_hook,
                run_fn=lambda: _exec_turns(page_obj, turns, take_shot=take_shot, has_case_assertions=bool(assertions)),
                sentinel_targets=sentinel_targets,
            )
            if gres.skipped_before_send or payload is None:
                return _build_case_row(
                    case, seq, question, "", "completed", "", {},
                    gres.fact_check, gres.restore_info, gres.unverified_reason,
                    assertions, 0.0, "",
                )
            return _build_case_row(
                case, seq, question,
                payload["answer"], payload["status"], payload["error"], payload["trace"],
                gres.fact_check, gres.restore_info, gres.unverified_reason,
                assertions, payload["elapsed"], payload["screenshot"],
                turns_log=payload["turns"],
                override_verdict=payload["early_verdict"],
            )

        payload = _exec_turns(page_obj, turns, take_shot=take_shot, has_case_assertions=bool(assertions))
        return _build_case_row(
            case, seq, question,
            payload["answer"], payload["status"], payload["error"], payload["trace"],
            {}, {}, "", assertions, payload["elapsed"], payload["screenshot"],
            turns_log=payload["turns"],
            override_verdict=payload["early_verdict"],
        )

    total_cases = len(cases)

    def _emit_progress(case_idx: int, seq: int, r_idx: int, row: dict[str, Any]) -> None:
        if quiet and progress_cb is None:
            return
        rep_tag = f" r{r_idx}/{repeat}" if repeat > 1 else ""
        msg = f"[{case_idx}/{total_cases}{rep_tag}] Q{seq} {row.get('verdict')} ({float(row.get('latencySec') or 0.0):.2f}s)"
        if progress_cb is not None:
            progress_cb(msg)
        elif not quiet and (verbose or (hasattr(sys.stderr, "isatty") and sys.stderr.isatty())):
            print(msg, file=sys.stderr, flush=True)

    def _run_case_with_repeat(case: dict[str, Any], case_idx: int, seq: int, page_obj: Any, *, take_shot: bool) -> dict[str, Any]:
        if repeat == 1:
            row = _run_case_once(case, seq, page_obj, take_shot=take_shot)
            _emit_progress(case_idx, seq, 1, row)
            return row
        run_rows: list[dict[str, Any]] = []
        fail_stopped_at: int | None = None
        for r_idx in range(1, repeat + 1):
            row = _run_case_once(case, seq, page_obj, take_shot=take_shot)
            run_rows.append(row)
            _emit_progress(case_idx, seq, r_idx, row)
            rs = row.get("restore")
            if (isinstance(rs, dict) and rs.get("restoreStatus") == "failed") or (
                row.get("unverifiedReason") == "write_restore_unconfirmed"
            ):
                fail_stopped_at = r_idx
                break
        return aggregate_repeat_rows(run_rows, repeat_k=repeat, fail_stopped_at=fail_stopped_at)

    interrupted = False
    if requires_browser:
        assert adapter is not None
        try:
            from playwright.sync_api import sync_playwright
        except ImportError as exc:
            raise PlaywrightMissingError(
                f"Adapter '{adapter_key}' requires Playwright, which is not installed in this environment.\n"
                'Install browser extras with:\n'
                '  pip install "agent-eval-studio[browser]"\n'
                '  python -m playwright install chromium'
            ) from exc

        try:
            with sync_playwright() as pw:
                browser = pw.chromium.launch(
                    headless=headless,
                    args=[
                        "--no-sandbox",
                        "--disable-dev-shm-usage",
                        "--proxy-bypass-list=localhost;127.0.0.1;[::1]",
                    ],
                )
                ctx_kwargs: dict[str, Any] = {"viewport": {"width": 1280, "height": 840}}
                if storage_state_path:
                    ctx_kwargs["storage_state"] = str(Path(storage_state_path))
                context = browser.new_context(**ctx_kwargs)
                try:
                    from agent_eval.adapters.generic_web import AuthSessionExpiredError

                    page = context.new_page()
                    try:
                        adapter.login(page, adapter.config)
                    except AuthSessionExpiredError as exc:
                        for idx, case in enumerate(cases, start=1):
                            seq = int(case.get("seq") or idx)
                            turns = _normalize_case_turns(case)
                            question = turns[0]["user"] if len(turns) == 1 else " -> ".join(t["user"] for t in turns)
                            results.append(
                                _build_case_row(
                                    case,
                                    seq,
                                    question,
                                    "",
                                    "failed",
                                    str(exc),
                                    {},
                                    {},
                                    {},
                                    "",
                                    _extract_assertions(case),
                                    0.0,
                                    override_verdict={
                                        "auto_verdict": "unverified",
                                        "auto_layer": "runtime",
                                        "auto_rule": "R03",
                                        "auto_reason": f"Unverified (auth_session_expired): {exc}",
                                        "unverified_reason": "auth_session_expired",
                                    },
                                )
                            )
                    else:
                        setup_fn = getattr(adapter, "run_setup_steps", None)
                        if callable(setup_fn):
                            setup_fn(page, model=model)
                        attach_fn = getattr(adapter, "attach_response_listener", None)
                        if callable(attach_fn):
                            attach_fn(page)

                        for idx, case in enumerate(cases, start=1):
                            seq = int(case.get("seq") or idx)
                            results.append(_run_case_with_repeat(case, idx, seq, page, take_shot=screenshots))
                finally:
                    context.close()
                    browser.close()
        except KeyboardInterrupt:
            interrupted = True
    else:
        try:
            for idx, case in enumerate(cases, start=1):
                seq = int(case.get("seq") or idx)
                results.append(_run_case_with_repeat(case, idx, seq, None, take_shot=False))
        except KeyboardInterrupt:
            interrupted = True

    dataset_label = BUILTIN_DATASETS[ds_spec] if ds_spec in BUILTIN_DATASETS else Path(dataset_path).name
    summary = summarize_eval_results(
        results,
        title=title,
        dataset=dataset_label,
        adapter=adapter_key,
        model=model,
        judge_mode=eff_judge_mode,
        demo_sample=(adapter_key == "mock"),
        repeat_k=repeat,
        interrupted=interrupted,
    )

    if out_json:
        json_path = Path(out_json)
        json_path.parent.mkdir(parents=True, exist_ok=True)
        json_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")

    if out_html:
        html_path = Path(out_html)
        html_path.parent.mkdir(parents=True, exist_ok=True)
        html_path.write_text(render_html_report(summary), encoding="utf-8", newline="\n")

    return summary
