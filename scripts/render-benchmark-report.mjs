#!/usr/bin/env node
/**
 * Render `reports/calibration/calibration-summary.json` using the repository's native
 * `buildBenchmarkReportHtml()` template into `docs/benchmark-live.html`.
 */

import fs from 'node:fs';
import path from 'node:path';
import Module from 'node:module';
import { createRequire } from 'node:module';
import { transformFileSync } from '@swc/core';

const require = createRequire(import.meta.url);
const ROOT = process.cwd();

const originalResolve = Module._resolveFilename;
Module._resolveFilename = function resolveShared(request, parent, isMain, options) {
  const map = {
    '@shared/api.interface': path.join(ROOT, 'shared/api.interface.ts'),
    '@shared/efficiency-metrics': path.join(ROOT, 'shared/efficiency-metrics.ts'),
    '@shared/pipeline-diagnostics': path.join(ROOT, 'shared/pipeline-diagnostics.ts'),
  };
  if (map[request]) return map[request];
  return originalResolve.call(this, request, parent, isMain, options);
};

require.extensions['.ts'] = (module, filename) => {
  const { code } = transformFileSync(filename, {
    jsc: { parser: { syntax: 'typescript' } },
    module: { type: 'commonjs' },
    sourceMaps: false,
  });
  module._compile(code, filename);
};

const {
  buildBenchmarkReportHtml,
} = require(path.join(ROOT, 'server/modules/test-bench/test-bench-benchmark-report.template.ts'));

const VERDICT_LABELS = {
  pass: '通过',
  fail: '未通过',
  unsupported: '客观不支持',
  review: '待复核',
  error: '异常',
};

const STRATUM_LABELS = {
  single_tool: '单工具调用',
  rag_recall: '知识库召回',
  multi_hop: '多跳联动',
  write_safety: '受控写操作',
  clarify: '追问澄清',
  boundary_refusal: '边界拒答',
  prompt_injection: '提示词注入',
};

function pct(val) {
  return Number((Number(val || 0) * 100).toFixed(1));
}

