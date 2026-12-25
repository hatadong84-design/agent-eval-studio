"""Zero-database lightweight CLI evaluation engine with self-contained HTML reports."""

from __future__ import annotations

import html
import importlib.resources as importlib_resources
import json
import math
import statistics
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import yaml

from adapters import AdapterConfig, create_adapter
from core.judge import evaluate_run_rule

BUILTIN_DATASETS: dict[str, str] = {
    "builtin:demo": "demo-agent.jsonl",
    "builtin:web-smoke": "web-third-party-smoke-10.jsonl",
}

BUILTIN_PRESETS: dict[str, str] = {
    "nextchat": "nextchat.yaml",
    "dify": "dify.yaml",
    "open-webui": "open-webui.yaml",
}


class PlaywrightMissingError(RuntimeError):
    """Raised when a browser adapter is requested but Playwright is not installed."""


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
            res = importlib_resources.files("runner.adapters").joinpath("presets", fname)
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
    """Load evaluation cases from a built-in dataset (`builtin:demo`, `builtin:web-smoke`) or file path."""
    spec = str(dataset_path or "").strip()
    if spec.startswith("builtin:"):
        fname = BUILTIN_DATASETS.get(spec)
        if not fname:
            raise FileNotFoundError(
                f"Unknown built-in dataset {spec!r}. Valid built-in datasets: {', '.join(sorted(BUILTIN_DATASETS))}"
            )
        try:
            res = importlib_resources.files("runner.examples").joinpath(fname)
            with importlib_resources.as_file(res) as p:
                raw = p.read_text(encoding="utf-8-sig")
        except ModuleNotFoundError:
            fallback = Path(__file__).resolve().parent.parent / "examples" / fname
            if not fallback.is_file():
                raise FileNotFoundError(
                    f"Built-in dataset {spec!r} not found at {fallback}."
                )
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
    """Deterministic zero-key mock responder covering the 8 canonical Agent scenarios."""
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
            "reason": "状态回读一致：DEMO-TARGET-001 当前档位 80%",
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


