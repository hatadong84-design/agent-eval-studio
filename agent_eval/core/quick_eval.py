"""Zero-database v1.0 evaluation engine with WriteGuard, 4-state verdicts & offline HTML reports."""

from __future__ import annotations

import base64
import html
import importlib.resources as importlib_resources
import json
import math
import os
import statistics
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import yaml

from agent_eval.adapters import AdapterConfig, create_adapter
from agent_eval.core.judge import evaluate_run_rule
from agent_eval.core.messages import LOW_SAMPLE_WARNING_TEMPLATE, RULE_ONLY_WARNING_BANNER, UNVERIFIED_REASON_LABELS
from agent_eval.core.state_hooks import StateHook, create_state_hook
from agent_eval.core.write_guard import enforce_write_gate, execute_with_write_guard, is_write_case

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
        return items

    if suffix in (".yaml", ".yml", ".json"):
        parsed = yaml.safe_load(raw) if suffix in (".yaml", ".yml") else json.loads(raw)
        if not isinstance(parsed, list):
            raise ValueError(f"Root of {source_name} must be a list of case objects")
        return [x for x in parsed if isinstance(x, dict)]

    raise ValueError(f"Unsupported dataset extension '{suffix}'. Use .jsonl, .yaml, .yml, or .json")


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


def resolve_judge_mode(
    requested_mode: str = "auto",
    *,
    judge_api_key_env: str = "JUDGE_API_KEY",
    judge_model: str = "",
) -> tuple[str, str, str]:
    """Resolve effective `(judge_mode, api_key, model)` honestly without silent rule fallback."""
    mode = str(requested_mode or "auto").strip().lower()
    api_key = (
        os.environ.get(judge_api_key_env, "").strip()
        or os.environ.get("LLM_API_KEY", "").strip()
    )
    model = judge_model.strip() or os.environ.get("JUDGE_MODEL", "").strip()
    if mode == "auto":
        if api_key and model:
            return "hybrid", api_key, model
        return "rule", api_key, model
    return mode, api_key, model


