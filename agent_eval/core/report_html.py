"""Zero-CDN single-file offline HTML acceptance report renderer (v1.1)."""

from __future__ import annotations

import html
import json
from typing import Any

from agent_eval.core.messages import (
    RULE_CODE_DESCRIPTIONS,
    RULE_ONLY_WARNING_BANNER,
    UNVERIFIED_REASON_LABELS,
)


def build_runnable_case_spec(row: dict[str, Any]) -> dict[str, Any]:
    """Return a runnable case dict suitable for `agent-eval eval --dataset <exported.jsonl>`."""
    spec = row.get("caseSpec")
    if isinstance(spec, dict) and spec:
        out = dict(spec)
        out.setdefault("seq", row.get("seq", 1))
        return out
    return {
        "seq": row.get("seq", 1),
        "content": str(row.get("question") or ""),
    }


def render_html_report(summary: dict[str, Any]) -> str:
    """Render a zero-CDN, self-contained interactive HTML acceptance report.

    Features (all client-side, zero external dependencies):
    - Structured State Diff table (Field | Before | After | Expected | Restored)
    - Multi-turn chat bubble view with per-turn verdict badges
    - Structured tool call timeline (raw JSON tucked in `<details>`)
    - Keyboard navigation (`Esc` close, `ArrowLeft` / `ArrowRight` prev/next case)
    - Bilingual UI toggle (`EN / 中文`)
    - Export currently filtered cases as `.jsonl` (Blob download)
    """
    esc = html.escape
    is_demo = bool(summary.get("demoSample"))
    title = esc(str(summary.get("title") or "Agent Eval Studio · Acceptance Report"))
    badge_text = (
        "Demo Sample · mock mode"
        if is_demo
        else f"{esc(str(summary.get('adapter')))} · {esc(str(summary.get('judgeMode') or 'rule'))}"
    )
    wilson = summary.get("wilson95") or {}
    pass_rate_pct = round(
        float(
            summary.get("passRateDecided")
            if summary.get("passRateDecided") is not None
            else (wilson.get("rate") or 0.0)
        )
        * 100,
        1,
    )
    ci_low = round(float(wilson.get("low") or 0.0) * 100, 1)
    ci_high = round(float(wilson.get("high") or 0.0) * 100, 1)
    generated_at = esc(str(summary.get("generatedAt") or ""))
    unverified_cnt = int(summary.get("unverified") or 0)
    unverified_breakdown = summary.get("unverifiedBreakdown") or {}
    tool_call_cases = int(
        summary.get("toolCallCaseCount")
        if summary.get("toolCallCaseCount") is not None
        else sum(
            1
            for r in (summary.get("results") or [])
            if isinstance(r, dict) and isinstance(r.get("trace"), dict) and bool(r["trace"].get("toolCalls"))
        )
    )

    banners_html = ""
    rerun_info = summary.get("rerunInfo") if isinstance(summary.get("rerunInfo"), dict) else None
    if rerun_info:
        if rerun_info.get("rerunSubset"):
            orig_total = int(rerun_info.get("originalTotal") or 0)
            r_seqs = ", ".join(f"Q{s}" for s in (rerun_info.get("rerunSeqs") or []))
            banners_html += (
                '<div class="banner banner-fail" id="bannerRerunSubset">'
                f'<strong data-i18n="rerunSubsetTitle">RERUN SUBSET ONLY — Not a Full Suite Result</strong> '
                f'<span data-i18n="rerunSubsetDesc">Showing only rerun case(s) ({esc(r_seqs)}) out of {orig_total} original case(s). Remove --no-merge-rerun to produce a merged full report.</span>'
                "</div>"
            )
        elif rerun_info.get("merged"):
            r_seqs = ", ".join(f"Q{s}" for s in (rerun_info.get("rerunSeqs") or []))
            rec_seqs = ", ".join(f"Q{s}" for s in (rerun_info.get("recoveredSeqs") or [])) or "none"
            banners_html += (
                '<div class="banner banner-info" id="bannerRerunMerged">'
                f'<strong data-i18n="rerunMergedTitle">Rerun Merged Report</strong> '
                f'<span data-i18n="rerunMergedDesc">Replaced {esc(r_seqs)} from previous summary ({esc(str(rerun_info.get("rerunFrom") or ""))}); recovered: {esc(rec_seqs)}.</span>'
                "</div>"
            )
    if summary.get("interrupted"):
        banners_html += (
            '<div class="banner banner-warn" id="bannerInterrupted">'
            '<strong data-i18n="interruptedTitle">INTERRUPTED — Partial Report Saved Safely</strong> '
            '<span data-i18n="interruptedDesc">Remaining cases were skipped after Ctrl+C; active WriteGuard restores were executed before saving.</span>'
            "</div>"
        )
    if unverified_cnt > 0:
        items = "".join(
            f'<li><code>{esc(str(k))}</code>: <b>{int(v)}</b> — <span class="unver-label" data-unver-key="{esc(str(k))}">{esc(UNVERIFIED_REASON_LABELS.get(str(k), str(k)))}</span></li>'
            for k, v in sorted(unverified_breakdown.items())
        )
        banners_html += (
            f'<div class="banner banner-unverified" id="bannerUnverified">'
            f'<strong data-i18n="unverifiedTitle">UNVERIFIED ({unverified_cnt} case(s)) — Acceptance Not Verified</strong>'
            f"<ul>{items}</ul></div>"
        )
    is_rule_only = summary.get("judgeMode") == "rule"
    rule_only_en_json = json.dumps(RULE_ONLY_WARNING_BANNER if is_rule_only else "", ensure_ascii=False)
    rule_only_zh_json = json.dumps(
        "当前为纯规则模式（未配置大模型裁判）：在 36 题盲评校准集中纯规则 fail 类假通过率为 3/12（25.0%）。建议配置 JUDGE_API_KEY + JUDGE_MODEL（或 LLM_API_KEY）启用混合复核。"
        if is_rule_only
        else "",
        ensure_ascii=False,
    )
    if is_rule_only:
        banners_html += (
            '<div class="banner banner-warn" id="bannerRuleOnly">'
            f'<strong data-i18n="warningLabel">Warning:</strong> '
            f'<span data-i18n="ruleOnlyWarn">{esc(RULE_ONLY_WARNING_BANNER)}</span>'
            "</div>"
        )
    if summary.get("lowSampleWarning"):
        banners_html += (
            '<div class="banner banner-info" id="bannerLowSample">'
            f'<strong data-i18n="noteLabel">Note:</strong> '
            f'<span data-i18n="lowSampleWarn">{esc(str(summary["lowSampleWarning"]))}</span>'
            "</div>"
        )

    repeat_k = int(summary.get("repeatK") or 1)
    repeat_kpi_html = ""
    if repeat_k > 1:
        p_all = round(float(summary.get("passAllKRate") or 0.0) * 100, 1)
        p_at = round(float(summary.get("passAtKRate") or 0.0) * 100, 1)
        repeat_kpi_html = (
            f'<div class="banner banner-info" id="bannerRepeat">'
            f'<strong data-i18n="repeatLabel">Repeat Reliability (k={repeat_k}):</strong> '
            f"pass^{repeat_k} = <b>{p_all}%</b> · pass@{repeat_k} = <b>{p_at}%</b>"
            f"</div>"
        )
    rows_json = json.dumps(summary.get("results") or [], ensure_ascii=False).replace("</", "<\\/")
    rule_descs_json = json.dumps(RULE_CODE_DESCRIPTIONS, ensure_ascii=False).replace("</", "<\\/")
    unver_en_json = json.dumps(UNVERIFIED_REASON_LABELS, ensure_ascii=False).replace("</", "<\\/")
    meta_json = json.dumps(
        {
            "unverifiedCnt": unverified_cnt,
            "decidedN": int(wilson.get("N") or 0),
            "ciLow": ci_low,
            "ciHigh": ci_high,
            "repeatK": repeat_k,
            "rerunSeqs": (rerun_info.get("rerunSeqs") if rerun_info else []) or [],
            "recoveredSeqs": (rerun_info.get("recoveredSeqs") if rerun_info else []) or [],
            "originalTotal": int(rerun_info.get("originalTotal") or 0) if rerun_info else 0,
            "rerunFrom": str(rerun_info.get("rerunFrom") or "") if rerun_info else "",
            "toolCallCases": tool_call_cases,
        },
        ensure_ascii=False,
    ).replace("</", "<\\/")

    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>{title}</title>
