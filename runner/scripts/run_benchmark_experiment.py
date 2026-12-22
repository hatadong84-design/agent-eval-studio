#!/usr/bin/env python3
"""Multi-model benchmark experiment runner producing JSON + zero-CDN HTML reports.

Usage:
  export LLM_API_KEY="your_api_key"
  export BASE_URL="https://api.deepseek.com/v1"
  export EVAL_MODELS="deepseek-chat,deepseek-reasoner"
  python runner/scripts/run_benchmark_experiment.py
"""

from __future__ import annotations

import html
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

RUNNER_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = RUNNER_DIR.parent
for candidate in (str(REPO_ROOT), str(RUNNER_DIR)):
    if candidate not in sys.path:
        sys.path.insert(0, candidate)

from core.quick_eval import run_quick_eval  # noqa: E402


def _render_benchmark_html(
    *,
    models_data: list[dict[str, Any]],
    dataset_name: str,
    generated_at: str,
    demo_sample: bool,
) -> str:
    esc = html.escape
    badge = "Demo Sample · mock mode" if demo_sample else "Live Model Benchmark"
    badge_bg = "#fef3c7" if demo_sample else "#dcfce7"
    badge_fg = "#92400e" if demo_sample else "#166534"

    cards_html = []
    for m in models_data:
        w = m.get("wilson95") or {}
        rate = round(float(w.get("rate") or 0.0) * 100, 1)
        low = round(float(w.get("low") or 0.0) * 100, 1)
        high = round(float(w.get("high") or 0.0) * 100, 1)
        cards_html.append(
            f"""
            <div class="card">
              <h3>{esc(str(m['model']))}</h3>
              <div class="effort">通过 {m['passed']} / 失败 {m['failed']} / 不支持 {m.get('unsupported', 0)} · 共 {m['total']} 题</div>
              <div class="big">{rate}%</div>
              <div class="meta">Wilson 95% CI: [{low}%, {high}%] · 中位 {m['medianSec']}s / P90 {m['p90Sec']}s</div>
            </div>
            """
        )

    # Collect ordered seq list
    all_seqs: list[tuple[int, str]] = []
    seen: set[int] = set()
    for m in models_data:
        for r in m.get("results") or []:
            seq = int(r["seq"])
            if seq not in seen:
                seen.add(seq)
                all_seqs.append((seq, str(r.get("question") or "")))
    all_seqs.sort(key=lambda x: x[0])

    header_cols = "".join(f"<th>{esc(str(m['model']))}</th>" for m in models_data)
    body_rows = []
    for seq, q in all_seqs:
        cells = []
        for m in models_data:
            match = next((r for r in (m.get("results") or []) if int(r["seq"]) == seq), None)
            if not match:
                cells.append("<td>-</td>")
                continue
            verdict = str(match.get("verdict") or "review")
            cls = verdict if verdict in ("pass", "fail", "unsupported") else "review"
            cells.append(
                f'<td><span class="badge {cls}">{esc(verdict)}</span> {float(match.get("latencySec") or 0):.2f}s</td>'
            )
        body_rows.append(
            f"<tr><td><b>Q{seq}</b></td><td>{esc(q[:48])}{'…' if len(q) > 48 else ''}</td>{''.join(cells)}</tr>"
        )

    return f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Agent Eval Studio · Multi-Model Benchmark Report</title>