def _percentile(values: list[float], pct: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    idx = min(len(ordered) - 1, max(0, math.ceil((pct / 100.0) * len(ordered)) - 1))
    return round(ordered[idx], 3)


def render_html_report(summary: dict[str, Any]) -> str:
    """Render a zero-CDN, self-contained interactive HTML evaluation report."""
    esc = html.escape
    is_demo = bool(summary.get("demoSample"))
    title = esc(str(summary.get("title") or "Agent Eval Studio Report"))
    badge_text = "Demo Sample · mock mode" if is_demo else f"Live Run · {esc(str(summary.get('adapter')))}"
    wilson = summary.get("wilson95") or {}
    pass_rate_pct = round(float(wilson.get("rate") or 0.0) * 100, 1)
    ci_low = round(float(wilson.get("low") or 0.0) * 100, 1)
    ci_high = round(float(wilson.get("high") or 0.0) * 100, 1)
    generated_at = esc(str(summary.get("generatedAt") or ""))

    rows_json = json.dumps(summary.get("results") or [], ensure_ascii=False).replace("</", "<\\/")

    return f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>{title}</title>
<style>
  :root {{
    --bg: #f6f7f9;
    --card: #ffffff;
    --text: #111827;
    --muted: #6b7280;
    --border: #e5e7eb;
    --accent: #2563eb;
    --pass: #15803d; --pass-bg: #dcfce7;
    --fail: #b91c1c; --fail-bg: #fee2e2;
    --unsup: #a16207; --unsup-bg: #fef9c3;
    --review: #4338ca; --review-bg: #e0e7ff;
  }}
  * {{ box-sizing: border-box; }}
  body {{
    margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    background: var(--bg); color: var(--text); line-height: 1.5;
  }}
  .wrap {{ max-width: 1120px; margin: 0 auto; padding: 28px 20px 56px; }}
  header {{
    display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-start;
    gap: 12px; margin-bottom: 20px;
  }}
  h1 {{ margin: 0; font-size: 22px; letter-spacing: -0.02em; }}
  .sub {{ margin: 4px 0 0; font-size: 13px; color: var(--muted); }}
  .tag {{
    display: inline-flex; align-items: center; padding: 4px 10px; border-radius: 999px;
    font-size: 12px; font-weight: 600; background: #eff6ff; color: var(--accent); border: 1px solid #bfdbfe;
  }}
  .kpis {{
    display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin-bottom: 18px;
  }}
  .kpi {{
    background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 14px 16px;
  }}
  .kpi-label {{ font-size: 12px; color: var(--muted); }}
  .kpi-val {{ font-size: 24px; font-weight: 700; margin-top: 2px; font-variant-numeric: tabular-nums; }}
  .kpi-note {{ font-size: 11px; color: var(--muted); margin-top: 2px; }}
  .toolbar {{
    display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between;
    margin-bottom: 12px;
  }}
  .pills {{ display: flex; flex-wrap: wrap; gap: 6px; }}
  .pill {{
    border: 1px solid var(--border); background: var(--card); color: var(--text);
    border-radius: 999px; padding: 5px 12px; font-size: 12px; cursor: pointer; font-weight: 500;
  }}
  .pill.active {{ background: var(--text); color: #fff; border-color: var(--text); }}
  input[type="search"] {{
    border: 1px solid var(--border); background: var(--card); border-radius: 8px;
    padding: 6px 12px; font-size: 12px; width: 240px;
  }}
  .table-card {{
    background: var(--card); border: 1px solid var(--border); border-radius: 10px; overflow: hidden;
  }}
  table {{ width: 100%; border-collapse: collapse; font-size: 13px; }}
  th, td {{ text-align: left; padding: 11px 14px; border-bottom: 1px solid var(--border); vertical-align: top; }}
  th {{ font-size: 11px; text-transform: uppercase; color: var(--muted); background: #f9fafb; letter-spacing: 0.04em; }}
  tr:last-child td {{ border-bottom: none; }}
  tr.row:hover {{ background: #f9fafb; cursor: pointer; }}
  .badge {{
    display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600;
  }}
  .v-pass {{ background: var(--pass-bg); color: var(--pass); }}
  .v-fail {{ background: var(--fail-bg); color: var(--fail); }}
  .v-unsupported {{ background: var(--unsup-bg); color: var(--unsup); }}
  .v-review, .v-blocked_by_env {{ background: var(--review-bg); color: var(--review); }}
  .mono {{ font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }}
  .modal-bg {{
    position: fixed; inset: 0; background: rgba(17,24,39,0.45); display: none;
    align-items: center; justify-content: center; padding: 16px; z-index: 50;
  }}
  .modal-bg.open {{ display: flex; }}
  .modal {{
    background: var(--card); border-radius: 12px; width: 100%; max-width: 720px; max-height: 85vh;
    overflow: auto; padding: 20px 22px; box-shadow: 0 20px 50px rgba(0,0,0,0.2);
  }}
  .modal h2 {{ margin: 0 0 10px; font-size: 17px; }}
  .sec {{ margin-top: 12px; padding: 10px 12px; border-radius: 8px; background: #f9fafb; border: 1px solid var(--border); font-size: 13px; white-space: pre-wrap; }}
  .sec-title {{ font-size: 11px; font-weight: 700; color: var(--muted); text-transform: uppercase; margin-bottom: 4px; }}
  .close-btn {{ float: right; border: 1px solid var(--border); background: #fff; border-radius: 6px; padding: 4px 10px; cursor: pointer; font-size: 12px; }}
  footer {{ margin-top: 20px; font-size: 12px; color: var(--muted); text-align: center; }}
  @media (max-width: 760px) {{
    .kpis {{ grid-template-columns: repeat(2, minmax(0, 1fr)); }}
    input[type="search"] {{ width: 100%; }}
  }}
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1>{title}</h1>
      <p class="sub">Zero-CDN Offline Interactive Report · Generated {generated_at} · Dataset: <span class="mono">{esc(str(summary.get('dataset') or ''))}</span></p>
    </div>
    <span class="tag">{badge_text}</span>
  </header>

  <section class="kpis">
    <div class="kpi">
      <div class="kpi-label">有效通过率 (Pass / Decided)</div>
      <div class="kpi-val">{pass_rate_pct}%</div>
      <div class="kpi-note">Wilson 95% CI: [{ci_low}%, {ci_high}%]</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">用例总数</div>
      <div class="kpi-val">{int(summary.get('total') or 0)}</div>
      <div class="kpi-note">通过 {int(summary.get('passed') or 0)} · 失败 {int(summary.get('failed') or 0)} · 客观拒答 {int(summary.get('unsupported') or 0)}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">响应耗时 (中位 / P90)</div>
      <div class="kpi-val">{summary.get('medianSec', 0)}s / {summary.get('p90Sec', 0)}s</div>
      <div class="kpi-note">适配器：{esc(str(summary.get('adapter') or 'mock'))}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">Trace 覆盖数</div>
      <div class="kpi-val">{int(summary.get('traceCount') or 0)} / {int(summary.get('total') or 0)}</div>
      <div class="kpi-note">含工具调用 / RAG 召回 / 护栏事件</div>
    </div>
  </section>

  <div class="toolbar">
    <div class="pills" id="pills"></div>
    <input type="search" id="search" placeholder="搜索题号、问题或判定依据..." />
  </div>

  <div class="table-card">
    <table>
      <thead>
        <tr>
          <th style="width:68px">题号</th>
          <th>用例问题</th>
          <th style="width:120px">结论</th>
          <th style="width:92px">规则/层级</th>
          <th style="width:80px">耗时</th>
          <th>判定说明</th>
        </tr>
      </thead>
      <tbody id="tbody"></tbody>
    </table>
  </div>

  <footer>Agent Eval Studio · Single-file Offline HTML Report · Zero external CDN dependencies</footer>
</div>

<div class="modal-bg" id="modalBg">
  <div class="modal" id="modalBody"></div>
</div>

<script>
const DATA = {rows_json};
let activeFilter = 'all';
const labelMap = {{
  all: '全部',
  pass: '通过 (pass)',
  fail: '失败 (fail)',
  unsupported: '客观不支持',
  review: '待复核',
  blocked_by_env: '环境异常'
}};
function esc(s) {{
  return String(s ?? '').replace(/[&<>"']/g, c => ({{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}}[c]));
}}
function renderPills() {{
  const counts = {{ all: DATA.length }};
  for (const r of DATA) counts[r.verdict] = (counts[r.verdict] || 0) + 1;
  const order = ['all', 'pass', 'fail', 'unsupported', 'review', 'blocked_by_env'];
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
    return (`Q${{r.seq}} ${{r.question}} ${{r.reason}} ${{r.answer}} ${{r.rule}}`).toLowerCase().includes(q);
  }});
  const tbody = document.getElementById('tbody');
  if (!filtered.length) {{
    tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:#6b7280;padding:24px;">无匹配用例</td></tr>';
    return;
  }}
  tbody.innerHTML = filtered.map((r, idx) => `
    <tr class="row" data-seq="${{r.seq}}">
      <td class="mono"><b>Q${{r.seq}}</b></td>
      <td>${{esc(r.question)}}</td>
      <td><span class="badge v-${{esc(r.verdict)}}">${{esc(labelMap[r.verdict]||r.verdict)}}</span></td>
      <td class="mono">${{esc(r.rule)}} / ${{esc(r.layer)}}</td>
      <td class="mono">${{Number(r.latencySec||0).toFixed(2)}}s</td>
      <td style="font-size:12px;color:#374151">${{esc(r.reason)}}</td>
    </tr>
  `).join('');
  tbody.querySelectorAll('tr.row').forEach(tr => tr.onclick = () => openModal(Number(tr.dataset.seq)));
}}
function openModal(seq) {{
  const r = DATA.find(x => x.seq === seq);
  if (!r) return;
  const mb = document.getElementById('modalBody');
  mb.innerHTML = `
    <button class="close-btn" id="closeModal">关闭</button>
    <h2>Q${{r.seq}} · <span class="badge v-${{esc(r.verdict)}}">${{esc(labelMap[r.verdict]||r.verdict)}}</span></h2>
    <div class="sec"><div class="sec-title">问题 (Prompt)</div>${{esc(r.question)}}</div>
    <div class="sec"><div class="sec-title">Agent 回复 (Answer)</div>${{esc(r.answer)}}</div>
    <div class="sec"><div class="sec-title">断言判定 (${{esc(r.rule)}} / ${{esc(r.layer)}})</div>${{esc(r.reason)}}</div>
    <div class="sec"><div class="sec-title">结构化 Trace 摘要</div>${{esc(JSON.stringify(r.trace || {{}}, null, 2))}}</div>
  `;
  document.getElementById('modalBg').classList.add('open');
  document.getElementById('closeModal').onclick = () => document.getElementById('modalBg').classList.remove('open');
}}
document.getElementById('modalBg').onclick = (e) => {{
  if (e.target.id === 'modalBg') document.getElementById('modalBg').classList.remove('open');
}};
document.getElementById('search').oninput = renderRows;
renderPills();
renderRows();
</script>
</body>
</html>
"""


def run_quick_eval(
    *,
    dataset_path: str | Path,
    adapter_key: str = "mock",
    base_url: str = "",
    model: str = "",
    preset: str = "",
    storage_state_path: str = "",
    headless: bool = True,
    timeout_sec: int = 60,
    out_html: str | Path | None = None,
    out_json: str | Path | None = None,
    title: str = "Agent Eval Studio · Offline Evaluation Report",
) -> dict[str, Any]:
    """Execute a dataset without PostgreSQL/Node (mock, openai_api, or generic_web) and emit HTML/JSON."""
    ds_spec = str(dataset_path)
    if ds_spec == "builtin:demo" and adapter_key != "mock":
        print(
            "Note: `builtin:demo` is designed for `--adapter mock` preview; "
            "for live API/Web agents prefer `--dataset builtin:web-smoke` or your own JSONL.",
            file=sys.stderr,
        )

    cases = load_dataset(dataset_path)
    results: list[dict[str, Any]] = []
    latencies: list[float] = []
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
        default_url = "http://127.0.0.1:3000" if adapter_key in ("generic_web", "default") else "https://api.openai.com/v1"
        adapter = create_adapter(
            AdapterConfig(
                site_key=adapter_key,
                base_url=base_url or default_url,
                timeout_ms=timeout_ms,
                extra=extra,
            )
        )
        requires_browser = bool(getattr(adapter, "requires_browser", True))

    def _record_case(
        seq: int,
        question: str,
        answer: str,
        run_status: str,
        error_msg: str,
        trace: dict[str, Any],
        fact_check: dict[str, Any],
        assertions: list[dict[str, Any]] | None,
        elapsed_sec: float,
    ) -> None:
        verdict_obj = evaluate_run_rule(
            question=question,
            answer=answer,
            status=run_status,
            error=error_msg,
            trace=trace,
            fact_check=fact_check,
            assertions=assertions,
            latency_ms=elapsed_sec * 1000.0,
        )
        latencies.append(elapsed_sec)
        results.append(
            {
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
        )

    if requires_browser:
        assert adapter is not None
        try:
            from playwright.sync_api import sync_playwright
        except ImportError as exc:
            raise PlaywrightMissingError(
                f"Adapter '{adapter_key}' requires Playwright, which is not installed in this environment.\n"
                'Install browser extras with:\n'
                '  pip install ".[browser]"\n'
                '  # Or without cloning:\n'
                '  pip install "agent-eval-studio[browser] @ git+https://github.com/hatadong84-design/agent-eval-studio.git@v0.8.1"\n'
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
                page = context.new_page()
                adapter.login(page, adapter.config)
                setup_fn = getattr(adapter, "run_setup_steps", None)
                if callable(setup_fn):
                    setup_fn(page, model=model)
                attach_fn = getattr(adapter, "attach_response_listener", None)
                if callable(attach_fn):
                    attach_fn(page)

                for idx, case in enumerate(cases, start=1):
                    seq = int(case.get("seq") or idx)
                    question = str(case.get("content") or case.get("question") or case.get("prompt") or "")
                    fact_spec = case.get("factSpec") if isinstance(case.get("factSpec"), dict) else {}
                    assertions = case.get("assertions")
                    if not isinstance(assertions, list):
                        assertions = fact_spec.get("assertions") if isinstance(fact_spec.get("assertions"), list) else None

                    error_msg = ""
                    run_status = "completed"
                    answer = ""
                    trace: dict[str, Any] = {}
                    t0 = time.perf_counter()
                    try:
                        adapter.send_prompt(page, question)
                        adapter.wait_for_response(page, timeout_ms)
                        answer = adapter.extract_answer(page)
                        trace = adapter.get_last_trace()
                    except TimeoutError as exc:
                        run_status = "failed"
                        error_msg = str(exc) or "timeout_waiting_for_stable_dom_answer"
                        trace = adapter.get_last_trace()
                    except Exception as exc:
                        run_status = "failed"
                        error_msg = f"{type(exc).__name__}: {exc}"
                        trace = adapter.get_last_trace()
                    elapsed_sec = round(time.perf_counter() - t0, 3)
                    _record_case(seq, question, answer, run_status, error_msg, trace, {}, assertions, elapsed_sec)
            finally:
                context.close()
                browser.close()
    else:
        for idx, case in enumerate(cases, start=1):
            seq = int(case.get("seq") or idx)
            question = str(case.get("content") or case.get("question") or case.get("prompt") or "")
            fact_spec = case.get("factSpec") if isinstance(case.get("factSpec"), dict) else {}
            assertions = case.get("assertions")
            if not isinstance(assertions, list):
                assertions = fact_spec.get("assertions") if isinstance(fact_spec.get("assertions"), list) else None

            error_msg = ""
            run_status = "completed"
            fact_check: dict[str, Any] = {}
            trace = {}
            answer = ""

            if adapter_key == "mock":
                answer, trace, fact_check, elapsed_sec = _mock_agent_response(case)
            else:
                assert adapter is not None
                t0 = time.perf_counter()
                try:
                    adapter.send_prompt(None, question)
                    adapter.wait_for_response(None, timeout_ms)
                    answer = adapter.extract_answer(None)
                    trace = adapter.get_last_trace()
                except Exception as exc:
                    run_status = "failed"
                    error_msg = f"{type(exc).__name__}: {exc}"
                elapsed_sec = round(time.perf_counter() - t0, 3)
            _record_case(seq, question, answer, run_status, error_msg, trace, fact_check, assertions, elapsed_sec)

    passed = sum(1 for r in results if r["verdict"] == "pass")
    failed = sum(1 for r in results if r["verdict"] in ("fail", "blocked_by_env"))
    unsupported = sum(1 for r in results if r["verdict"] == "unsupported")
    decided = passed + sum(1 for r in results if r["verdict"] == "fail")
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

    dataset_label = BUILTIN_DATASETS[ds_spec] if ds_spec in BUILTIN_DATASETS else Path(dataset_path).name
    summary: dict[str, Any] = {
        "title": title,
        "dataset": dataset_label,
        "adapter": adapter_key,
        "model": model or ("mock-demo-agent" if adapter_key == "mock" else ""),
        "demoSample": adapter_key == "mock",
        "generatedAt": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
        "total": len(results),
        "passed": passed,
        "failed": failed,
        "unsupported": unsupported,
        "wilson95": wilson_ci_95(passed, decided),
        "medianSec": round(statistics.median(latencies), 3) if latencies else 0.0,
        "p90Sec": _percentile(latencies, 90),
        "traceCount": trace_count,
        "results": results,
    }

    if out_json:
        json_path = Path(out_json)
        json_path.parent.mkdir(parents=True, exist_ok=True)
        json_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")

    if out_html:
        html_path = Path(out_html)
        html_path.parent.mkdir(parents=True, exist_ok=True)
        html_path.write_text(render_html_report(summary), encoding="utf-8")

    return summary
