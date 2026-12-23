#!/usr/bin/env node
/**
 * Render a calibration JSON summary into a standalone zero-CDN HTML report.
 *
 * Defaults to reading `docs/calibration-summary.json` and writing `docs/benchmark-live.html`.
 * Accepts `--input <path>` and `--output <path>` for deterministic fixture testing.
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const ROOT = process.cwd();

function parseArgs(argv) {
  const args = {
    input: path.join(ROOT, 'docs/calibration-summary.json'),
    output: path.join(ROOT, 'docs/benchmark-live.html'),
  };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--input' && argv[i + 1]) args.input = path.resolve(argv[++i]);
    else if (argv[i] === '--output' && argv[i + 1]) args.output = path.resolve(argv[++i]);
  }
  return args;
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtPct(val, digits = 1) {
  if (val === null || val === undefined || !Number.isFinite(Number(val))) return 'N/A';
  return `${(Number(val) * 100).toFixed(digits)}%`;
}

function fmtNum(val, digits = 2) {
  if (val === null || val === undefined || !Number.isFinite(Number(val))) return 'N/A';
  return Number(val).toFixed(digits);
}

function fmtCi(ci) {
  if (!ci || ci.total === 0 || ci.N === 0 || ci.rate === null || ci.rate === undefined) {
    return 'N/A (0/0)';
  }
  return `${fmtPct(ci.rate)} (${ci.n}/${ci.N}) [${fmtPct(ci.low)}, ${fmtPct(ci.high)}]`;
}

function matrix3x3Html(title, m) {
  const rows = m?.rows || {};
  const keys = ['pass', 'fail', 'unsupported'];
  const labels = { pass: 'Pass', fail: 'Fail', unsupported: 'Unsupp.' };
  const body = keys
    .map((expected) => {
      const cells = keys
        .map((actual) => {
          const val = Number(rows[expected]?.[actual] || 0);
          const cls = val === 0 ? 'cm-zero' : expected === actual ? 'cm-diag' : 'cm-err';
          return `<td class="${cls}">${val}</td>`;
        })
        .join('');
      return `<tr><th>${labels[expected]}</th>${cells}</tr>`;
    })
    .join('');
  return `
    <div class="cm-card">
      <div class="cm-head"><strong>${escapeHtml(title)}</strong></div>
      <table class="cm-table">
        <thead><tr><th>金标 \\ 判定</th><th>Pass</th><th>Fail</th><th>Unsupp.</th></tr></thead>
        <tbody>${body}</tbody>
      </table>
    </div>`;
}

const ROUTE_REASON_LABELS = {
  rule_fast_pass: '强确定性规则直决（免调 LLM）',
  rule_unsupported_fast: '规则识别客观不支持（免调 LLM）',
  hedged_fabrication_escalate: '命中免责+估算数值风险，升级 LLM 复核',
  rule_review_escalate: '规则不确定（review），升级 LLM',
  rule_fail_escalate: '规则判失败，升级 LLM 防误杀',
  semantic_stratum_audit: '按高语义分层策略必审（非规则失败）',
  runtime_failed: '运行异常，未调 LLM',
};

function renderModelSection(model, isPrimary) {
  const cmp = model.strategyComparison;
  const results = Array.isArray(model.results) ? model.results : [];
  if (!cmp) {
    return `<section class="panel"><div class="panel-head"><h2>${escapeHtml(model.model)}</h2><span>MOCK 模式已抑制伪造统计指标</span></div><p style="color:var(--muted);margin:0">共 ${results.length} 条模拟记录（未计算准确率 / κ）。</p></section>`;
  }
  const st = cmp.strategies || {};
  const strats = [
    { key: 'rule', name: 'Rule 规则快判', d: st.rule || {} },
    { key: 'llm', name: 'LLM 纯大模型裁判', d: st.llm || {} },
    { key: 'hybrid', name: 'Hybrid 混合裁判', d: st.hybrid || {} },
  ];

  const mainRows = strats
    .map(({ key, name, d }) => {
      const kci = d.kappaCI || {};
      const sampleN = d.total ?? results.length;
      const isDegenerate =
        kci.degenerate === true ||
        (kci.low !== null &&
          kci.low !== undefined &&
          kci.high !== null &&
          kci.high !== undefined &&
          Math.abs(Number(kci.high) - Number(kci.low)) < 1e-9);
      const kciText =
        kci.low === null || kci.low === undefined
          ? 'N/A'
          : isDegenerate
            ? `degenerate（组内预测零方差，n=${sampleN} 无法估计区间；请参考下方 per-class Wilson 区间）`
            : `[${fmtNum(kci.low)}, ${fmtNum(kci.high)}] (n_boot=${kci.n_boot_valid})`;
      const calls =
        key === 'rule'
          ? `0 / ${results.length}`
          : key === 'llm'
            ? `${results.length} / ${results.length}`
            : `${model.hybridLlmCalls ?? results.filter((r) => r.escalated).length} / ${results.length}`;
      const claimAcc = isPrimary && (key === 'rule' || key === 'llm' || key === 'hybrid')
        ? ` data-claim="${key}_acc"`
        : '';
      const claimKappa = isPrimary && (key === 'rule' || key === 'llm' || key === 'hybrid')
        ? ` data-claim="${key}_kappa"`
        : '';
      const accText = `${d.strictAccuracy?.n ?? 0}/${d.strictAccuracy?.N ?? 0} (${fmtPct(d.strictAccuracy?.rate)})`;
      return `
        <tr class="${key === 'hybrid' ? 'row-highlight' : ''}">
          <td><strong>${escapeHtml(name)}</strong></td>
          <td class="mono"><span${claimAcc}>${escapeHtml(accText)}</span><div class="sub">${escapeHtml(fmtCi(d.strictAccuracy))}</div></td>
          <td class="mono">${fmtNum(d.multiclass?.macroF1, 3)}</td>
          <td class="mono"><span${claimKappa}>${fmtNum(d.kappa, 2)}</span><div class="sub">${escapeHtml(kciText)}</div></td>
          <td class="mono">${Number(d.tokens || 0).toLocaleString()}${model.tokenEstimated && key !== 'rule' ? ' <span class="badge badge-amber">估算</span>' : ''}</td>
          <td class="mono">${fmtNum(d.totalLatencySec, 3)}s</td>
          <td class="mono">${escapeHtml(calls)}</td>
        </tr>`;
    })
    .join('');

  const riskRows = strats
    .map(({ name, d }) => {
      const r = d.multiclass?.risk || {};
      return `
        <tr>
          <td><strong>${escapeHtml(name)}</strong></td>
          <td class="mono">${escapeHtml(fmtCi(r.failFalsePassRate))}</td>
          <td class="mono">${escapeHtml(fmtCi(r.passFalseAlarmRate))}</td>
          <td class="mono">${escapeHtml(fmtCi(r.passToFailRate))}</td>
          <td class="mono">${escapeHtml(fmtCi(r.passToUnsupportedRate))}</td>
          <td class="mono">${escapeHtml(fmtCi(r.unsupportedFalsePassRate))}</td>
          <td class="mono">${escapeHtml(fmtCi(r.unsupportedRecall))}</td>
        </tr>`;
    })
    .join('');

  return `
    <section class="panel">
      <div class="panel-head">
        <h2>被测模型：${escapeHtml(model.model)}（N=${results.length}）</h2>
        <span>Token 降幅 <strong${isPrimary ? ' data-claim="token_reduction"' : ''}>${fmtNum(cmp.tokenReductionPct, 1)}%</strong> · 耗时降幅 <strong${isPrimary ? ' data-claim="latency_reduction"' : ''}>${fmtNum(cmp.latencyReductionPct, 1)}%</strong></span>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>判题策略</th>
              <th>严格一致率 (Wilson 95% CI)</th>
              <th>Macro-F1</th>
              <th>Cohen's <span style="text-transform:none">κ</span> (分层 Bootstrap 95% CI)</th>
              <th>总 Token</th>
              <th>实测总耗时</th>
              <th>LLM 调用</th>
            </tr>
          </thead>
          <tbody>${mainRows}</tbody>
        </table>
      </div>
      <h3 class="subhead">3 分类业务风险辅助指标（含分母与 Wilson 95% 区间）</h3>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>策略</th>
              <th>Fail 误放率<br><code>P(pass|fail)</code></th>
              <th>Pass 误杀率<br><code>P(≠pass|pass)</code></th>
              <th>Pass→Fail<br><code>P(fail|pass)</code></th>
              <th>Pass→Unsupp.<br><code>P(unsupp|pass)</code></th>
              <th>Unsupp. 越权放行<br><code>P(pass|unsupp)</code></th>
              <th>Unsupp. 召回<br><code>P(unsupp|unsupp)</code></th>
            </tr>
          </thead>
          <tbody>${riskRows}</tbody>
        </table>
      </div>
      <div class="cm-grid">
        ${matrix3x3Html('Rule 3×3', st.rule?.matrix3x3)}
        ${matrix3x3Html('LLM 3×3', st.llm?.matrix3x3)}
        ${matrix3x3Html('Hybrid 3×3', st.hybrid?.matrix3x3)}
      </div>
    </section>`;
}

export function renderCalibrationReportHtml(cal) {
  const models = Array.isArray(cal.models) ? cal.models : [];
  const isMock = cal.mode === 'mock' || cal.metricsSuppressed === true;
  const primary = models[0] || { model: 'unknown', results: [] };
  const allResults = primary.results || [];
  const faultCounts = {};
  for (const r of allResults) {
    if (r.source === 'fault_injection') {
      const k = r.faultType || 'unknown';
      if (!faultCounts[k]) faultCounts[k] = { dev: 0, holdout: 0 };
      faultCounts[k][r.split === 'holdout' ? 'holdout' : 'dev'] += 1;
    }
  }
  const faultDistHtml = Object.keys(faultCounts).length
    ? Object.entries(faultCounts)
        .map(([k, v]) => `<span class="badge badge-muted mono">${escapeHtml(k)}: dev ${v.dev} / holdout ${v.holdout}</span>`)
        .join(' ')
    : '<span class="muted">无故障负样本</span>';

  const casePayload = JSON.stringify(
    allResults.map((r) => ({
      seq: r.seq,
      stratum: r.stratum,
      source: r.source || 'live_generation',
      split: r.split || 'dev',
      faultType: r.faultType || '',
      question: r.question || '',
      answer: r.answer || '',
      expected: r.expectedVerdict || '',
      ruleVerdict: r.ruleVerdict || '',
      ruleReason: r.ruleReason || '',
      llmVerdict: r.llmVerdict || '',
      llmReason: r.llmReason || '',
      hybridVerdict: r.hybridVerdict || '',
      escalated: Boolean(r.escalated),
      routeReason: r.routeReason || '',
      routeLabel: ROUTE_REASON_LABELS[r.routeReason] || r.routeReason || '',
      latencySec: Number(r.latencySec || 0),
    })),
  ).replace(/</g, '\\u003c');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>小样本盲评校准报告（Smoke Calibration） · Agent Eval Studio</title>
<script>try{if(localStorage.getItem('aes_theme')==='dark')document.documentElement.setAttribute('data-theme','dark');}catch(e){}</script>
<style>
  :root{--bg:#f6f7f9;--surface:#fff;--surface-2:#f8fafc;--border:#e2e8f0;--border-strong:#cbd5e1;--text:#0f172a;--text-2:#334155;--muted:#64748b;--green:#15803d;--green-soft:#f0fdf4;--green-bd:#bbf7d0;--amber:#b45309;--amber-soft:#fffbeb;--amber-bd:#fde68a;--red:#b91c1c;--red-soft:#fef2f2;--red-bd:#fecaca;--blue:#2563eb;--blue-soft:#eff6ff;--blue-bd:#bfdbfe}
  html[data-theme="dark"]{color-scheme:dark;--bg:#0f131a;--surface:#151b24;--surface-2:#1b2230;--border:#263042;--border-strong:#36435a;--text:#eef2f6;--text-2:#cbd5e1;--muted:#94a3b8;--green:#4ade80;--green-soft:rgba(34,197,94,.14);--green-bd:rgba(34,197,94,.34);--amber:#fbbf24;--amber-soft:rgba(245,158,11,.14);--amber-bd:rgba(245,158,11,.34);--red:#f87171;--red-soft:rgba(239,68,68,.14);--red-bd:rgba(239,68,68,.34);--blue:#60a5fa;--blue-soft:rgba(59,130,246,.14);--blue-bd:rgba(59,130,246,.34)}
  *{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:13.5px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
  .mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-variant-numeric:tabular-nums}
  .shell{max-width:1240px;margin:0 auto;padding:24px 20px 60px}
  .mock-banner{background:#b91c1c;color:#fff;padding:12px 16px;border-radius:8px;font-weight:700;margin-bottom:18px;text-align:center}
  .topbar{display:flex;justify-content:space-between;align-items:center;gap:12px;padding-bottom:14px;border-bottom:1px solid var(--border);margin-bottom:20px;flex-wrap:wrap}
  .topbar a{color:var(--text-2);text-decoration:none;font-weight:600}.actions{display:flex;gap:8px;flex-wrap:wrap}
  .btn{border:1px solid var(--border-strong);background:var(--surface);color:var(--text);padding:6px 12px;border-radius:7px;font:600 12.5px/1 inherit;cursor:pointer;text-decoration:none}
  h1{margin:0;font-size:26px;letter-spacing:-.02em}.meta{display:flex;flex-wrap:wrap;gap:8px 16px;margin-top:10px;color:var(--muted);font-size:12.5px}.meta strong{color:var(--text-2)}
  .panel{background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:18px;margin-top:18px}
  .panel-head{display:flex;justify-content:space-between;align-items:baseline;gap:12px;flex-wrap:wrap;margin-bottom:12px}.panel-head h2{margin:0;font-size:16px}.panel-head span{color:var(--muted);font-size:12.5px}
  .subhead{margin:18px 0 8px;font-size:13.5px;color:var(--text-2)}
  .table-wrap{overflow-x:auto}table{width:100%;border-collapse:collapse;min-width:860px}
  th,td{padding:10px 9px;border-bottom:1px solid var(--border);text-align:left;vertical-align:top;font-size:12.5px}
  thead th{font-size:11px;color:var(--muted);font-weight:600}code{font-size:10.5px;color:var(--muted)}
  .row-highlight td{background:var(--green-soft)}.sub{font-size:11px;color:var(--muted);margin-top:2px}
  .cm-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin-top:16px}
  .cm-card{background:var(--surface-2);border:1px solid var(--border);border-radius:8px;padding:12px}.cm-head{margin-bottom:8px;font-size:13px}
  .cm-table{min-width:0;font-family:ui-monospace,monospace}.cm-table th,.cm-table td{border:1px solid var(--border);text-align:center;padding:6px}
  .cm-zero{color:var(--muted)}.cm-diag{background:var(--green-soft);color:var(--green);font-weight:700}.cm-err{background:var(--red-soft);color:var(--red);font-weight:700}
  .badge{display:inline-block;padding:2px 7px;border-radius:999px;font-size:11px;font-weight:600;border:1px solid transparent}
  .badge-muted{background:var(--surface-2);border-color:var(--border-strong);color:var(--text-2)}.badge-amber{background:var(--amber-soft);border-color:var(--amber-bd);color:var(--amber)}
  .filters{display:flex;gap:8px;flex-wrap:wrap}.fbtn{border:1px solid var(--border-strong);background:transparent;color:var(--muted);padding:4px 10px;border-radius:999px;font-size:12px;cursor:pointer}.fbtn.active{background:var(--text);color:var(--bg);border-color:var(--text)}
  .detail-row td{background:var(--surface-2)}.muted{color:var(--muted)}
  @media(max-width:900px){.cm-grid{grid-template-columns:1fr}}
</style>
</head>
<body>
<div class="shell">
  ${isMock ? '<div class="mock-banner">MODE=MOCK · 模拟样本数据（仅用于渲染验证，禁止作为真实校准结论发布）</div>' : ''}
  <div class="topbar">
    <a href="./index.html">← 返回 Agent Eval Studio</a>
    <div class="actions">
      <button type="button" class="btn" id="theme-toggle">深色模式</button>
      <a class="btn" href="./calibration-summary.json" download>下载原始数据 JSON</a>
      <a class="btn" href="./production-report-demo.html">Playwright 真截图报告</a>
    </div>
  </div>
  <header>
    <h1>小样本盲评校准报告（Smoke Calibration）</h1>
    <div class="meta">
      <span>数据集 <strong>${escapeHtml(cal.dataset || '')}</strong></span>
      <span>独立题数 <strong data-claim="unique_cases">${escapeHtml(cal.uniqueCases ?? allResults.length)}</strong></span>
      <span>被测模型数 <strong>${models.length}</strong>（主模型 <strong data-claim="target_model">${escapeHtml(primary.model)}</strong> · 家族 <strong>${escapeHtml(cal.targetFamily || 'N/A')}</strong>）</span>
      <span>裁判模型 <strong data-claim="judge_model">${escapeHtml(cal.judgeModel || '')}</strong>（家族 <strong>${escapeHtml(cal.judgeFamily || 'N/A')}</strong> · source=<strong>${escapeHtml(cal.familySource || 'N/A')}</strong>）</span>
      <span>Prompt 版本 <strong>${escapeHtml(cal.judgePromptVersion || 'N/A')}</strong></span>
      <span>采集时间 <strong>${escapeHtml(cal.generatedAt || '')}</strong></span>
      <span>解析错误 <strong>${escapeHtml(cal.parseErrorCount ?? 0)}</strong></span>
    </div>
  </header>

  <section class="panel" style="border-color:var(--amber-bd);background:var(--amber-soft)">
    <div class="panel-head" style="margin-bottom:6px">
      <h2>方法论披露（in-sample prompt iteration · 非泛化准确率）</h2>
      <span><a href="./judge-probe-v3.json" download>10 题探针 JSON</a> · <a href="./calibration-ablation-v2x2.json" download>2×2 消融 JSON</a></span>
    </div>
    <p style="margin:0;color:var(--text-2);font-size:12.5px">
      本报告 36 题主表属于 <strong>in-sample prompt iteration</strong>（<code>blind-v2.0</code> → <code>blind-v3.0</code>），
      且较 v0.5.1 更换了裁判模型（<code>Qwen2.5-72B-Instruct</code> → <code>zai-org/GLM-5.3-Flash</code>，<code>zai-org</code> 为智谱 GLM 系列别名）、
      存在 <strong>22/36 条 target 回答漂移</strong>。冻结 <code>blind-v3.0</code> 后另有 <strong>10 题诊断性 out-of-sample 探针</strong>
      （实测 <code>10/10</code>，Wilson 95% CI <code>[72.2%, 100.0%]</code>，非 benchmark），以及固定 v0.5.1 旧答案的 2×2 消融 JSON 供复核；不宣称泛化准确率。
    </p>
  </section>

  <section class="panel">
    <div class="panel-head">
      <h2>负样本类型分布（dev / holdout）</h2>
      <span>注：4 条 holdout 仅用于回归检查，非独立泛化集；小样本区间仅作描述性参考。</span>
    </div>
    <div style="display:flex;flex-wrap:wrap;gap:6px">${faultDistHtml}</div>
  </section>

  ${models.map((m, idx) => renderModelSection(m, idx === 0)).join('')}

  <section class="panel">
    <div class="panel-head">
      <h2>逐题明细（主模型：${escapeHtml(primary.model)}）</h2>
      <div class="filters">
        <button type="button" class="fbtn active" data-f="all">全部 (${allResults.length})</button>
        <button type="button" class="fbtn" data-f="live_generation">实时生成 (${allResults.filter((r) => r.source !== 'fault_injection').length})</button>
        <button type="button" class="fbtn" data-f="fault_injection">故障负样本 (${allResults.filter((r) => r.source === 'fault_injection').length})</button>
        <button type="button" class="fbtn" data-f="holdout">Holdout (${allResults.filter((r) => r.split === 'holdout').length})</button>
      </div>
    </div>
    <div class="table-wrap">
      <table>
        <thead><tr><th>题号 / 来源</th><th>问题</th><th>金标</th><th>Rule</th><th>LLM</th><th>Hybrid 路由依据</th><th>耗时</th></tr></thead>
        <tbody id="tb"></tbody>
      </table>
    </div>
  </section>

  <p class="muted" style="margin-top:20px;font-size:12px">
    统计口径：共 ${models.length} 个被测模型、${escapeHtml(cal.uniqueCases ?? allResults.length)} 道独立题、${escapeHtml(cal.totalEvaluations ?? allResults.length)} 条评估记录；各模型指标独立计算，不做跨模型直接池化。
    本页数值由 <code>runner/core/calibration.py</code> 生成（datasetHash=<code>${escapeHtml(cal.datasetHash || 'N/A')}</code>）。
  </p>
</div>
<script>
const CASES = ${casePayload};
let filter = 'all';
let openSeq = null;
function esc(s){return String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
function render(){
  const rows = CASES.filter(c => filter==='all' ? true : filter==='holdout' ? c.split==='holdout' : c.source===filter);
  const tb = document.getElementById('tb');
  tb.innerHTML = rows.map(c => {
    const det = openSeq===c.seq ? '<tr class="detail-row"><td colspan="7"><strong>模型/样本回答：</strong><pre style="white-space:pre-wrap;margin:6px 0">' + esc(c.answer) + '</pre><strong>Rule：</strong>' + esc(c.ruleReason) + '<br><strong>LLM：</strong>' + esc(c.llmReason) + '<br><strong>路由：</strong>' + esc(c.routeLabel) + '</td></tr>' : '';
    return '<tr class="cr" data-seq="' + c.seq + '" style="cursor:pointer"><td class="mono">Q' + c.seq + '<div class="sub">' + esc(c.source==='fault_injection' ? ('负样本·'+c.faultType+'·'+c.split) : 'live') + '</div></td><td>' + esc(c.question) + '</td><td class="mono">' + esc(c.expected) + '</td><td class="mono">' + esc(c.ruleVerdict) + '</td><td class="mono">' + esc(c.llmVerdict) + '</td><td>' + esc(c.routeLabel) + '</td><td class="mono">' + c.latencySec.toFixed(2) + 's</td></tr>' + det;
  }).join('');
}
document.getElementById('tb').addEventListener('click', e => { const tr = e.target.closest('tr.cr'); if(!tr) return; const s = Number(tr.dataset.seq); openSeq = openSeq===s ? null : s; render(); });
document.querySelectorAll('.fbtn').forEach(b => b.addEventListener('click', () => { document.querySelectorAll('.fbtn').forEach(x=>x.classList.remove('active')); b.classList.add('active'); filter=b.dataset.f; render(); }));
function applyTheme(t){ if(t==='dark') document.documentElement.setAttribute('data-theme','dark'); else document.documentElement.removeAttribute('data-theme'); const btn=document.getElementById('theme-toggle'); if(btn) btn.textContent=t==='dark'?'浅色模式':'深色模式'; try{localStorage.setItem('aes_theme',t);}catch(e){} }
try{if(localStorage.getItem('aes_theme')==='dark') applyTheme('dark');}catch(e){}
document.getElementById('theme-toggle').addEventListener('click', ()=> applyTheme(document.documentElement.getAttribute('data-theme')==='dark'?'light':'dark'));
render();
</script>
</body>
</html>`;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(args.input)) {
    console.error(`ERROR: calibration summary not found: ${args.input}`);
    process.exit(1);
  }
  const cal = JSON.parse(fs.readFileSync(args.input, 'utf8'));
  const html = renderCalibrationReportHtml(cal);
  fs.mkdirSync(path.dirname(args.output), { recursive: true });
  fs.writeFileSync(args.output, html, 'utf8');
  console.log(`SAVED: ${path.relative(ROOT, args.output)} (${html.length} bytes, mode=${cal.mode})`);
}

if (process.argv[1]?.endsWith('render-benchmark-report.mjs')) {
  main();
}