<style>
  :root {{ --bg:#f6f7f9; --card:#fff; --text:#111827; --muted:#6b7280; --border:#e5e7eb; }}
  * {{ box-sizing: border-box; }}
  body {{ margin:0; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif; background:var(--bg); color:var(--text); line-height:1.5; }}
  .wrap {{ max-width:1120px; margin:0 auto; padding:28px 20px 56px; }}
  header {{ display:flex; flex-wrap:wrap; justify-content:space-between; align-items:flex-start; gap:12px; margin-bottom:18px; }}
  h1 {{ margin:0; font-size:22px; }}
  .sub {{ margin:4px 0 0; font-size:13px; color:var(--muted); }}
  .tag {{ padding:4px 10px; border-radius:999px; font-size:12px; font-weight:600; background:{badge_bg}; color:{badge_fg}; }}
  .cards {{ display:grid; grid-template-columns:repeat(auto-fit, minmax(260px, 1fr)); gap:12px; margin-bottom:18px; }}
  .card {{ background:var(--card); border:1px solid var(--border); border-radius:10px; padding:16px; }}
  .card h3 {{ margin:0; font-size:15px; }}
  .effort {{ font-size:12px; color:var(--muted); margin-top:4px; }}
  .big {{ font-size:28px; font-weight:700; margin:8px 0 4px; font-variant-numeric:tabular-nums; }}
  .meta {{ font-size:12px; color:var(--muted); }}
  .table-card {{ background:var(--card); border:1px solid var(--border); border-radius:10px; overflow-x:auto; }}
  table {{ width:100%; border-collapse:collapse; font-size:13px; }}
  th, td {{ padding:11px 14px; border-bottom:1px solid var(--border); text-align:left; }}
  th {{ font-size:11px; text-transform:uppercase; color:var(--muted); background:#f9fafb; }}
  tr:last-child td {{ border-bottom:none; }}
  .badge {{ display:inline-block; padding:2px 8px; border-radius:999px; font-size:11px; font-weight:600; }}
  .pass {{ background:#dcfce7; color:#15803d; }}
  .fail {{ background:#fee2e2; color:#b91c1c; }}
  .unsupported {{ background:#fef9c3; color:#a16207; }}
  .review {{ background:#e0e7ff; color:#4338ca; }}
  footer {{ margin-top:20px; font-size:12px; color:var(--muted); text-align:center; }}
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1>Agent Eval Studio · 多模型横评报告</h1>
      <p class="sub">Dataset: {esc(dataset_name)} · Generated: {esc(generated_at)} · Zero-CDN single-file report</p>
    </div>
    <span class="tag">{esc(badge)}</span>
  </header>
  <section class="cards">{''.join(cards_html)}</section>
  <div class="table-card">
    <table>
      <thead><tr><th style="width:68px">题号</th><th>测试场景</th>{header_cols}</tr></thead>
      <tbody>{''.join(body_rows)}</tbody>
    </table>
  </div>
  <footer>Agent Eval Studio · Real Multi-Model Benchmark Runner</footer>
</div>
</body>
</html>
"""


def main() -> int:
    dataset = os.environ.get("EVAL_DATASET", str(REPO_ROOT / "datasets" / "demo-agent.jsonl"))
    base_url = os.environ.get("BASE_URL", "https://api.openai.com/v1").strip()
    api_key = os.environ.get("LLM_API_KEY", "").strip()
    models = [m.strip() for m in os.environ.get("EVAL_MODELS", "gpt-4o-mini").split(",") if m.strip()]
    out_dir = Path(os.environ.get("EVAL_OUT_DIR", str(REPO_ROOT / "reports" / "benchmark")))
    out_dir.mkdir(parents=True, exist_ok=True)
    generated_at = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")

    if not api_key:
        print(
            "INFO: LLM_API_KEY is not set. Running in zero-key mock mode to verify the benchmark pipeline.",
            file=sys.stderr,
        )
        summary = run_quick_eval(
            dataset_path=dataset,
            adapter_key="mock",
            out_html=out_dir / "mock-eval.html",
            out_json=out_dir / "mock-eval.json",
            title="Agent Eval Studio · Mock Pipeline Check",
        )
        models_data = [summary]
        demo_sample = True
    else:
        models_data = []
        demo_sample = False
        for model in models:
            print(f"Running benchmark for model: {model} (endpoint: {base_url}) ...", file=sys.stderr)
            slug = model.replace("/", "_").replace(":", "_")
            summary = run_quick_eval(
                dataset_path=dataset,
                adapter_key="openai_api",
                base_url=base_url,
                model=model,
                out_html=out_dir / f"{slug}.html",
                out_json=out_dir / f"{slug}.json",
                title=f"Agent Eval Studio · {model}",
            )
            models_data.append(summary)

    compact = [
        {
            "model": m.get("model"),
            "total": m["total"],
            "passed": m["passed"],
            "failed": m["failed"],
            "unsupported": m.get("unsupported", 0),
            "wilson95": m["wilson95"],
            "medianSec": m["medianSec"],
            "p90Sec": m["p90Sec"],
        }
        for m in models_data
    ]

    agg_path = out_dir / "benchmark-summary.json"
    agg_path.write_text(json.dumps(compact, ensure_ascii=False, indent=2), encoding="utf-8")

    html_path = out_dir / "benchmark-report.html"
    html_path.write_text(
        _render_benchmark_html(
            models_data=models_data,
            dataset_name=Path(dataset).name,
            generated_at=generated_at,
            demo_sample=demo_sample,
        ),
        encoding="utf-8",
    )

    print(
        json.dumps(
            {
                "mode": "mock" if demo_sample else "live",
                "summaryJson": str(agg_path),
                "reportHtml": str(html_path),
                "models": compact,
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
