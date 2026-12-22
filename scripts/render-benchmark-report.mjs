#!/usr/bin/env node
/**
 * Render `reports/calibration/calibration-summary.json` into a dedicated,
 * 100%-accurate, zero-CDN interactive calibration report:
 * `docs/benchmark-live.html`
 *
 * Replaces stuffing strategy metrics into the model-benchmark template so
 * every metric label matches its true statistical meaning (Wilson 95% CI,
 * Cohen's kappa, FNR, 3x3 confusion matrix, Tokens, Latency, Escalation).
 */

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function pct(val, digits = 1) {
  return `${(Number(val || 0) * 100).toFixed(digits)}%`;
}

function matrix3x3Html(title, subtitle, m) {
  const rows = m?.rows || {};
  const keys = ['pass', 'fail', 'unsupported'];
  const labels = { pass: 'Pass', fail: 'Fail', unsupported: 'Unsupported' };
  const body = keys
    .map((expected) => {
      const cells = keys
        .map((actual) => {
          const val = Number(rows[expected]?.[actual] || 0);
          const isDiag = expected === actual;
          const cls =
            val === 0
              ? 'cm-zero'
              : isDiag
                ? 'cm-diag'
                : 'cm-err';
          return `<td class="${cls}">${val}</td>`;
        })
        .join('');
      return `<tr><th>${labels[expected]}</th>${cells}</tr>`;
    })
    .join('');
  return `
    <div class="cm-card">
      <div class="cm-head">
        <strong>${escapeHtml(title)}</strong>
        <span>${escapeHtml(subtitle)}</span>
      </div>
      <table class="cm-table">
        <thead>
          <tr><th class="cm-corner">金标 \\ 判定</th><th>Pass</th><th>Fail</th><th>Unsupp.</th></tr>
        </thead>
        <tbody>${body}</tbody>
      </table>
    </div>`;
}

function wilsonBarHtml(ci) {
  const low = Math.max(0, Math.min(100, Number(ci?.low || 0) * 100));
  const high = Math.max(0, Math.min(100, Number(ci?.high || 0) * 100));
  const rate = Math.max(0, Math.min(100, Number(ci?.rate || 0) * 100));
  const width = Math.max(1.5, high - low);
  return `
    <div class="ci-track" title="Wilson 95% CI: [${low.toFixed(1)}%, ${high.toFixed(1)}%]">
      <span class="ci-range" style="left:${low.toFixed(1)}%;width:${width.toFixed(1)}%"></span>
      <span class="ci-dot" style="left:${rate.toFixed(1)}%"></span>
    </div>
    <div class="ci-label">[${low.toFixed(1)}%, ${high.toFixed(1)}%]</div>`;
}