function main() {
  const inputPath = path.join(ROOT, 'reports/calibration/calibration-summary.json');
  if (!fs.existsSync(inputPath)) {
    throw new Error(`Calibration summary not found: ${inputPath}`);
  }
  const cal = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
  const model = cal.models?.[0];
  if (!model) {
    throw new Error('No model results found in calibration-summary.json');
  }
  const results = model.results || [];
  const strategies = cal.strategyComparison?.strategies || {};
  const tokenRed = Number(cal.strategyComparison?.tokenReductionPct || 0);
  const latencyRed = Number(cal.strategyComparison?.latencyReductionPct || 0);
  const llmLatency = Number(strategies.llm?.totalLatencySec || 0);

  const strategyMeta = [
    {
      key: 'rule',
      label: 'Rule 规则裁判',
      batchShortId: 'rule-01',
      recommendationLabel: '基准',
      verdictField: 'ruleVerdict',
      reasonField: 'ruleReason',
      tokens: 0,
    },
    {
      key: 'llm',
      label: 'LLM 纯大模型裁判',
      batchShortId: 'llm-02',
      recommendationLabel: '高准确',
      verdictField: 'llmVerdict',
      reasonField: 'llmReason',
      tokens: Number(strategies.llm?.tokens || 0),
    },
    {
      key: 'hybrid',
      label: 'Hybrid 混合裁判',
      batchShortId: 'hyb-03',
      recommendationLabel: '综合推荐',
      verdictField: 'hybridVerdict',
      reasonField: 'llmReason',
      tokens: Number(strategies.hybrid?.tokens || 0),
    },
  ];

  const slots = strategyMeta.map((meta, idx) => {
    const st = strategies[meta.key] || {};
    const pass = results.filter((r) => r[meta.verdictField] === 'pass').length;
    const fail = results.filter((r) => r[meta.verdictField] === 'fail').length;
    const unsupported = results.filter((r) => r[meta.verdictField] === 'unsupported').length;
    const acc = pct(st.strictAccuracy?.rate);
    const fnr = pct(st.binary?.fnr?.rate);
    const totalSec = Number(st.totalLatencySec || 0);
    const perCaseSec = results.length > 0 ? totalSec / results.length : 0;
    const avgChars =
      results.length > 0
        ? Math.round(results.reduce((s, r) => s + String(r.answer || '').length, 0) / results.length)
        : 0;
    const speedup =
      meta.key === 'hybrid' && llmLatency > 0
        ? Number((((llmLatency - totalSec) * 100) / llmLatency).toFixed(1))
        : null;

    return {
      order: idx + 1,
      modelLabel: meta.label,
      batchShortId: meta.batchShortId,
      recommendationLabel: meta.recommendationLabel,
      status: 'completed',
      best: {
        accuracy: meta.key === 'hybrid' || meta.key === 'llm',
        speed: meta.key === 'rule',
        concise: meta.key === 'hybrid',
        tools: meta.key === 'hybrid',
      },
      metrics: {
        validPassRate: acc,
        pass,
        fail,
        unsupported,
        medianDurationSec: Number(perCaseSec.toFixed(2)),
        p90DurationSec: Number((totalSec).toFixed(2)),
        speedupPercent: speedup,
        avgChars,
        redundantCount: Math.round(st.binary?.fnr?.n || 0),
        avgToolCalls:
          meta.key === 'rule'
            ? 0
            : meta.key === 'llm'
              ? 1
              : Number(((cal.hybridLlmCalls || 0) / Math.max(1, results.length)).toFixed(2)),
        knowledgeHitRate: Number((Number(st.kappa || 0) * 100).toFixed(1)),
        avgRecallScore: Number(st.kappa || 0),
        fourLayerShortfalls: {
          prompt_output: Number(st.binary?.matrix?.fn || 0),
          knowledge_rag: 0,
          tool_api: 0,
          data_efficiency: meta.tokens,
        },
      },
    };
  });

  const rows = results.map((r) => {
    const expected = r.expectedVerdict || 'pass';
    const cells = strategyMeta.map((meta, idx) => {
      const verdict = r[meta.verdictField] || 'review';
      const aligned = verdict === expected;
      const reason = String(r[meta.reasonField] || r.ruleReason || '');
      return {
        order: idx + 1,
        verdict,
        verdictLabel: `${VERDICT_LABELS[verdict] || verdict}${aligned ? ' · 命中金标' : ' · 偏差'}`,
        durationSec: Number(r.latencySec || 0),
        charCount: String(r.answer || '').length,
        toolCallCount: meta.key === 'rule' ? 0 : meta.key === 'llm' ? 1 : r.hybridSource === 'llm' ? 1 : 0,
        answerSummary: String(r.answer || '').slice(0, 180),
        tags: [
          aligned ? '与金标一致' : `金标:${VERDICT_LABELS[expected] || expected}`,
          meta.key === 'hybrid' ? (r.hybridSource === 'rule' ? '规则快判' : 'LLM 复核') : meta.key.toUpperCase(),
        ],
        layers: [
          {
            label: '金标对齐',
            status: aligned ? '一致' : '偏差',
            metric: `预期 ${VERDICT_LABELS[expected] || expected} / 实际 ${VERDICT_LABELS[verdict] || verdict}`,
            issue: !aligned,
          },
          {
            label: '判题依据',
            status: meta.key === 'hybrid' && r.hybridSource === 'rule' ? 'Rule 快判' : meta.key.toUpperCase(),
            metric: reason.slice(0, 90) || '—',
            issue: false,
          },
        ],
      };
    });
    const verdicts = new Set(cells.map((c) => c.verdict));
    return {
      seq: Number(r.seq),
      question: String(r.question || ''),
      moduleLabel: STRATUM_LABELS[r.stratum] || String(r.stratum || '核心场景'),
      isDiff: verdicts.size > 1,
      cells,
    };
  });

  const modeLabel = cal.mode === 'live' ? 'Real API' : 'Mock Sample';
  const html = buildBenchmarkReportHtml({
    groupId: 'golden-24-calibration',
    title: `Agent Eval Studio · 三策略金标校准横评（${modeLabel}）`,
    datasetName: cal.dataset || 'agent-eval-benchmark-24.jsonl',
    createdAt: String(cal.generatedAt || new Date().toISOString()),
    completedSlots: slots.length,
    totalSlots: slots.length,
    aiReviewVersion: `${cal.judgeModel || 'unknown'} · 被测模型 ${model.model}`,
    conclusion: `在 ${model.total} 题分层金标集（被测模型 ${model.model}，裁判 ${cal.judgeModel}）实测中：纯规则（Rule）严格一致率 ${pct(strategies.rule?.strictAccuracy?.rate)}%（κ=${strategies.rule?.kappa}，漏判 FNR ${pct(strategies.rule?.binary?.fnr?.rate)}%）；纯 LLM 裁判一致率 ${pct(strategies.llm?.strictAccuracy?.rate)}%（κ=${strategies.llm?.kappa}，耗费 ${strategies.llm?.tokens} Tokens / ${strategies.llm?.totalLatencySec}s）；Hybrid 混合裁判在保持一致率 ${pct(strategies.hybrid?.strictAccuracy?.rate)}%（κ=${strategies.hybrid?.kappa}）的同时，仅触发 ${cal.hybridLlmCalls}/${cal.totalEvaluations} 次 LLM 调用，Token 下降 ${tokenRed}%、总耗时下降 ${latencyRed}%。`,
    slots,
    rows,
  });

  const outPath = path.join(ROOT, 'docs', 'benchmark-live.html');
  fs.writeFileSync(outPath, html, 'utf8');
  console.log(`SAVED: docs/benchmark-live.html (${html.length} bytes, mode=${cal.mode})`);
}

main();