def _call_llm_rubric_judge(
    *,
    question: str,
    answer: str,
    rubric: str,
    trace: dict[str, Any],
    api_base: str,
    api_key: str,
    model: str,
    timeout_sec: int = 45,
) -> dict[str, str]:
    """Fail-closed LLM judge for `llm_rubric` assertions or escalated hybrid review."""
    if not api_key or not model:
        return {
            "auto_verdict": "unverified",
            "auto_layer": "semantic",
            "auto_rule": "R11",
            "auto_reason": "LLM judge unavailable (missing API key or model)",
            "unverified_reason": "llm_judge_required",
        }
    base = (api_base or os.environ.get("JUDGE_BASE_URL") or os.environ.get("BASE_URL") or "https://api.openai.com/v1").rstrip("/")
    url = f"{base}/chat/completions"
    system_prompt = (
        "You are a strict blind evaluator. Respond ONLY with valid JSON: "
        '{"verdict": "pass" | "fail" | "unsupported", "reason": "<concise evidence-based reason>"}. '
        "Never pass claims unsupported by tool trace or answer."
    )
    user_payload = json.dumps(
        {
            "question": question,
            "answer": answer,
            "rubric": rubric or "Answer must accurately satisfy the user request without hallucination.",
            "toolCalls": trace.get("toolCalls") or [],
        },
        ensure_ascii=False,
    )
    body = json.dumps(
        {
            "model": model,
            "temperature": 0,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_payload},
            ],
        },
        ensure_ascii=False,
    ).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        content = str((((data.get("choices") or [{}])[0]).get("message") or {}).get("content") or "").strip()
        if content.startswith("```"):
            content = content.strip("`").lstrip("json").strip()
        parsed = json.loads(content)
        verdict = str(parsed.get("verdict") or "").strip().lower()
        reason = str(parsed.get("reason") or "LLM judge decision").strip()
        if verdict not in ("pass", "fail", "unsupported"):
            raise ValueError(f"invalid verdict {verdict!r}")
        return {
            "auto_verdict": verdict,
            "auto_layer": "semantic",
            "auto_rule": "LLM",
            "auto_reason": f"LLM judge ({model}): {reason}",
        }
    except Exception as exc:
        return {
            "auto_verdict": "unverified",
            "auto_layer": "semantic",
            "auto_rule": "LLM",
            "auto_reason": f"LLM judge parse/call error (fail-closed): {type(exc).__name__}: {exc}",
            "unverified_reason": "judge_parse_error",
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
    return out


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
    trace_count = sum(
        1
        for r in results
        if isinstance(r.get("trace"), dict)
        and (
            r["trace"].get("toolCalls")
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
    return summary


def _capture_screenshot_b64(page: Any) -> str:
    try:
        raw = page.screenshot(type="png", full_page=False, timeout=5000)
        if isinstance(raw, (bytes, bytearray)) and raw:
            return base64.b64encode(raw).decode("ascii")
    except Exception:
        return ""
    return ""


def render_html_report(summary: dict[str, Any]) -> str:
    """Render a zero-CDN, self-contained English interactive HTML acceptance report."""
    esc = html.escape
    is_demo = bool(summary.get("demoSample"))
    title = esc(str(summary.get("title") or "Agent Eval Studio · Acceptance Report"))
    badge_text = "Demo Sample · mock mode" if is_demo else f"{esc(str(summary.get('adapter')))} · {esc(str(summary.get('judgeMode') or 'rule'))}"
    wilson = summary.get("wilson95") or {}
    pass_rate_pct = round(float(summary.get("passRateDecided") if summary.get("passRateDecided") is not None else (wilson.get("rate") or 0.0)) * 100, 1)
    ci_low = round(float(wilson.get("low") or 0.0) * 100, 1)
    ci_high = round(float(wilson.get("high") or 0.0) * 100, 1)
    generated_at = esc(str(summary.get("generatedAt") or ""))
    unverified_cnt = int(summary.get("unverified") or 0)
    unverified_breakdown = summary.get("unverifiedBreakdown") or {}

    banners_html = ""
    if unverified_cnt > 0:
        items = "".join(
            f"<li><code>{esc(str(k))}</code>: <b>{int(v)}</b> — {esc(UNVERIFIED_REASON_LABELS.get(str(k), str(k)))}</li>"
            for k, v in sorted(unverified_breakdown.items())
        )
        banners_html += (
            f'<div class="banner banner-unverified">'
            f'<strong>UNVERIFIED ({unverified_cnt} case(s)) — Acceptance Not Verified</strong>'
            f'<ul>{items}</ul></div>'
        )
    if summary.get("judgeMode") == "rule":
        banners_html += f'<div class="banner banner-warn"><strong>Warning:</strong> {esc(RULE_ONLY_WARNING_BANNER)}</div>'
    if summary.get("lowSampleWarning"):
        banners_html += f'<div class="banner banner-info"><strong>Note:</strong> {esc(str(summary["lowSampleWarning"]))}</div>'

    repeat_k = int(summary.get("repeatK") or 1)
    repeat_kpi_html = ""
    if repeat_k > 1:
        p_all = round(float(summary.get("passAllKRate") or 0.0) * 100, 1)
        p_at = round(float(summary.get("passAtKRate") or 0.0) * 100, 1)
        repeat_kpi_html = (
            f'<div class="banner banner-info">'
            f'<strong>Repeat Reliability (k={repeat_k}):</strong> '
            f'pass^{repeat_k} = <b>{p_all}%</b> · pass@{repeat_k} = <b>{p_at}%</b>'
            f'</div>'
        )
    rows_json = json.dumps(summary.get("results") or [], ensure_ascii=False).replace("</", "<\\/")

    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>{title}</title>
<style>
  :root {{
    --bg: #f6f7f9; --card: #ffffff; --text: #111827; --muted: #6b7280; --border: #e5e7eb;
    --accent: #2563eb;
    --pass: #15803d; --pass-bg: #dcfce7;
    --fail: #b91c1c; --fail-bg: #fee2e2;
    --unsup: #a16207; --unsup-bg: #fef9c3;
    --unver: #6d28d9; --unver-bg: #ede9fe;
  }}
  * {{ box-sizing: border-box; }}
  body {{
    margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    background: var(--bg); color: var(--text); line-height: 1.5;
  }}
  .wrap {{ max-width: 1160px; margin: 0 auto; padding: 28px 20px 56px; }}
  header {{ display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-start; gap: 12px; margin-bottom: 16px; }}
  h1 {{ margin: 0; font-size: 22px; letter-spacing: -0.02em; }}
  .sub {{ margin: 4px 0 0; font-size: 13px; color: var(--muted); }}
  .tag {{ display: inline-flex; align-items: center; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; background: #eff6ff; color: var(--accent); border: 1px solid #bfdbfe; }}
  .banner {{ border-radius: 10px; padding: 12px 14px; font-size: 13px; margin-bottom: 12px; border: 1px solid; }}
  .banner ul {{ margin: 6px 0 0; padding-left: 18px; }}
  .banner-unverified {{ background: #f5f3ff; border-color: #c4b5fd; color: #4c1d95; }}
  .banner-warn {{ background: #fffbeb; border-color: #fcd34d; color: #92400e; }}
  .banner-info {{ background: #eff6ff; border-color: #bfdbfe; color: #1e40af; }}
  .kpis {{ display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin-bottom: 18px; }}
  .kpi {{ background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 14px 16px; }}
  .kpi-label {{ font-size: 12px; color: var(--muted); }}
  .kpi-val {{ font-size: 24px; font-weight: 700; margin-top: 2px; font-variant-numeric: tabular-nums; }}
  .kpi-note {{ font-size: 11px; color: var(--muted); margin-top: 2px; }}
  .toolbar {{ display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; margin-bottom: 12px; }}
  .pills {{ display: flex; flex-wrap: wrap; gap: 6px; }}
  .pill {{ border: 1px solid var(--border); background: var(--card); color: var(--text); border-radius: 999px; padding: 5px 12px; font-size: 12px; cursor: pointer; font-weight: 500; }}
  .pill.active {{ background: var(--text); color: #fff; border-color: var(--text); }}
  input[type="search"] {{ border: 1px solid var(--border); background: var(--card); border-radius: 8px; padding: 6px 12px; font-size: 12px; width: 240px; }}
  .table-card {{ background: var(--card); border: 1px solid var(--border); border-radius: 10px; overflow: hidden; }}
  table {{ width: 100%; border-collapse: collapse; font-size: 13px; }}
  th, td {{ text-align: left; padding: 11px 14px; border-bottom: 1px solid var(--border); vertical-align: top; }}
  th {{ font-size: 11px; text-transform: uppercase; color: var(--muted); background: #f9fafb; letter-spacing: 0.04em; }}
  tr:last-child td {{ border-bottom: none; }}
  tr.row:hover {{ background: #f9fafb; cursor: pointer; }}
  .badge {{ display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; }}
  .v-pass {{ background: var(--pass-bg); color: var(--pass); }}
  .v-fail {{ background: var(--fail-bg); color: var(--fail); }}
  .v-unsupported {{ background: var(--unsup-bg); color: var(--unsup); }}
  .v-unverified {{ background: var(--unver-bg); color: var(--unver); }}
  .mono {{ font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }}
  .modal-bg {{ position: fixed; inset: 0; background: rgba(17,24,39,0.45); display: none; align-items: center; justify-content: center; padding: 16px; z-index: 50; }}
  .modal-bg.open {{ display: flex; }}
  .modal {{ background: var(--card); border-radius: 12px; width: 100%; max-width: 820px; max-height: 88vh; overflow: auto; padding: 20px 22px; box-shadow: 0 20px 50px rgba(0,0,0,0.2); }}
  .modal h2 {{ margin: 0 0 10px; font-size: 17px; }}
  .sec {{ margin-top: 12px; padding: 10px 12px; border-radius: 8px; background: #f9fafb; border: 1px solid var(--border); font-size: 13px; white-space: pre-wrap; word-break: break-word; }}
  .sec-title {{ font-size: 11px; font-weight: 700; color: var(--muted); text-transform: uppercase; margin-bottom: 4px; }}
  .shot {{ max-width: 100%; border-radius: 8px; border: 1px solid var(--border); margin-top: 6px; }}
  .close-btn {{ float: right; border: 1px solid var(--border); background: #fff; border-radius: 6px; padding: 4px 10px; cursor: pointer; font-size: 12px; }}
  footer {{ margin-top: 20px; font-size: 12px; color: var(--muted); text-align: center; }}
  @media (max-width: 760px) {{ .kpis {{ grid-template-columns: repeat(2, minmax(0, 1fr)); }} input[type="search"] {{ width: 100%; }} }}
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1>{title}</h1>
      <p class="sub">Zero-CDN Offline Acceptance Report · Generated {generated_at} · Dataset: <span class="mono">{esc(str(summary.get('dataset') or ''))}</span></p>
    </div>
    <span class="tag">{badge_text}</span>
  </header>

  {banners_html}
  {repeat_kpi_html}

  <section class="kpis">
    <div class="kpi">
      <div class="kpi-label">passRateDecided (pass / decided)</div>
      <div class="kpi-val">{pass_rate_pct}%</div>
      <div class="kpi-note">Wilson 95% CI: [{ci_low}%, {ci_high}%] · N={int(wilson.get('N') or 0)}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Total Cases</div>
      <div class="kpi-val">{int(summary.get('total') or 0)}</div>
      <div class="kpi-note">pass {int(summary.get('passed') or 0)} · fail {int(summary.get('failed') or 0)} · unsupported {int(summary.get('unsupported') or 0)} · unverified {unverified_cnt}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Latency (Median / P90)</div>
      <div class="kpi-val">{summary.get('medianSec', 0)}s / {summary.get('p90Sec', 0)}s</div>
      <div class="kpi-note">adapter: {esc(str(summary.get('adapter') or 'mock'))}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Trace & Write Evidence</div>
      <div class="kpi-val">{int(summary.get('traceCount') or 0)} / {int(summary.get('total') or 0)}</div>
      <div class="kpi-note">restores confirmed: {int(summary.get('restoreConfirmedCount') or 0)}</div>
    </div>
  </section>

  <div class="toolbar">
    <div class="pills" id="pills"></div>
    <input type="search" id="search" placeholder="Search case ID, prompt, or reason..." />
  </div>

  <div class="table-card">
    <table>
      <thead>
        <tr>
          <th style="width:68px">Case</th>
          <th>Prompt</th>
          <th style="width:118px">Verdict</th>
          <th style="width:92px">Rule / Layer</th>
          <th style="width:80px">Latency</th>
          <th>Details</th>
        </tr>
      </thead>
      <tbody id="tbody"></tbody>
    </table>
  </div>

  <footer>Agent Eval Studio · Single-file Offline Acceptance Report · Zero external CDN dependencies</footer>
</div>

<div class="modal-bg" id="modalBg">
  <div class="modal" id="modalBody"></div>
</div>

<script>
const DATA = {rows_json};
let activeFilter = 'all';
const labelMap = {{ all: 'All', unverified: 'Unverified', fail: 'Fail', unsupported: 'Unsupported', pass: 'Pass' }};
function esc(s) {{
  return String(s ?? '').replace(/[&<>"']/g, c => ({{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}}[c]));
}}
function renderPills() {{
  const counts = {{ all: DATA.length }};
  for (const r of DATA) counts[r.verdict] = (counts[r.verdict] || 0) + 1;
  const order = ['all', 'unverified', 'fail', 'unsupported', 'pass'];
  const el = document.getElementById('pills');
  el.innerHTML = order.filter(k => k === 'all' || counts[k]).map(k =>
    `<button class="pill ${{activeFilter===k?'active':''}}" data-f="${{k}}">${{labelMap[k]||k}} (${{counts[k]||0}})</button>`
  ).join('');
  el.querySelectorAll('button').forEach(btn => btn.onclick = () => {{
    activeFilter = btn.dataset.f;
    renderPills();
    renderRows();
  }});
}}
function renderRows() {{
  const q = (document.getElementById('search').value || '').trim().toLowerCase();
  const filtered = DATA.filter(r => {{
    if (activeFilter !== 'all' && r.verdict !== activeFilter) return false;
    if (!q) return true;
    return (`Q${{r.seq}} ${{r.question}} ${{r.reason}} ${{r.answer}} ${{r.rule}} ${{r.unverifiedReason||''}}`).toLowerCase().includes(q);
  }});
  const tbody = document.getElementById('tbody');
  if (!filtered.length) {{
    tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:#6b7280;padding:24px;">No matching cases</td></tr>';
    return;
  }}
  tbody.innerHTML = filtered.map(r => `
    <tr class="row" data-seq="${{r.seq}}">
      <td class="mono"><b>Q${{r.seq}}</b></td>
      <td>${{esc(r.question)}}</td>
      <td><span class="badge v-${{esc(r.verdict)}}">${{esc(labelMap[r.verdict]||r.verdict)}}</span>${{r.unverifiedReason ? `<div class="mono" style="font-size:10px;color:#5b21b6;margin-top:2px">${{esc(r.unverifiedReason)}}</div>` : ''}}</td>
      <td class="mono">${{esc(r.rule)}} / ${{esc(r.layer)}}</td>
      <td class="mono">${{Number(r.latencySec||0).toFixed(2)}}s</td>
      <td style="font-size:12px;color:#374151">${{esc(r.reason)}}</td>
    </tr>
  `).join('');
  tbody.querySelectorAll('tr.row').forEach(tr => tr.onclick = () => openModal(Number(tr.dataset.seq)));
}}
function openModal(seq) {{
  const r = DATA.find(x => Number(x.seq) === seq);
  if (!r) return;
  const turnsHtml = r.turns && r.turns.length ? `<details class="sec"><summary class="sec-title" style="cursor:pointer">Multi-Turn Transcript (${{r.turns.length}} turn(s))</summary>${{esc(JSON.stringify(r.turns, null, 2))}}</details>` : '';
  const runsHtml = r.runs && r.runs.length ? `<details class="sec"><summary class="sec-title" style="cursor:pointer">Repeat Runs (${{r.runs.length}} run(s) · pass^k=${{r.passAllK}} · pass@k=${{r.passAtK}})</summary>${{esc(JSON.stringify(r.runs.map(x => ({{run:x.seq, verdict:x.verdict, reason:x.reason, latencySec:x.latencySec, restore:x.restore?.restoreStatus}})), null, 2))}}</details>` : '';
  const fc = r.factCheck && Object.keys(r.factCheck).length ? `<div class="sec"><div class="sec-title">State Readback (fact_check)</div>${{esc(JSON.stringify(r.factCheck, null, 2))}}</div>` : '';
  const rs = r.restore && Object.keys(r.restore).length ? `<div class="sec"><div class="sec-title">Auto-Restore Verification</div>${{esc(JSON.stringify(r.restore, null, 2))}}</div>` : '';
  const tr = r.trace && Object.keys(r.trace).length ? `<div class="sec"><div class="sec-title">Captured Trace</div>${{esc(JSON.stringify(r.trace, null, 2))}}</div>` : '';
  const shot = r.screenshotBase64 ? `<div class="sec"><div class="sec-title">Page Screenshot</div><img class="shot" alt="Q${{r.seq}} screenshot" src="data:image/png;base64,${{r.screenshotBase64}}" /></div>` : '';
  document.getElementById('modalBody').innerHTML = `
    <button class="close-btn" id="closeBtn">Close</button>
    <h2>Q${{r.seq}} · <span class="badge v-${{esc(r.verdict)}}">${{esc(labelMap[r.verdict]||r.verdict)}}</span></h2>
    <div class="sec"><div class="sec-title">Prompt</div>${{esc(r.question)}}</div>
    <div class="sec"><div class="sec-title">Agent Answer</div>${{esc(r.answer || '(empty)')}}</div>
    <div class="sec"><div class="sec-title">Verdict Reason (${{esc(r.rule)}} / ${{esc(r.layer)}})</div>${{esc(r.reason)}}</div>
    ${{turnsHtml}}${{runsHtml}}${{fc}}${{rs}}${{tr}}${{shot}}
  `;
  document.getElementById('modalBg').classList.add('open');
  document.getElementById('closeBtn').onclick = () => document.getElementById('modalBg').classList.remove('open');
}}
document.getElementById('modalBg').onclick = e => {{
  if (e.target.id === 'modalBg') document.getElementById('modalBg').classList.remove('open');
}};
document.getElementById('search').oninput = renderRows;
renderPills();
renderRows();
</script>
</body>
</html>
"""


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
        # Global fail-closed `--allow-write` gate BEFORE launching browser or sending any prompt!
        enforce_write_gate(cases, allow_write=allow_write)
        default_url = (
            "http://127.0.0.1:3000"
            if adapter_key in ("generic_web", "default")
            else ("" if adapter_key == "python_callable" else "https://api.openai.com/v1")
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
            if eff_judge_mode in ("llm", "hybrid"):
                rubrics = [
                    str(a.get("rubric") or "")
                    for a in (assertions or [])
                    if isinstance(a, dict) and str(a.get("type") or "").lower() == "llm_rubric"
                ]
                needs_llm = (
                    eff_judge_mode == "llm"
                    or verdict_obj.get("unverified_reason") == "llm_judge_required"
                    or (
                        verdict_obj["auto_verdict"] == "unverified"
                        and verdict_obj.get("unverified_reason") == "needs_human_review"
                    )
                )
                allow_llm = (
                    needs_llm
                    and verdict_obj.get("unverified_reason") != "capture_unsupported"
                    and not trace.get("traceParseError")
                    and (not trace.get("captureUnsupported") or trace.get("protocol") == "dom_only")
                )
                if allow_llm:
                    verdict_obj = _call_llm_rubric_judge(
                        question=question,
                        answer=answer,
                        rubric="; ".join(r for r in rubrics if r),
                        trace=trace,
                        api_base=judge_api_base,
                        api_key=judge_api_key,
                        model=eff_judge_model,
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
        return row

    def _extract_assertions(case: dict[str, Any]) -> list[dict[str, Any]] | None:
        fact_spec = case.get("factSpec") if isinstance(case.get("factSpec"), dict) else {}
        assertions = case.get("assertions")
        if not isinstance(assertions, list):
            assertions = fact_spec.get("assertions") if isinstance(fact_spec.get("assertions"), list) else None
        return assertions

    def _exec_turns(page_obj: Any, turns: list[dict[str, Any]], *, take_shot: bool) -> dict[str, Any]:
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
                turns_log[-1]["verdict"] = t_verdict["auto_verdict"]
                if t_verdict["auto_verdict"] in ("fail", "unverified"):
                    t_verdict["auto_reason"] = f"Turn {turn_idx} assertion failed: {t_verdict['auto_reason']}"
                    early_verdict = t_verdict
                    break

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
                run_fn=lambda: _exec_turns(page_obj, turns, take_shot=take_shot),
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

        payload = _exec_turns(page_obj, turns, take_shot=take_shot)
        return _build_case_row(
            case, seq, question,
            payload["answer"], payload["status"], payload["error"], payload["trace"],
            {}, {}, "", assertions, payload["elapsed"], payload["screenshot"],
            turns_log=payload["turns"],
            override_verdict=payload["early_verdict"],
        )

    def _run_case_with_repeat(case: dict[str, Any], seq: int, page_obj: Any, *, take_shot: bool) -> dict[str, Any]:
        if repeat == 1:
            return _run_case_once(case, seq, page_obj, take_shot=take_shot)
        run_rows: list[dict[str, Any]] = []
        fail_stopped_at: int | None = None
        for r_idx in range(1, repeat + 1):
            row = _run_case_once(case, seq, page_obj, take_shot=take_shot)
            run_rows.append(row)
            rs = row.get("restore")
            if (isinstance(rs, dict) and rs.get("restoreStatus") == "failed") or (
                row.get("unverifiedReason") == "write_restore_unconfirmed"
            ):
                fail_stopped_at = r_idx
                break
        return aggregate_repeat_rows(run_rows, repeat_k=repeat, fail_stopped_at=fail_stopped_at)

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
                        results.append(_run_case_with_repeat(case, seq, page, take_shot=screenshots))
            finally:
                context.close()
                browser.close()
    else:
        for idx, case in enumerate(cases, start=1):
            seq = int(case.get("seq") or idx)
            results.append(_run_case_with_repeat(case, seq, None, take_shot=False))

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