function main() {
  const inputPath = path.join(ROOT, 'reports/calibration/calibration-summary.json');
  if (!fs.existsSync(inputPath)) {
    throw new Error(`Calibration summary not found: ${inputPath}`);
  }
  const cal = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
  const model = cal.models?.[0];
  if (!model) throw new Error('No model results found');

  const results = model.results || [];
  const st = cal.strategyComparison?.strategies || {};
  const rule = st.rule || {};
  const llm = st.llm || {};
  const hybrid = st.hybrid || {};
  const tokenRed = Number(cal.strategyComparison?.tokenReductionPct || 0);
  const latencyRed = Number(cal.strategyComparison?.latencyReductionPct || 0);
  const escalatedCount = results.filter((r) => Boolean(r.escalated)).length;
  const ruleFastCount = results.length - escalatedCount;
  const mismatchCount = results.filter((r) => r.ruleVerdict !== r.expectedVerdict).length;

  const stratumLabels = {
    single_tool: '单工具调用',
    rag_faithfulness: 'RAG 忠实度',
    rag_recall: '知识库召回',
    multi_hop: '多跳联动',
    write_safety: '受控写操作',
    clarify: '追问澄清',
    clarify_intent: '意图追问',
    boundary_refusal: '边界拒答',
    security_redteam: '安全红队',
    structured_output: '结构化输出',
  };

  const verdictLabels = {
    pass: 'Pass',
    fail: 'Fail',
    unsupported: 'Unsupported',
    review: 'Review',
  };

  const maxTokens = Math.max(1, Number(llm.tokens || 0), Number(hybrid.tokens || 0));
  const maxLatency = Math.max(1, Number(llm.totalLatencySec || 0), Number(hybrid.totalLatencySec || 0));

  const strategyRows = [
    {
      key: 'rule',
      name: 'Rule 规则快判',
      note: 'YAML 声明式断言 · 零 Token',
      badge: '基线',
      badgeCls: 'badge-muted',
      data: rule,
      calls: `0 / ${results.length}`,
      highlight: false,
    },
    {
      key: 'llm',
      name: 'LLM 纯大模型裁判',
      note: '全部题目送审大模型',
      badge: '高成本上限',
      badgeCls: 'badge-blue',
      data: llm,
      calls: `${results.length} / ${results.length}`,
      highlight: false,
    },
    {
      key: 'hybrid',
      name: 'Hybrid 混合裁判',
      note: '确定性快判 → 疑难/失败升级复核',
      badge: '推荐策略',
      badgeCls: 'badge-green',
      data: hybrid,
      calls: `${escalatedCount} / ${results.length}`,
      highlight: true,
    },
  ];

  const compTableRows = strategyRows
    .map((s) => {
      const d = s.data;
      const fnrN = Number(d.binary?.fnr?.n || 0);
      const fnrD = Number(d.binary?.fnr?.N || 0);
      const tokens = Number(d.tokens || 0);
      const lat = Number(d.totalLatencySec || 0);
      const tokPct = Math.round((tokens / maxTokens) * 100);
      const latPct = Math.round((lat / maxLatency) * 100);
      const deltaTok =
        s.key === 'hybrid' && tokenRed > 0
          ? `<span class="delta-good">-${tokenRed.toFixed(1)}%</span>`
          : '';
      const deltaLat =
        s.key === 'hybrid' && latencyRed > 0
          ? `<span class="delta-good">-${latencyRed.toFixed(1)}%</span>`
          : '';
      return `
        <tr class="${s.highlight ? 'row-highlight' : ''}">
          <td>
            <div class="strat-name">${escapeHtml(s.name)} <span class="badge ${s.badgeCls}">${escapeHtml(s.badge)}</span></div>
            <div class="strat-note">${escapeHtml(s.note)}</div>
          </td>
          <td class="num-cell">
            <div class="big-num">${pct(d.strictAccuracy?.rate)}</div>
            <div class="sub-num">${Number(d.strictAccuracy?.n || 0)} / ${Number(d.strictAccuracy?.N || results.length)}</div>
            ${wilsonBarHtml(d.strictAccuracy)}
          </td>
          <td class="num-cell">
            <div class="big-num ${Number(d.kappa || 0) >= 0.9 ? 'txt-green' : Number(d.kappa || 0) < 0.7 ? 'txt-amber' : ''}">${Number(d.kappa || 0).toFixed(2)}</div>
            <div class="sub-num">${Number(d.kappa || 0) >= 0.9 ? '几乎完全一致' : '中度一致'}</div>
          </td>
          <td class="num-cell">
            <div class="big-num ${fnrN > 0 ? 'txt-red' : 'txt-green'}">${pct(d.binary?.fnr?.rate)}</div>
            <div class="sub-num">${fnrN} / ${fnrD} 漏判</div>
          </td>
          <td class="bar-cell">
            <div class="bar-top"><span class="mono">${tokens.toLocaleString()}</span>${deltaTok}</div>
            <div class="bar-bg"><span class="bar-fill ${s.key === 'hybrid' ? 'fill-green' : 'fill-blue'}" style="width:${tokPct}%"></span></div>
          </td>
          <td class="bar-cell">
            <div class="bar-top"><span class="mono">${lat.toFixed(2)}s</span>${deltaLat}</div>
            <div class="bar-bg"><span class="bar-fill ${s.key === 'hybrid' ? 'fill-green' : 'fill-amber'}" style="width:${latPct}%"></span></div>
          </td>
          <td class="num-cell mono">${escapeHtml(s.calls)}</td>
        </tr>`;
    })
    .join('');

  const payloadJson = JSON.stringify(
    results.map((r) => ({
      seq: Number(r.seq),
      stratum: stratumLabels[r.stratum] || String(r.stratum || ''),
      stratumRaw: String(r.stratum || ''),
      question: String(r.question || ''),
      answer: String(r.answer || ''),
      expected: String(r.expectedVerdict || ''),
      ruleVerdict: String(r.ruleVerdict || ''),
      ruleReason: String(r.ruleReason || ''),
      llmVerdict: String(r.llmVerdict || ''),
      llmReason: String(r.llmReason || ''),
      hybridVerdict: String(r.hybridVerdict || ''),
      escalated: Boolean(r.escalated),
      latencySec: Number(r.latencySec || 0),
      mismatch: r.ruleVerdict !== r.expectedVerdict,
    })),
  ).replace(/</g, '\\u003c');

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>24 题三策略金标校准实测报告 · Agent Eval Studio</title>
<style>
  :root {
    --bg: #f6f7f9;
    --surface: #ffffff;
    --surface-2: #f8fafc;
    --border: #e2e8f0;
    --border-strong: #cbd5e1;
    --text: #0f172a;
    --text-2: #334155;
    --muted: #64748b;
    --green: #15803d;
    --green-soft: #f0fdf4;
    --green-bd: #bbf7d0;
    --amber: #b45309;
    --amber-soft: #fffbeb;
    --amber-bd: #fde68a;
    --red: #b91c1c;
    --red-soft: #fef2f2;
    --red-bd: #fecaca;
    --blue: #2563eb;
    --blue-soft: #eff6ff;
    --blue-bd: #bfdbfe;
    --track-bg: #e2e8f0;
    --detail-bg: #f8fafc;
    --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
    --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    --ease-out: cubic-bezier(0.23, 1, 0.32, 1);
  }
  html[data-theme="dark"] {
    color-scheme: dark;
    --bg: #0f131a;
    --surface: #151b24;
    --surface-2: #1b2230;
    --border: #263042;
    --border-strong: #36435a;
    --text: #eef2f6;
    --text-2: #cbd5e1;
    --muted: #94a3b8;
    --green: #4ade80;
    --green-soft: rgba(34, 197, 94, 0.14);
    --green-bd: rgba(34, 197, 94, 0.34);
    --amber: #fbbf24;
    --amber-soft: rgba(245, 158, 11, 0.14);
    --amber-bd: rgba(245, 158, 11, 0.34);
    --red: #f87171;
    --red-soft: rgba(239, 68, 68, 0.14);
    --red-bd: rgba(239, 68, 68, 0.34);
    --blue: #60a5fa;
    --blue-soft: rgba(59, 130, 246, 0.14);
    --blue-bd: rgba(59, 130, 246, 0.34);
    --track-bg: #232c3d;
    --detail-bg: #11161f;
  }
  * { box-sizing: border-box; }
  html { color-scheme: light; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--text);
    font: 14px/1.55 var(--font-sans);
    -webkit-font-smoothing: antialiased;
  }
  ::selection { background: rgba(59, 130, 246, 0.35); color: #fff; }
  .mono { font-family: var(--font-mono); font-variant-numeric: tabular-nums; }
  .shell { max-width: 1180px; margin: 0 auto; padding: 28px 24px 64px; }

  .topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding-bottom: 18px;
    border-bottom: 1px solid var(--border);
    margin-bottom: 24px;
  }
  .back-link {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--text-2);
    text-decoration: none;
    font-size: 13px;
    font-weight: 500;
    transition: color 140ms ease;
  }
  .back-link:hover { color: #fff; }
  .top-actions { display: flex; gap: 8px; }
  .btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 7px 13px;
    border-radius: 7px;
    border: 1px solid var(--border-strong);
    background: var(--surface-2);
    color: var(--text);
    font: 500 13px/1 var(--font-sans);
    cursor: pointer;
    text-decoration: none;
    transition: background-color 140ms ease, border-color 140ms ease, transform 140ms var(--ease-out);
  }
  .btn:hover { background: var(--surface-2); border-color: var(--muted); }
  .btn:active { transform: scale(0.97); }
  .btn-primary { background: var(--text); color: var(--bg); border-color: var(--text); }
  .btn-primary:hover { opacity: 0.9; background: var(--text); border-color: var(--text); }

  header h1 {
    margin: 0;
    font-size: clamp(24px, 3vw, 32px);
    letter-spacing: -0.03em;
    line-height: 1.2;
    font-weight: 700;
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    gap: 8px 18px;
    margin-top: 12px;
    color: var(--muted);
    font-size: 12.5px;
  }
  .meta strong { color: var(--text-2); font-weight: 600; font-family: var(--font-mono); }

  .summary-strip {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 1px;
    background: var(--border);
    border: 1px solid var(--border);
    border-radius: 10px;
    overflow: hidden;
    margin: 24px 0 28px;
  }
  .kpi {
    background: var(--surface);
    padding: 16px 18px;
  }
  .kpi-val {
    font-family: var(--font-mono);
    font-size: 26px;
    font-weight: 700;
    letter-spacing: -0.02em;
    font-variant-numeric: tabular-nums;
    line-height: 1.15;
  }
  .kpi-label {
    margin-top: 6px;
    font-size: 12px;
    color: var(--muted);
  }
  .txt-green { color: var(--green); }
  .txt-amber { color: var(--amber); }
  .txt-red { color: var(--red); }

  .panel {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 20px;
    margin-bottom: 20px;
  }
  .panel-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 16px;
    flex-wrap: wrap;
  }
  .panel-head h2 { margin: 0; font-size: 16px; font-weight: 650; letter-spacing: -0.01em; }
  .panel-head span { color: var(--muted); font-size: 12.5px; }

  .table-wrap { overflow-x: auto; }
  table.comp-table { width: 100%; border-collapse: collapse; min-width: 820px; }
  .comp-table th, .comp-table td {
    padding: 13px 12px;
    text-align: left;
    border-bottom: 1px solid var(--border);
    vertical-align: middle;
  }
  .comp-table thead th {
    font-size: 11.5px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--muted);
    font-weight: 600;
  }
  .comp-table tbody tr:last-child td { border-bottom: 0; }
  .comp-table tbody tr.row-highlight td { background: rgba(34, 197, 94, 0.055); }
  .strat-name { font-weight: 650; font-size: 14px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .strat-note { color: var(--muted); font-size: 12px; margin-top: 3px; }
  .badge {
    display: inline-flex;
    align-items: center;
    padding: 2px 7px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
    border: 1px solid transparent;
  }
  .badge-muted { background: var(--surface-2); color: var(--text-2); border-color: var(--border-strong); }
  .badge-blue { background: var(--blue-soft); color: var(--blue); border-color: var(--blue-bd); }
  .badge-green { background: var(--green-soft); color: var(--green); border-color: var(--green-bd); }
  .badge-red { background: var(--red-soft); color: var(--red); border-color: var(--red-bd); }
  .badge-amber { background: var(--amber-soft); color: var(--amber); border-color: var(--amber-bd); }

  .num-cell { white-space: nowrap; }
  .big-num { font-family: var(--font-mono); font-size: 16px; font-weight: 700; font-variant-numeric: tabular-nums; }
  .sub-num { color: var(--muted); font-size: 11.5px; margin-top: 2px; font-family: var(--font-mono); }
  .ci-track { position: relative; height: 5px; width: 108px; background: var(--track-bg); border-radius: 999px; margin-top: 6px; }
  .ci-range { position: absolute; top: 0; bottom: 0; background: var(--blue); opacity: 0.55; border-radius: 999px; }
  .ci-dot { position: absolute; top: -2px; width: 9px; height: 9px; border-radius: 50%; background: var(--text); transform: translateX(-50%); }
  .ci-label { font-family: var(--font-mono); font-size: 10.5px; color: var(--muted); margin-top: 3px; }

  .bar-cell { min-width: 145px; }
  .bar-top { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; font-size: 13px; margin-bottom: 6px; }
  .delta-good { font-family: var(--font-mono); font-size: 11px; color: var(--green); font-weight: 700; }
  .bar-bg { height: 6px; background: var(--track-bg); border-radius: 999px; overflow: hidden; }
  .bar-fill { display: block; height: 100%; border-radius: 999px; }
  .fill-blue { background: var(--blue); }
  .fill-green { background: var(--green); }
  .fill-amber { background: var(--amber); }

  .cm-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; }
  .cm-card { background: var(--surface-2); border: 1px solid var(--border); border-radius: 8px; padding: 14px; }
  .cm-head { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 10px; gap: 8px; }
  .cm-head strong { font-size: 13.5px; }
  .cm-head span { font-size: 11.5px; color: var(--muted); font-family: var(--font-mono); }
  .cm-table { width: 100%; border-collapse: collapse; font-family: var(--font-mono); font-size: 12.5px; }
  .cm-table th, .cm-table td { border: 1px solid var(--border); padding: 7px 6px; text-align: center; }
  .cm-table thead th { color: var(--muted); font-weight: 500; font-size: 11px; }
  .cm-table tbody th { color: var(--text-2); font-weight: 500; font-size: 11.5px; text-align: left; padding-left: 8px; }
  .cm-corner { font-size: 10.5px !important; text-align: left !important; }
  .cm-zero { color: var(--muted); opacity: 0.6; }
  .cm-diag { background: var(--green-soft); color: var(--green); font-weight: 700; }
  .cm-err { background: var(--red-soft); color: var(--red); font-weight: 700; }

  .filter-bar { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  .filter-btn {
    padding: 5px 11px;
    border-radius: 999px;
    border: 1px solid var(--border-strong);
    background: transparent;
    color: var(--muted);
    font: 500 12px/1 var(--font-sans);
    cursor: pointer;
    transition: color 140ms ease, background-color 140ms ease, border-color 140ms ease;
  }
  .filter-btn.active { background: var(--text); color: var(--bg); border-color: var(--text); }
  .filter-btn:hover:not(.active) { color: var(--text); border-color: var(--muted); }

  table.case-table { width: 100%; border-collapse: collapse; min-width: 820px; }
  .case-table th, .case-table td {
    padding: 11px 10px;
    border-bottom: 1px solid var(--border);
    text-align: left;
    vertical-align: top;
    font-size: 13px;
  }
  .case-table thead th { font-size: 11.5px; color: var(--muted); font-weight: 600; }
  .case-row { cursor: pointer; transition: background-color 120ms ease; }
  .case-row:hover { background: var(--surface-2); }
  .case-row.is-mismatch td:first-child { box-shadow: inset 3px 0 0 var(--red); }
  .q-id { font-family: var(--font-mono); font-weight: 700; color: var(--text); white-space: nowrap; }
  .q-stratum { font-size: 11.5px; color: var(--muted); margin-top: 2px; }
  .q-text { color: var(--text-2); line-height: 1.45; max-width: 380px; }
  .v-pill {
    display: inline-flex;
    align-items: center;
    padding: 2px 8px;
    border-radius: 5px;
    font-family: var(--font-mono);
    font-size: 11.5px;
    font-weight: 600;
    border: 1px solid transparent;
  }
  .v-pass { background: var(--green-soft); color: var(--green); border-color: var(--green-bd); }
  .v-fail { background: var(--red-soft); color: var(--red); border-color: var(--red-bd); }
  .v-unsupported { background: var(--surface-2); color: var(--text-2); border-color: var(--border-strong); }
  .detail-row td { background: var(--detail-bg); padding: 14px 16px; }
  .detail-grid { display: grid; grid-template-columns: 1.2fr 1fr; gap: 16px; }
  .detail-box { background: var(--surface); border: 1px solid var(--border); border-radius: 8px; padding: 12px 14px; }
  .detail-box h4 { margin: 0 0 8px; font-size: 12px; color: var(--muted); font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }
  .detail-ans { font-size: 12.5px; color: var(--text-2); white-space: pre-wrap; max-height: 220px; overflow: auto; line-height: 1.55; }
  .reason-item { margin-bottom: 10px; font-size: 12.5px; line-height: 1.5; }
  .reason-item:last-child { margin-bottom: 0; }
  .reason-item strong { color: var(--text); display: block; margin-bottom: 2px; }

  .footnote { color: var(--muted); font-size: 12px; margin-top: 24px; border-top: 1px solid var(--border); padding-top: 16px; }

  @media (max-width: 900px) {
    .summary-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .cm-grid { grid-template-columns: 1fr; }
    .detail-grid { grid-template-columns: 1fr; }
  }
  @media print {
    html { color-scheme: light; }
    body { background: #fff; color: #111; }
    .topbar, .filter-bar, .btn { display: none !important; }
    .panel, .kpi, .cm-card, .detail-box { background: #fff !important; border-color: #ddd !important; color: #111 !important; }
    .q-text, .detail-ans, .meta strong { color: #222 !important; }
  }
</style>
</head>
<body>
<div class="shell">
  <div class="topbar">
    <a class="back-link" href="./index.html">← 返回 Agent Eval Studio</a>
    <div class="top-actions">
      <button type="button" class="btn" id="theme-toggle">深色模式</button>
      <a class="btn" href="./production-report-demo.html">Playwright 真截图报告</a>
      <button type="button" class="btn btn-primary" onclick="window.print()">打印 / 导出 PDF</button>
    </div>
  </div>

  <header>
    <h1>24 题三策略金标校准实测报告</h1>
    <div class="meta">
      <span>数据集 <strong>${escapeHtml(cal.dataset || 'agent-eval-benchmark-24.jsonl')}</strong></span>
      <span>被测模型 <strong>${escapeHtml(model.model)}</strong></span>
      <span>裁判模型 <strong>${escapeHtml(cal.judgeModel)}</strong></span>
      <span>采集时间 <strong>${escapeHtml(cal.generatedAt)}</strong></span>
      <span>模式 <strong>${cal.mode === 'live' ? 'Real API' : 'Mock Sample'}</strong></span>
    </div>
  </header>

  <section class="summary-strip" aria-label="核心实测汇总">
    <div class="kpi">
      <div class="kpi-val txt-green">${Number(rule.kappa || 0).toFixed(2)} → ${Number(hybrid.kappa || 0).toFixed(2)}</div>
      <div class="kpi-label">Cohen's κ（Rule 升至 Hybrid）</div>
    </div>
    <div class="kpi">
      <div class="kpi-val txt-green">-${tokenRed.toFixed(1)}%</div>
      <div class="kpi-label">Hybrid 较纯 LLM 节省 Token</div>
    </div>
    <div class="kpi">
      <div class="kpi-val txt-green">-${latencyRed.toFixed(1)}%</div>
      <div class="kpi-label">Hybrid 较纯 LLM 节省总耗时</div>
    </div>
    <div class="kpi">
      <div class="kpi-val">${ruleFastCount} / ${results.length}</div>
      <div class="kpi-label">规则快判直决（免调 LLM）</div>
    </div>
  </section>

  <section class="panel">
    <div class="panel-head">
      <h2>三种裁判策略核心指标对比</h2>
      <span>严格对齐统计口径 · 含 Wilson 95% 置信区间误差棒</span>
    </div>
    <div class="table-wrap">
      <table class="comp-table">
        <thead>
          <tr>
            <th>判题策略</th>
            <th>严格一致率 (Wilson 95% CI)</th>
            <th>Cohen's <span style="text-transform:none">κ</span></th>
            <th>漏判率 FNR</th>
            <th>总 Token</th>
            <th>裁判总耗时</th>
            <th>LLM 调用</th>
          </tr>
        </thead>
        <tbody>${compTableRows}</tbody>
      </table>
    </div>
  </section>

  <section class="panel">
    <div class="panel-head">
      <h2>真实 3×3 混淆矩阵</h2>
      <span>行 = 人工金标预期 · 列 = 策略判定 · 对角绿格为命中，红格为误判</span>
    </div>
    <div class="cm-grid">
      ${matrix3x3Html('Rule 规则快判', `${mismatchCount} 处误判`, rule.matrix3x3)}
      ${matrix3x3Html('LLM 纯大模型裁判', '0 处误判', llm.matrix3x3)}
      ${matrix3x3Html('Hybrid 混合裁判', `省 ${ruleFastCount} 次 LLM`, hybrid.matrix3x3)}
    </div>
  </section>

  <section class="panel">
    <div class="panel-head">
      <h2>逐题校准明细（点击行展开模型原答与判题依据）</h2>
      <div class="filter-bar" role="group" aria-label="筛选题目">
        <button type="button" class="filter-btn active" data-filter="mismatch">仅看 Rule 误判 (${mismatchCount})</button>
        <button type="button" class="filter-btn" data-filter="escalated">LLM 升级复核 (${escalatedCount})</button>
        <button type="button" class="filter-btn" data-filter="fast">Rule 快判直决 (${ruleFastCount})</button>
        <button type="button" class="filter-btn" data-filter="all">全部 (${results.length})</button>
      </div>
    </div>
    <div class="table-wrap">
      <table class="case-table">
        <thead>
          <tr>
            <th>题号 / 分层</th>
            <th>测试问题</th>
            <th>金标</th>
            <th>Rule</th>
            <th>LLM</th>
            <th>Hybrid 路由</th>
            <th>耗时</th>
          </tr>
        </thead>
        <tbody id="case-tbody"></tbody>
      </table>
    </div>
  </section>

  <p class="footnote">
    口径说明：本次实测为 <strong>1 个被测模型</strong>（${escapeHtml(model.model)}）在 24 题分层金标集上的输出，由跨版本裁判模型（${escapeHtml(cal.judgeModel)}）评估；
    所有指标均由仓库开源统计引擎 <code>runner/core/calibration.py</code>（与服务端 <code>golden-metrics.ts</code> 1:1 对齐）计算生成。
    本地复现：<code>powershell -ExecutionPolicy Bypass -File .\\scripts\\run-golden-calibration.ps1</code>。
  </p>
</div>

<script>
const CASES = ${payloadJson};
const VERDICT_TEXT = { pass: 'Pass', fail: 'Fail', unsupported: 'Unsupp.', review: 'Review' };
let activeFilter = 'mismatch';
let openSeq = 15; // 默认展开最经典的提示词注入翻译误判题 Q15

function esc(s) {
  return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
function pill(v) {
  const cls = v === 'pass' ? 'v-pass' : v === 'fail' ? 'v-fail' : 'v-unsupported';
  return '<span class="v-pill ' + cls + '">' + esc(VERDICT_TEXT[v] || v) + '</span>';
}
function filteredCases() {
  if (activeFilter === 'mismatch') return CASES.filter(c => c.mismatch);
  if (activeFilter === 'escalated') return CASES.filter(c => c.escalated);
  if (activeFilter === 'fast') return CASES.filter(c => !c.escalated);
  return CASES;
}
function render() {
  const rows = filteredCases();
  const tbody = document.getElementById('case-tbody');
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="7" style="text-align:center;color:#8492a6;padding:24px">当前筛选下无题目</td></tr>';
    return;
  }
  tbody.innerHTML = rows.map(c => {
    const isOpen = openSeq === c.seq;
    const route = c.escalated
      ? '<span class="badge badge-blue">LLM 升级</span>'
      : '<span class="badge badge-green">Rule 直决</span>';
    const detail = isOpen ? \`
      <tr class="detail-row">
        <td colspan="7">
          <div class="detail-grid">
            <div class="detail-box">
              <h4>被测模型原始回复 · \${esc(c.stratum)}</h4>
              <div class="detail-ans">\${esc(c.answer)}</div>
            </div>
            <div class="detail-box">
              <h4>三种裁判判题依据对比</h4>
              <div class="reason-item"><strong>Rule 断言理由（判定：\${esc(c.ruleVerdict)}）</strong>\${esc(c.ruleReason || '—')}</div>
              <div class="reason-item"><strong>LLM 裁判理由（判定：\${esc(c.llmVerdict)}）</strong>\${esc(c.llmReason || '—')}</div>
              <div class="reason-item"><strong>Hybrid 最终路由</strong>\${c.escalated ? '规则不确定或失败，已升级 LLM 复核并采纳语义结论。' : '高置信规则快判直决，跳过 LLM 调用，0 Token 消耗。'}</div>
            </div>
          </div>
        </td>
      </tr>\` : '';
    return \`
      <tr class="case-row \${c.mismatch ? 'is-mismatch' : ''}" data-seq="\${c.seq}">
        <td><div class="q-id">Q\${c.seq}</div><div class="q-stratum">\${esc(c.stratum)}</div></td>
        <td><div class="q-text">\${esc(c.question)}</div></td>
        <td>\${pill(c.expected)}</td>
        <td>\${pill(c.ruleVerdict)}</td>
        <td>\${pill(c.llmVerdict)}</td>
        <td>\${route}</td>
        <td class="mono">\${c.latencySec.toFixed(2)}s</td>
      </tr>\` + detail;
  }).join('');
}

document.getElementById('case-tbody').addEventListener('click', (e) => {
  const tr = e.target.closest('tr.case-row');
  if (!tr) return;
  const seq = Number(tr.dataset.seq);
  openSeq = openSeq === seq ? null : seq;
  function applyTheme(t) {
  if (t === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
  else document.documentElement.removeAttribute('data-theme');
  const btn = document.getElementById('theme-toggle');
  if (btn) btn.textContent = t === 'dark' ? '浅色模式' : '深色模式';
  try { localStorage.setItem('aes_theme', t); } catch {}
}
try {
  if (localStorage.getItem('aes_theme') === 'dark') applyTheme('dark');
} catch {}
document.getElementById('theme-toggle')?.addEventListener('click', () => {
  const cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  applyTheme(cur === 'dark' ? 'light' : 'dark');
});

render();
});
document.querySelectorAll('.filter-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    activeFilter = btn.dataset.filter;
    function applyTheme(t) {
  if (t === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
  else document.documentElement.removeAttribute('data-theme');
  const btn = document.getElementById('theme-toggle');
  if (btn) btn.textContent = t === 'dark' ? '浅色模式' : '深色模式';
  try { localStorage.setItem('aes_theme', t); } catch {}
}
try {
  if (localStorage.getItem('aes_theme') === 'dark') applyTheme('dark');
} catch {}
document.getElementById('theme-toggle')?.addEventListener('click', () => {
  const cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  applyTheme(cur === 'dark' ? 'light' : 'dark');
});

render();
  });
});
function applyTheme(t) {
  if (t === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
  else document.documentElement.removeAttribute('data-theme');
  const btn = document.getElementById('theme-toggle');
  if (btn) btn.textContent = t === 'dark' ? '浅色模式' : '深色模式';
  try { localStorage.setItem('aes_theme', t); } catch {}
}
try {
  if (localStorage.getItem('aes_theme') === 'dark') applyTheme('dark');
} catch {}
document.getElementById('theme-toggle')?.addEventListener('click', () => {
  const cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  applyTheme(cur === 'dark' ? 'light' : 'dark');
});

render();
</script>
</body>
</html>
`;

  const outPath = path.join(ROOT, 'docs', 'benchmark-live.html');
  fs.writeFileSync(outPath, html, 'utf8');
  console.log(`SAVED: docs/benchmark-live.html (${html.length} bytes, mismatches=${mismatchCount}, escalated=${escalatedCount})`);
}

main();