<style>
  :root {{
    --bg: #f6f7f9; --card: #ffffff; --surface: #f9fafb; --text: #111827; --muted: #555e6d;
    --border: #e5e7eb; --border-strong: #d1d5db; --accent: #1d4ed8;
    --pass: #166534; --pass-bg: #dcfce7; --pass-bd: #86efac;
    --fail: #991b1b; --fail-bg: #fee2e2; --fail-bd: #fca5a5;
    --unsup: #854d0e; --unsup-bg: #fef9c3; --unsup-bd: #fde047;
    --unver: #5b21b6; --unver-bg: #ede9fe; --unver-bd: #c4b5fd;
    --ease-out: cubic-bezier(0.23, 1, 0.32, 1);
  }}
  * {{ box-sizing: border-box; }}
  ::selection {{ background: #dbeafe; color: #1e3a8a; }}
  body {{
    margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    background: var(--bg); color: var(--text); line-height: 1.5; font-size: 14px;
    -webkit-font-smoothing: antialiased;
  }}
  .wrap {{ max-width: 1180px; margin: 0 auto; padding: 28px 20px 56px; }}
  header {{ display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-start; gap: 12px; margin-bottom: 18px; }}
  h1 {{ margin: 0; font-size: 22px; letter-spacing: -0.025em; line-height: 1.25; }}
  .sub {{ margin: 5px 0 0; font-size: 13px; color: var(--muted); }}
  .head-right {{ display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }}
  .tag {{ display: inline-flex; align-items: center; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; background: #eff6ff; color: var(--accent); border: 1px solid #bfdbfe; }}
  .banner {{ border-radius: 10px; padding: 12px 14px; font-size: 13px; margin-bottom: 12px; border: 1px solid; }}
  .banner ul {{ margin: 6px 0 0; padding-left: 18px; }}
  .banner-unverified {{ background: #f5f3ff; border-color: var(--unver-bd); color: #4c1d95; }}
  .banner-fail {{ background: var(--fail-bg); border-color: var(--fail-bd); color: var(--fail); }}
  .banner-warn {{ background: #fffbeb; border-color: #fcd34d; color: #78350f; }}
  .banner-info {{ background: #eff6ff; border-color: #bfdbfe; color: #1e3a8a; }}
  .legend {{ margin-top: 16px; background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 10px 14px; font-size: 12px; color: var(--muted); }}
  .legend > summary {{ cursor: pointer; font-weight: 600; color: var(--text); }}
  .legend-grid {{ display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 8px 16px; margin-top: 10px; }}
  .legend-item {{ display: flex; gap: 8px; align-items: baseline; line-height: 1.45; }}
  .rule-chip {{ font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; font-weight: 700; color: var(--text); background: var(--surface); border: 1px solid var(--border-strong); border-radius: 4px; padding: 0 5px; white-space: nowrap; }}
  .kpis {{ display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin-bottom: 20px; }}
  .kpi {{ background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 14px 16px; }}
  .kpi-label {{ font-size: 12px; color: var(--muted); font-weight: 500; }}
  .kpi-val {{ font-size: 24px; font-weight: 700; margin-top: 4px; font-variant-numeric: tabular-nums; letter-spacing: -0.02em; }}
  .kpi-note {{ font-size: 12px; color: var(--muted); margin-top: 2px; font-variant-numeric: tabular-nums; }}
  .toolbar {{ display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: space-between; margin-bottom: 12px; }}
  .toolbar-actions {{ display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }}
  .pills {{ display: flex; flex-wrap: wrap; gap: 6px; }}
  .pill, .btn {{
    border: 1px solid var(--border-strong); background: var(--card); color: var(--text);
    border-radius: 8px; padding: 5px 11px; font-size: 12px; cursor: pointer; font-weight: 500;
    transition: background-color 150ms ease, border-color 150ms ease, transform 140ms var(--ease-out);
  }}
  .pill {{ border-radius: 999px; padding: 5px 12px; }}
  .pill:active, .btn:active {{ transform: scale(0.97); }}
  .pill.active {{ background: var(--text); color: #fff; border-color: var(--text); }}
  .pill:focus-visible, .btn:focus-visible, input[type="search"]:focus-visible {{ outline: 2px solid var(--accent); outline-offset: 2px; }}
  @media (hover: hover) and (pointer: fine) {{
    .pill:not(.active):hover, .btn:hover {{ background: var(--surface); border-color: #9ca3af; }}
    tr.row:hover {{ background: var(--surface); }}
  }}
  input[type="search"] {{
    border: 1px solid var(--border-strong); background: var(--card); color: var(--text);
    border-radius: 8px; padding: 6px 12px; font-size: 12px; width: 250px;
  }}
  .table-card {{ background: var(--card); border: 1px solid var(--border); border-radius: 10px; overflow: hidden; }}
  table {{ width: 100%; border-collapse: collapse; font-size: 13px; }}
  th, td {{ text-align: left; padding: 11px 14px; border-bottom: 1px solid var(--border); vertical-align: top; }}
  th {{ font-size: 11px; text-transform: uppercase; color: var(--muted); background: var(--surface); letter-spacing: 0.04em; font-weight: 600; }}
  tr:last-child td {{ border-bottom: none; }}
  tr.row {{ cursor: pointer; }}
  .badge {{ display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; border: 1px solid transparent; }}
  .v-pass {{ background: var(--pass-bg); color: var(--pass); border-color: var(--pass-bd); }}
  .v-fail {{ background: var(--fail-bg); color: var(--fail); border-color: var(--fail-bd); }}
  .v-unsupported {{ background: var(--unsup-bg); color: var(--unsup); border-color: var(--unsup-bd); }}
  .v-unverified {{ background: var(--unver-bg); color: var(--unver); border-color: var(--unver-bd); }}
  .mono {{ font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; font-variant-numeric: tabular-nums; }}
  .modal-bg {{
    position: fixed; inset: 0; background: rgba(17,24,39,0.48); display: none;
    align-items: center; justify-content: center; padding: 16px; z-index: 50;
  }}
  .modal-bg.open {{ display: flex; }}
  .modal {{
    background: var(--card); border-radius: 12px; width: 100%; max-width: 880px; max-height: 88vh;
    overflow: auto; padding: 22px 24px; box-shadow: 0 24px 56px rgba(17,24,39,0.24);
    border: 1px solid var(--border);
  }}
  .modal-head {{ display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 12px; }}
  .modal-head h2 {{ margin: 0; font-size: 17px; display: flex; align-items: center; gap: 8px; }}
  .modal-nav {{ display: flex; align-items: center; gap: 6px; }}
  .kbd {{ font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: var(--muted); background: var(--surface); border: 1px solid var(--border-strong); border-radius: 4px; padding: 1px 5px; }}
  .sec {{ margin-top: 14px; padding: 12px 14px; border-radius: 8px; background: var(--surface); border: 1px solid var(--border); font-size: 13px; word-break: break-word; }}
  .sec-pre {{ white-space: pre-wrap; }}
  .sec-title {{ font-size: 11px; font-weight: 700; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; margin-bottom: 8px; }}
  details.sec > summary {{ list-style: none; cursor: pointer; display: flex; align-items: center; justify-content: space-between; margin-bottom: 0; }}
  details.sec[open] > summary {{ margin-bottom: 8px; }}
  details.sec pre {{ margin: 0; font-size: 12px; white-space: pre-wrap; overflow-x: auto; }}
  .inline-code {{ font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; background: var(--card); border: 1px solid var(--border-strong); border-radius: 4px; padding: 0 4px; }}
  /* State Diff Table */
  .diff-table {{ width: 100%; border-collapse: collapse; background: var(--card); border: 1px solid var(--border); border-radius: 6px; overflow: hidden; font-size: 12px; }}
  .diff-table th, .diff-table td {{ padding: 7px 10px; border-bottom: 1px solid var(--border); text-align: left; font-variant-numeric: tabular-nums; }}
  .diff-table th {{ background: #f3f4f6; font-size: 11px; color: var(--muted); }}
  .diff-table tr.row-mismatch {{ background: #fef2f2; color: var(--fail); }}
  .diff-table tr.row-changed {{ background: #f0fdf4; color: var(--pass); }}
  .diff-table tr:last-child td {{ border-bottom: none; }}
  .sentinel-alert {{ margin-top: 10px; padding: 10px 12px; border-radius: 8px; background: var(--fail-bg); border: 1px solid var(--fail-bd); color: var(--fail); }}
  .sentinel-head {{ font-size: 12px; font-weight: 700; margin-bottom: 8px; display: flex; align-items: center; gap: 6px; }}
  .sentinel-alert .diff-table {{ border-color: var(--fail-bd); }}
  .sentinel-alert .diff-table th {{ background: #fef2f2; color: var(--fail); border-bottom-color: var(--fail-bd); }}
  .sentinel-alert .diff-table td {{ color: var(--fail); border-bottom-color: #fecaca; }}
  /* Multi-turn Chat Bubbles */
  .turns-list {{ display: flex; flex-direction: column; gap: 10px; }}
  .turn-block {{ display: flex; flex-direction: column; border: 1px solid var(--border); background: var(--card); border-radius: 8px; padding: 10px 12px; }}
  .turn-meta {{ display: flex; justify-content: space-between; align-items: center; font-size: 11px; color: var(--muted); margin-bottom: 6px; font-weight: 600; }}
  .bubble {{ padding: 7px 10px; border-radius: 8px; font-size: 13px; white-space: pre-wrap; margin-top: 5px; max-width: 88%; }}
  .bubble-user {{ background: #eff6ff; color: #1e3a8a; border: 1px solid #bfdbfe; align-self: flex-end; }}
  .bubble-asst {{ background: var(--surface); color: var(--text); border: 1px solid var(--border); align-self: flex-start; }}
  /* Tool Call Timeline */
  .tc-list {{ list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }}
  .tc-item {{ display: grid; grid-template-columns: 32px 1fr auto; gap: 10px; align-items: start; background: var(--card); border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px; }}
  .tc-idx {{ font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; font-weight: 700; color: var(--muted); background: var(--surface); border: 1px solid var(--border); border-radius: 6px; text-align: center; padding: 2px 0; }}
  .tc-name {{ font-weight: 600; font-size: 12px; }}
  .tc-args {{ font-size: 11px; color: var(--muted); margin-top: 2px; word-break: break-all; }}
  .shot {{ max-width: 100%; border-radius: 8px; border: 1px solid var(--border); margin-top: 4px; }}
  footer {{ margin-top: 22px; font-size: 12px; color: var(--muted); text-align: center; }}
  @media (prefers-reduced-motion: reduce) {{
    .pill, .btn {{ transition: none; }}
  }}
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
      <p class="sub"><span data-i18n="subtitle">Zero-CDN Offline Acceptance Report</span> · {generated_at} · <span data-i18n="dataset">Dataset</span>: <span class="mono">{esc(str(summary.get('dataset') or ''))}</span></p>
    </div>
    <div class="head-right">
      <button class="btn" id="langBtn" type="button" title="Toggle English / Chinese">中文</button>
      <span class="tag">{badge_text}</span>
    </div>
  </header>

  {banners_html}
  {repeat_kpi_html}

  <section class="kpis">
    <div class="kpi">
      <div class="kpi-label" data-i18n="kpiPass">passRateDecided (pass / decided)</div>
      <div class="kpi-val">{pass_rate_pct}%</div>
      <div class="kpi-note">Wilson 95% CI: [{ci_low}%, {ci_high}%] · N={int(wilson.get('N') or 0)}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label" data-i18n="kpiTotal">Total Cases</div>
      <div class="kpi-val">{int(summary.get('total') or 0)}</div>
      <div class="kpi-note">pass {int(summary.get('passed') or 0)} · fail {int(summary.get('failed') or 0)} · unsupported {int(summary.get('unsupported') or 0)} · unverified {unverified_cnt}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label" data-i18n="kpiLatency">Latency (Median / P90)</div>
      <div class="kpi-val">{summary.get('medianSec', 0)}s / {summary.get('p90Sec', 0)}s</div>
      <div class="kpi-note">adapter: {esc(str(summary.get('adapter') or 'mock'))}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label" data-i18n="kpiEvidence">Trace Captured</div>
      <div class="kpi-val">{int(summary.get('traceCount') or 0)} / {int(summary.get('total') or 0)}</div>
      <div class="kpi-note"><span data-i18n="toolCallsIn">tool calls in</span> {tool_call_cases} · <span data-i18n="restoresConfirmed">restores confirmed</span>: {int(summary.get('restoreConfirmedCount') or 0)}</div>
    </div>
  </section>

  <div class="toolbar">
    <div class="pills" id="pills"></div>
    <div class="toolbar-actions">
      <input type="search" id="search" placeholder="Search case ID, prompt, or reason..." />
      <button class="btn" id="exportBtn" type="button" data-i18n="exportJsonl">Export filtered (.jsonl)</button>
    </div>
  </div>

  <div class="table-card">
    <table>
      <thead>
        <tr>
          <th style="width:68px" data-i18n="colCase">Case</th>
          <th data-i18n="colPrompt">Prompt</th>
          <th style="width:126px" data-i18n="colVerdict">Verdict</th>
          <th style="width:136px" data-i18n="colRule">Rule / Layer</th>
          <th style="width:82px" data-i18n="colLatency">Latency</th>
          <th data-i18n="colDetails">Details</th>
        </tr>
      </thead>
      <tbody id="tbody"></tbody>
    </table>
  </div>

  <details class="legend" id="ruleLegend">
    <summary data-i18n="ruleLegendTitle">Rule Code Reference</summary>
    <div class="legend-grid" id="ruleLegendGrid"></div>
  </details>

  <footer data-i18n="footer">Agent Eval Studio · Single-file Offline Acceptance Report · Zero external CDN dependencies</footer>
</div>

<div class="modal-bg" id="modalBg" role="dialog" aria-modal="true">
  <div class="modal" id="modalBody"></div>
</div>

<script>
const DATA = {rows_json};
const RULE_DESCS = {rule_descs_json};
const META = {meta_json};
const UNVER_EN = {unver_en_json};
const UNVER_ZH = {{
  write_baseline_unavailable: '写前基线快照不可用（安全拦停，未发指令）',
  readback_unavailable: '写后独立回读超时或失败',
  write_restore_unconfirmed: '检测到数据变更但自动回滚未能二次确认',
  write_no_state_change: '写前状态已等于预期且未观测到新变更',
  trace_parse_error: '非空回复但未解析出任何结构化事件',
  capture_unsupported: '目标通道不支持抓包（如 WebSocket 或未映射工具载荷）',
  judge_parse_error: '大模型裁判输出解析失败（安全拦停）',
  llm_judge_required: '包含 llm_rubric 断言但当前为纯规则模式',
  runtime_error: '执行或浏览器运行时错误',
  needs_human_review: '边界用例待人工复核',
  auth_session_expired: '登录态已过期或被重定向至登录墙',
  target_lock_timeout: '获取目标级并发互斥锁超时（安全拦停，未发指令）',
}};
let activeFilter = 'all';
let currentLang = 'en';
let currentFilteredSeqs = [];
let openSeq = null;

const I18N = {{
  en: {{
    toggleBtn: '中文',
    subtitle: 'Zero-CDN Offline Acceptance Report',
    dataset: 'Dataset',
    kpiPass: 'passRateDecided (pass / decided)',
    kpiTotal: 'Total Cases',
    kpiLatency: 'Latency (Median / P90)',
    kpiEvidence: 'Trace Captured',
    toolCallsIn: 'tool calls in',
    restoresConfirmed: 'restores confirmed',
    warningLabel: 'Warning:',
    noteLabel: 'Note:',
    ruleOnlyWarn: {rule_only_en_json},
    lowSampleWarn: `LOW_SAMPLE_CONFIDENCE (decided N=${{META.decidedN}} < 20): interpret Wilson 95% CI [${{META.ciLow.toFixed(1)}}%, ${{META.ciHigh.toFixed(1)}}%] cautiously. Use --min-pass-lower-bound to gate.`,
    unverifiedTitle: `UNVERIFIED (${{META.unverifiedCnt}} case(s)) — Acceptance Not Verified`,
    interruptedTitle: 'INTERRUPTED — Partial Report Saved Safely',
    interruptedDesc: 'Remaining cases were skipped after Ctrl+C; active WriteGuard restores were executed before saving.',
    repeatLabel: `Repeat Reliability (k=${{META.repeatK}}):`,
    rerunSubsetTitle: 'RERUN SUBSET ONLY — Not a Full Suite Result',
    rerunSubsetDesc: `Showing only rerun case(s) (${{META.rerunSeqs.map(s => 'Q'+s).join(', ')}}) out of ${{META.originalTotal}} original case(s). Remove --no-merge-rerun to produce a merged full report.`,
    rerunMergedTitle: 'Rerun Merged Report',
    rerunMergedDesc: `Replaced ${{META.rerunSeqs.map(s => 'Q'+s).join(', ')}} from previous summary (${{META.rerunFrom}}); recovered: ${{META.recoveredSeqs.length ? META.recoveredSeqs.map(s => 'Q'+s).join(', ') : 'none'}}.`,
    ruleLegendTitle: 'Rule Code Reference',
    searchPh: 'Search case ID, prompt, or reason...',
    exportJsonl: 'Export runnable cases (.jsonl)',
    colCase: 'Case',
    colPrompt: 'Prompt',
    colVerdict: 'Verdict',
    colRule: 'Rule / Layer',
    colLatency: 'Latency',
    colDetails: 'Details',
    noMatch: 'No matching cases',
    footer: 'Agent Eval Studio · Single-file Offline Acceptance Report · Zero external CDN dependencies',
    labels: {{ all: 'All', unverified: 'Unverified', fail: 'Fail', unsupported: 'Unsupported', pass: 'Pass' }},
    prev: '← Prev',
    next: 'Next →',
    close: 'Close',
    prompt: 'Prompt',
    answer: 'Agent Answer',
    reason: 'Verdict Reason',
    stateDiff: 'State Diff (Before / After / Expected / Restored)',
    field: 'Field',
    before: 'Before',
    after: 'After',
    expected: 'Expected',
    restored: 'Restored',
    sentinelAlert: 'Collateral Mutation Detected (Sentinel Targets)',
    sentinelTarget: 'Sentinel Target',
    sentinelRestore: 'Restore Status',
    restoreStatus: {{ confirmed: 'confirmed', skipped: 'skipped', failed: 'failed', unknown: 'unknown' }},
    turns: 'Multi-Turn Conversation',
    toolTimeline: 'Tool Call Timeline',
    repeatRuns: 'Repeat Runs',
    rawJson: 'Raw JSON Evidence',
    screenshot: 'Page Screenshot',
    userRole: 'User',
    asstRole: 'Assistant',
  }},
  zh: {{
    toggleBtn: 'EN',
    subtitle: '零外链单文件离线验收报告',
    dataset: '数据集',
    kpiPass: '决定性通过率（pass / decided）',
    kpiTotal: '用例总数',
    kpiLatency: '耗时（中位数 / P90）',
    kpiEvidence: '已采集轨迹',
    toolCallsIn: '含工具调用',
    restoresConfirmed: '回滚已二次确认',
    warningLabel: '提示：',
    noteLabel: '说明：',
    ruleOnlyWarn: {rule_only_zh_json},
    lowSampleWarn: `样本量偏低（已判定 N=${{META.decidedN}} < 20）：请谨慎解读 Wilson 95% 置信区间 [${{META.ciLow.toFixed(1)}}%, ${{META.ciHigh.toFixed(1)}}%]，可使用 --min-pass-lower-bound 设门禁下限。`,
    unverifiedTitle: `未验证（${{META.unverifiedCnt}} 条用例）— 验收尚未核验完成`,
    interruptedTitle: '已中断 — 部分结果已安全保存',
    interruptedDesc: '收到 Ctrl+C 后已跳过剩余用例，并在落盘前完成已触发的 WriteGuard 回滚保护。',
    repeatLabel: `重复稳定性（k=${{META.repeatK}}）：`,
    rerunSubsetTitle: '仅重跑子集报告 — 非全量验收结果',
    rerunSubsetDesc: `当前仅展示从原 ${{META.originalTotal}} 题中重跑的 ${{META.rerunSeqs.map(s => 'Q'+s).join(', ')}}。去掉 --no-merge-rerun 可生成完整合并报告。`,
    rerunMergedTitle: '已合并重跑报告',
    rerunMergedDesc: `已用本次结果替换原报告（${{META.rerunFrom}}）中的 ${{META.rerunSeqs.map(s => 'Q'+s).join(', ')}}；转绿恢复：${{META.recoveredSeqs.length ? META.recoveredSeqs.map(s => 'Q'+s).join(', ') : '无'}}。`,
    ruleLegendTitle: '规则编号速查',
    searchPh: '搜索用例编号、提示词或原因...',
    exportJsonl: '导出可复测用例 (.jsonl)',
    colCase: '用例',
    colPrompt: '测试提示词',
    colVerdict: '裁决',
    colRule: '规则 / 层级',
    colLatency: '耗时',
    colDetails: '判定依据',
    noMatch: '无匹配用例',
    footer: 'Agent Eval Studio · 零外链单文件离线验收报告',
    labels: {{ all: '全部', unverified: '未验证', fail: '失败', unsupported: '超出边界', pass: '通过' }},
    prev: '← 上一题',
    next: '下一题 →',
    close: '关闭',
    prompt: '测试提示词',
    answer: '智能体回答',
    reason: '裁决理由',
    stateDiff: '后台状态对比表（写前 / 写后 / 预期 / 回滚）',
    field: '字段',
    before: '写前',
    after: '写后',
    expected: '预期',
    restored: '回滚后',
    sentinelAlert: '检测到哨兵目标被意外修改（防误伤告警）',
    sentinelTarget: '哨兵目标',
    sentinelRestore: '自动还原状态',
    restoreStatus: {{ confirmed: '已确认', skipped: '已跳过', failed: '失败', unknown: '未知' }},
    turns: '多轮对话记录',
    toolTimeline: '工具调用时间轴',
    repeatRuns: '重复运行明细',
    rawJson: '原始 JSON 证据',
    screenshot: '页面截图',
    userRole: '用户',
    asstRole: '智能体',
  }}
}};

function t(key) {{
  return (I18N[currentLang] && I18N[currentLang][key]) || I18N.en[key] || key;
}}
function labelOf(v) {{
  return (I18N[currentLang].labels && I18N[currentLang].labels[v]) || v;
}}
function esc(s) {{
  return String(s ?? '').replace(/[&<>"']/g, c => ({{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}}[c]));
}}
function renderInlineMd(s) {{
  let out = esc(s);
  out = out.replace(/\\*\\*([^*\\n]+)\\*\\*/g, '<strong>$1</strong>');
  out = out.replace(/`([^`\\n]+)`/g, '<code class="inline-code">$1</code>');
  return out;
}}
function fmtVal(v) {{
  if (v === undefined) return '—';
  if (v === null) return 'null';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}}
function ruleTitle(code) {{
  const entry = RULE_DESCS[String(code || '')];
  return entry ? (entry[currentLang] || entry.en || '') : '';
}}
function renderRuleLegend() {{
  const grid = document.getElementById('ruleLegendGrid');
  if (!grid) return;
  grid.innerHTML = Object.keys(RULE_DESCS).map(code =>
    `<div class="legend-item"><span class="rule-chip">${{esc(code)}}</span><span>${{esc(ruleTitle(code))}}</span></div>`
  ).join('');
}}
function applyLang() {{
  document.documentElement.lang = currentLang === 'zh' ? 'zh-CN' : 'en';
  document.getElementById('langBtn').textContent = t('toggleBtn');
  document.getElementById('search').placeholder = t('searchPh');
  document.querySelectorAll('[data-i18n]').forEach(el => {{
    const k = el.getAttribute('data-i18n');
    el.textContent = t(k);
  }});
  const unvMap = currentLang === 'zh' ? UNVER_ZH : UNVER_EN;
  document.querySelectorAll('[data-unver-key]').forEach(el => {{
    const k = el.getAttribute('data-unver-key');
    el.textContent = unvMap[k] || UNVER_EN[k] || k;
  }});
  renderRuleLegend();
  renderPills();
  renderRows();
  if (openSeq !== null) openModal(openSeq);
}}
function getFilteredRows() {{
  const q = (document.getElementById('search').value || '').trim().toLowerCase();
  return DATA.filter(r => {{
    if (activeFilter !== 'all' && r.verdict !== activeFilter) return false;
    if (!q) return true;
    return (`Q${{r.seq}} ${{r.question}} ${{r.reason}} ${{r.answer}} ${{r.rule}} ${{r.unverifiedReason||''}}`).toLowerCase().includes(q);
  }});
}}
function renderPills() {{
  const counts = {{ all: DATA.length }};
  for (const r of DATA) counts[r.verdict] = (counts[r.verdict] || 0) + 1;
  const order = ['all', 'unverified', 'fail', 'unsupported', 'pass'];
  const el = document.getElementById('pills');
  el.innerHTML = order.filter(k => k === 'all' || counts[k]).map(k =>
    `<button class="pill ${{activeFilter===k?'active':''}}" data-f="${{k}}" type="button">${{esc(labelOf(k))}} (${{counts[k]||0}})</button>`
  ).join('');
  el.querySelectorAll('button').forEach(btn => btn.onclick = () => {{
    activeFilter = btn.dataset.f;
    renderPills();
    renderRows();
  }});
}}
function renderRows() {{
  const filtered = getFilteredRows();
  currentFilteredSeqs = filtered.map(r => Number(r.seq));
  const tbody = document.getElementById('tbody');
  if (!filtered.length) {{
    tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;color:#555e6d;padding:24px;">${{esc(t('noMatch'))}}</td></tr>`;
    return;
  }}
  tbody.innerHTML = filtered.map(r => `
    <tr class="row" data-seq="${{r.seq}}">
      <td class="mono"><b>Q${{r.seq}}</b></td>
      <td>${{esc(r.question)}}</td>
      <td><span class="badge v-${{esc(r.verdict)}}">${{esc(labelOf(r.verdict))}}</span>${{r.unverifiedReason ? `<div class="mono" style="font-size:10px;color:#5b21b6;margin-top:3px">${{esc(r.unverifiedReason)}}</div>` : ''}}</td>
      <td class="mono" title="${{esc(ruleTitle(r.rule))}}">${{esc(r.rule)}} / ${{esc(r.layer)}}</td>
      <td class="mono">${{Number(r.latencySec||0).toFixed(2)}}s</td>
      <td style="font-size:12px;color:#374151">${{esc(r.reason)}}</td>
    </tr>
  `).join('');
  tbody.querySelectorAll('tr.row').forEach(tr => tr.onclick = () => openModal(Number(tr.dataset.seq)));
}}
function renderStateDiffTable(fc, rs) {{
  const sentViols = (fc && fc.sentinelViolations && typeof fc.sentinelViolations === 'object') ? fc.sentinelViolations : null;
  const sentIds = sentViols ? Object.keys(sentViols).sort() : [];
  if ((!fc || !Object.keys(fc).length) && (!rs || !Object.keys(rs).length) && !sentIds.length) return '';
  const before = (fc && fc.before) || (rs && rs.before) || {{}};
  const after = (fc && fc.after) || (rs && rs.after) || (fc && fc.actual) || {{}};
  const expected = (fc && fc.expected) || {{}};
  const restored = (rs && rs.restored) || {{}};
  const mismatches = (fc && fc.mismatches) || {{}};
  const keys = Array.from(new Set([
    ...Object.keys(before),
    ...Object.keys(after),
    ...Object.keys(expected),
    ...Object.keys(restored),
  ])).sort();
  if (!keys.length && !sentIds.length) return '';
  let mainTableHtml = '';
  if (keys.length) {{
    const rows = keys.map(k => {{
      const isMm = Object.prototype.hasOwnProperty.call(mismatches, k) || (
        Object.prototype.hasOwnProperty.call(expected, k) && JSON.stringify(expected[k]) !== JSON.stringify(after[k])
      );
      const isChg = !isMm && JSON.stringify(before[k]) !== JSON.stringify(after[k]);
      const cls = isMm ? 'row-mismatch' : (isChg ? 'row-changed' : '');
      return `<tr class="${{cls}}"><td class="mono"><b>${{esc(k)}}</b></td><td class="mono">${{esc(fmtVal(before[k]))}}</td><td class="mono">${{esc(fmtVal(after[k]))}}</td><td class="mono">${{esc(fmtVal(expected[k]))}}</td><td class="mono">${{esc(fmtVal(restored[k]))}}</td></tr>`;
    }}).join('');
    mainTableHtml = `<table class="diff-table"><thead><tr><th>${{esc(t('field'))}}</th><th>${{esc(t('before'))}}</th><th>${{esc(t('after'))}}</th><th>${{esc(t('expected'))}}</th><th>${{esc(t('restored'))}}</th></tr></thead><tbody>${{rows}}</tbody></table>`;
  }}
  let sentinelHtml = '';
  if (sentIds.length) {{
    const sentRestores = (rs && rs.sentinelRestores && typeof rs.sentinelRestores === 'object') ? rs.sentinelRestores : {{}};
    const sRows = [];
    for (const sid of sentIds) {{
      const diffObj = (sentViols[sid] && typeof sentViols[sid] === 'object') ? sentViols[sid] : {{}};
      const fKeys = Object.keys(diffObj).sort();
      const sRes = sentRestores[sid] || {{}};
      const sStatus = String(sRes.restoreStatus || 'unknown');
      const sStatusMap = (I18N[currentLang] && I18N[currentLang].restoreStatus) || {{}};
      const sStatusLabel = sStatusMap[sStatus] || sStatus;
      const sCls = sStatus === 'confirmed' ? 'v-pass' : (sStatus === 'failed' ? 'v-fail' : 'v-unverified');
      const badge = `<span class="badge ${{sCls}}">${{esc(sStatusLabel)}}</span>`;
      if (!fKeys.length) {{
        sRows.push(`<tr><td class="mono"><b>${{esc(sid)}}</b></td><td class="mono">—</td><td class="mono">—</td><td class="mono">—</td><td>${{badge}}</td></tr>`);
      }} else {{
        for (const fk of fKeys) {{
          const change = diffObj[fk] || {{}};
          sRows.push(`<tr><td class="mono"><b>${{esc(sid)}}</b></td><td class="mono">${{esc(fk)}}</td><td class="mono">${{esc(fmtVal(change.before))}}</td><td class="mono">${{esc(fmtVal(change.after))}}</td><td>${{badge}}</td></tr>`);
        }}
      }}
    }}
    sentinelHtml = `<div class="sentinel-alert"><div class="sentinel-head">${{esc(t('sentinelAlert'))}} (${{sentIds.length}})</div><table class="diff-table"><thead><tr><th>${{esc(t('sentinelTarget'))}}</th><th>${{esc(t('field'))}}</th><th>${{esc(t('before'))}}</th><th>${{esc(t('after'))}}</th><th>${{esc(t('sentinelRestore'))}}</th></tr></thead><tbody>${{sRows.join('')}}</tbody></table></div>`;
  }}
  const fcStatus = fc && fc.status ? `<span class="badge ${{fc.status==='match'?'v-pass':(fc.status==='unavailable'?'v-unverified':'v-fail')}}">${{esc(fc.status)}}</span>` : '';
  const rsMap = (I18N[currentLang] && I18N[currentLang].restoreStatus) || {{}};
  const rsRaw = rs && rs.restoreStatus ? String(rs.restoreStatus) : '';
  const rsLabel = rsRaw ? (rsMap[rsRaw] || rsRaw) : '';
  const rsPrefix = currentLang === 'zh' ? '还原' : 'restore';
  const rsStatus = rsRaw ? `<span class="badge ${{rsRaw==='confirmed'?'v-pass':(rsRaw==='skipped'?'v-unsupported':'v-unverified')}}">${{rsPrefix}}: ${{esc(rsLabel)}}</span>` : '';
  return `<div class="sec"><div class="sec-title">${{esc(t('stateDiff'))}} &nbsp; ${{fcStatus}} ${{rsStatus}}</div>${{mainTableHtml}}${{sentinelHtml}}</div>`;
}}
function renderTurnsBubbles(turns) {{
  if (!Array.isArray(turns) || !turns.length) return '';
  const items = turns.map((turn, i) => {{
    const num = turn.turn || (i + 1);
    const vb = turn.verdict ? `<span class="badge v-${{esc(turn.verdict)}}">${{esc(labelOf(turn.verdict))}}</span>` : '';
    const tcCnt = Array.isArray(turn.toolCalls) && turn.toolCalls.length ? ` · tools: ${{turn.toolCalls.map(c => esc(c.name)).join(', ')}}` : '';
    return `<div class="turn-block"><div class="turn-meta"><span>Turn ${{num}}${{tcCnt}}</span>${{vb}}</div><div class="bubble bubble-user"><b>${{esc(t('userRole'))}}:</b> ${{esc(turn.user || '')}}</div><div class="bubble bubble-asst"><b>${{esc(t('asstRole'))}}:</b> ${{renderInlineMd(turn.assistant || '(empty)')}}</div></div>`;
  }}).join('');
  return `<div class="sec"><div class="sec-title">${{esc(t('turns'))}} (${{turns.length}})</div><div class="turns-list">${{items}}</div></div>`;
}}
function renderToolTimeline(trace) {{
  const tcs = trace && Array.isArray(trace.toolCalls) ? trace.toolCalls : [];
  if (!tcs.length) return '';
  const items = tcs.map((tc, i) => {{
    const st = String(tc.status || 'ok');
    const bCls = st === 'ok' ? 'v-pass' : (st === 'blocked' ? 'v-unsupported' : 'v-fail');
    const turnTag = tc.turn ? `T${{tc.turn}} · ` : '';
    const argsTxt = tc.arguments !== undefined ? fmtVal(tc.arguments) : '';
    return `<li class="tc-item"><div class="tc-idx">#${{i+1}}</div><div><div class="tc-name mono">${{esc(turnTag)}}${{esc(tc.name || 'tool')}}</div>${{argsTxt ? `<div class="tc-args mono">${{esc(argsTxt)}}</div>` : ''}}</div><span class="badge ${{bCls}}">${{esc(st)}}</span></li>`;
  }}).join('');
  return `<div class="sec"><div class="sec-title">${{esc(t('toolTimeline'))}} (${{tcs.length}})</div><ul class="tc-list">${{items}}</ul></div>`;
}}
function closeModal() {{
  openSeq = null;
  document.getElementById('modalBg').classList.remove('open');
}}
function stepModal(delta) {{
  if (openSeq === null || !currentFilteredSeqs.length) return;
  const idx = currentFilteredSeqs.indexOf(Number(openSeq));
  if (idx < 0) return;
  const nextIdx = (idx + delta + currentFilteredSeqs.length) % currentFilteredSeqs.length;
  openModal(currentFilteredSeqs[nextIdx]);
}}
function openModal(seq) {{
  const r = DATA.find(x => Number(x.seq) === Number(seq));
  if (!r) return;
  openSeq = Number(r.seq);
  const diffHtml = renderStateDiffTable(r.factCheck, r.restore);
  const turnsHtml = renderTurnsBubbles(r.turns);
  const toolsHtml = renderToolTimeline(r.trace);
  const runsHtml = r.runs && r.runs.length
    ? `<details class="sec"><summary class="sec-title">${{esc(t('repeatRuns'))}} (${{r.runs.length}} · pass^k=${{r.passAllK}} · pass@k=${{r.passAtK}})</summary><pre>${{esc(JSON.stringify(r.runs.map(x => ({{run:x.seq, verdict:x.verdict, reason:x.reason, latencySec:x.latencySec, restore:x.restore?.restoreStatus}})), null, 2))}}</pre></details>`
    : '';
  const rawPayload = {{ factCheck: r.factCheck || null, restore: r.restore || null, trace: r.trace || null }};
  const rawHtml = `<details class="sec"><summary class="sec-title">${{esc(t('rawJson'))}}</summary><pre>${{esc(JSON.stringify(rawPayload, null, 2))}}</pre></details>`;
  const shotHtml = r.screenshotBase64 ? `<div class="sec"><div class="sec-title">${{esc(t('screenshot'))}}</div><img class="shot" alt="Q${{r.seq}} screenshot" src="data:image/png;base64,${{r.screenshotBase64}}" /></div>` : '';
  document.getElementById('modalBody').innerHTML = `
    <div class="modal-head">
      <h2>Q${{r.seq}} <span class="badge v-${{esc(r.verdict)}}">${{esc(labelOf(r.verdict))}}</span></h2>
      <div class="modal-nav">
        <button class="btn" id="prevBtn" type="button">${{esc(t('prev'))}}</button>
        <button class="btn" id="nextBtn" type="button">${{esc(t('next'))}}</button>
        <span class="kbd">Esc</span>
        <button class="btn" id="closeBtn" type="button">${{esc(t('close'))}}</button>
      </div>
    </div>
    <div class="sec sec-pre"><div class="sec-title">${{esc(t('prompt'))}}</div>${{esc(r.question)}}</div>
    <div class="sec sec-pre"><div class="sec-title">${{esc(t('answer'))}}</div>${{renderInlineMd(r.answer || '(empty)')}}</div>
    <div class="sec sec-pre"><div class="sec-title" title="${{esc(ruleTitle(r.rule))}}">${{esc(t('reason'))}} (${{esc(r.rule)}} / ${{esc(r.layer)}})</div>${{esc(r.reason)}}</div>
    ${{diffHtml}}${{turnsHtml}}${{toolsHtml}}${{runsHtml}}${{shotHtml}}${{rawHtml}}
  `;
  document.getElementById('modalBg').classList.add('open');
  document.getElementById('closeBtn').onclick = closeModal;
  document.getElementById('prevBtn').onclick = () => stepModal(-1);
  document.getElementById('nextBtn').onclick = () => stepModal(1);
}}
function exportFilteredJsonl() {{
  const rows = getFilteredRows().map(r => {{
    if (r.caseSpec && typeof r.caseSpec === 'object') return r.caseSpec;
    return {{ seq: r.seq, content: r.question || '' }};
  }});
  const text = rows.map(r => JSON.stringify(r)).join('\\n') + (rows.length ? '\\n' : '');
  const blob = new Blob([text], {{ type: 'application/x-ndjson;charset=utf-8' }});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `agent-eval-${{activeFilter}}.jsonl`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}}
document.getElementById('modalBg').onclick = e => {{
  if (e.target.id === 'modalBg') closeModal();
}};
document.addEventListener('keydown', e => {{
  if (openSeq === null) return;
  if (e.key === 'Escape') closeModal();
  else if (e.key === 'ArrowLeft') stepModal(-1);
  else if (e.key === 'ArrowRight') stepModal(1);
}});
document.getElementById('search').oninput = renderRows;
document.getElementById('langBtn').onclick = () => {{
  currentLang = currentLang === 'en' ? 'zh' : 'en';
  applyLang();
}};
document.getElementById('exportBtn').onclick = exportFilteredJsonl;
applyLang();
</script>
</body>
</html>
"""
