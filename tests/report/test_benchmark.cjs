const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const Module = require('node:module');
const { transformFileSync } = require('@swc/core');

const root = path.resolve(__dirname, '../..');
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function resolveShared(request, parent, isMain, options) {
  const map = {
    '@shared/api.interface': path.join(root, 'shared/api.interface.ts'),
    '@shared/efficiency-metrics': path.join(root, 'shared/efficiency-metrics.ts'),
    '@shared/pipeline-diagnostics': path.join(root, 'shared/pipeline-diagnostics.ts'),
    '@server/platform-core': path.join(root, 'server/platform-core/index.ts'),
  };
  if (map[request]) return map[request];
  if (request.startsWith('@server/')) {
    return originalResolve.call(
      this,
      path.join(root, 'server', request.slice('@server/'.length)),
      parent,
      isMain,
      options,
    );
  }
  return originalResolve.call(this, request, parent, isMain, options);
};
require.extensions['.ts'] = (module, filename) => {
  const { code } = transformFileSync(filename, {
    jsc: {
      parser: { syntax: 'typescript', decorators: true },
      transform: { legacyDecorator: true, decoratorMetadata: true },
    },
    module: { type: 'commonjs' },
    sourceMaps: false,
  });
  module._compile(code, filename);
};

const {
  TestBenchBenchmarkService,
} = require('../../server/modules/test-bench/test-bench-benchmark.service.ts');
const {
  buildBenchmarkReportHtml,
} = require('../../server/modules/test-bench/test-bench-benchmark-report.template.ts');
const {
  parseBatchModelMeta,
} = require('../../server/modules/test-bench/test-bench.mapper.ts');

const metrics = {
  validPassRate: 66.7,
  pass: 2,
  fail: 1,
  unsupported: 1,
  medianDurationSec: 25,
  p90DurationSec: 40,
  speedupPercent: 0,
  avgChars: 300,
  redundantCount: 1,
  avgToolCalls: 1.5,
  knowledgeHitRate: 50,
  avgRecallScore: 0.75,
  fourLayerShortfalls: {
    prompt_output: 1,
    knowledge_rag: 0,
    tool_api: 1,
    data_efficiency: 0,
  },
};

const slot = (order, status, extra = {}) => ({
  order,
  batchId: `batch-${order}`,
  batchShortId: `batch-${order}`,
  modelId: order === 2 ? 'eval-balanced' : 'eval-fast',
  modelLabel: order === 2 ? 'eval-balanced · 轻量' : 'eval-fast · 轻量',
  reasoningEffort: 'low',
  status,
  metrics: status === 'completed' ? metrics : null,
  errorCode: status === 'failed' ? 'model_switch_failed' : '',
  errorMessage: status === 'failed' ? '模型切换失败：页面未找到目标模型' : '',
  recommendationLabel:
    status === 'failed'
      ? '切换失败'
      : order === 1
        ? '综合推荐'
        : '基准',
  isBaseline: order === 2,
  best: {
    accuracy: order === 1,
    speed: order === 1,
    concise: order === 1,
    tools: order === 1,
  },
  ...extra,
});

const cell = (order, verdict, durationSec, extra = {}) => ({
  order,
  verdict,
  verdictLabel: verdict === 'pass' ? '通过' : '未通过',
  durationSec,
  charCount: 300,
  toolCallCount: 1,
  tags: ['回答偏长'],
  answerSummary: '脱敏后的回答摘要',
  layers: [
    {
      key: 'prompt_output',
      label: '提示词与输出',
      status: '偏长',
      metric: '480 字（超 1.6 倍）',
      tone: 'warn',
      issue: true,
    },
  ],
  ...extra,
});

const detail = {
  groupId: 'bm-20261216-test',
  title: '测试题库 · 3 模型横评',
  datasetName: '测试题库',
  createdAt: '2026-12-16T14:10:00.000Z',
  totalSlots: 3,
  completedSlots: 2,
  failedSlots: 1,
  runningSlot: null,
  status: 'partial',
  aiReviewVersion: 'v4-trace',
  conclusion: '优先选 eval-fast · 轻量；失败组合已自动跳过。',
  recommendedOrder: 1,
  slots: [slot(1, 'completed'), slot(2, 'completed'), slot(3, 'failed')],
  rows: [
    {
      seq: 1,
      question: '当前演示站点有多少在线节点？',
      module: 'overview',
      moduleLabel: '总览与账号',
      isDiff: true,
      maxDurationGapSec: 6,
      cells: [cell(1, 'pass', 8), cell(2, 'fail', 14)],
    },
  ],
};

test('横评报告矩阵保留失败列 rowspan 且不含后台操作按钮', () => {
  const html = buildBenchmarkReportHtml(detail);
  assert.match(html, /rowspan="6"/);
  assert.match(html, /model_switch_failed/);
  assert.match(html, /打印 \/ 导出 PDF/);
  assert.doesNotMatch(html, /重跑此组合/);
  assert.doesNotMatch(html, /查看单批报告/);
  assert.match(html, /class="compare-cols"/);
  assert.match(html, /flex-shrink:0/);
  assert.match(html, /@media print/);
  assert.match(html, /transform:none!important/);
  assert.match(html, /box-shadow:none!important/);
});

test('横评报告无重复 id、无外部 CDN、无敏感 trace 原文', () => {
  const html = buildBenchmarkReportHtml(detail);
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(new Set(ids).size, ids.length);
  assert.doesNotMatch(html, /https?:\/\//);
  assert.doesNotMatch(html, /Cookie|Authorization|token/i);
  assert.doesNotMatch(html, /\b\d{12,18}\b/);
});

test('横评聚合指标按有效通过率、中位/P90 与知识库召回计算', () => {
  const service = new TestBenchBenchmarkService(null);
  const result = service.aggregateMetrics([
    {
      seq: 1,
      question: 'q1',
      module: 'overview',
      verdict: 'pass',
      verdictLabel: '通过',
      durationSec: 10,
      charCount: 100,
      toolCallCount: 1,
      issues: [],
      tags: [],
      answerSummary: '',
      contextHit: true,
      recallScore: 0.8,
      layers: [],
    },
    {
      seq: 2,
      question: 'q2',
      module: 'device',
      verdict: 'pass',
      verdictLabel: '通过',
      durationSec: 20,
      charCount: 200,
      toolCallCount: 2,
      issues: [],
      tags: [],
      answerSummary: '',
      contextHit: false,
      recallScore: null,
      layers: [],
    },
    {
      seq: 3,
      question: 'q3',
      module: 'device',
      verdict: 'fail',
      verdictLabel: '未通过',
      durationSec: 30,
      charCount: 300,
      toolCallCount: 2,
      issues: [{ subCause: 'redundant_template' }],
      tags: [],
      answerSummary: '',
      contextHit: true,
      recallScore: 0.7,
      layers: [],
    },
    {
      seq: 4,
      question: 'q4',
      module: 'knowledge',
      verdict: 'unsupported',
      verdictLabel: '客观不支持',
      durationSec: 40,
      charCount: 400,
      toolCallCount: 1,
      issues: [],
      tags: [],
      answerSummary: '',
      contextHit: false,
      recallScore: null,
      layers: [],
    },
  ]);
  assert.equal(result.validPassRate, 66.7);
  assert.equal(result.pass, 2);
  assert.equal(result.fail, 1);
  assert.equal(result.unsupported, 1);
  assert.equal(result.medianDurationSec, 25);
  assert.equal(result.p90DurationSec, 40);
  assert.equal(result.avgChars, 250);
  assert.equal(result.redundantCount, 1);
  assert.equal(result.avgToolCalls, 1.5);
  assert.equal(result.knowledgeHitRate, 50);
  assert.equal(result.avgRecallScore, 0.75);
});

test('逐题差异按结论不同或耗时差 ≥5s 标记', () => {
  const service = new TestBenchBenchmarkService(null);
  const slots = [slot(1, 'completed'), slot(2, 'completed')];
  const rows = service.buildRows(
    new Map([
      [
        1,
        [
          {
            seq: 1,
            question: 'q1',
            module: 'overview',
            verdict: 'pass',
            verdictLabel: '通过',
            durationSec: 8,
            charCount: 100,
            toolCallCount: 1,
            issues: [],
            tags: [],
            answerSummary: '',
            contextHit: false,
            recallScore: null,
            layers: [],
          },
        ],
      ],
      [
        2,
        [
          {
            seq: 1,
            question: 'q1',
            module: 'overview',
            verdict: 'fail',
            verdictLabel: '未通过',
            durationSec: 14,
            charCount: 100,
            toolCallCount: 1,
            issues: [],
            tags: [],
            answerSummary: '',
            contextHit: false,
            recallScore: null,
            layers: [],
          },
        ],
      ],
    ]),
    slots,
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].isDiff, true);
  assert.equal(rows[0].maxDurationGapSec, 6);
});

test('进行中组合不会被写成失败组合', () => {
  const service = new TestBenchBenchmarkService(null);
  const conclusion = service.buildConclusion([
    slot(1, 'completed'),
    slot(2, 'running', {
      metrics: null,
      recommendationLabel: '执行中',
    }),
  ]);
  assert.doesNotMatch(conclusion, /失败组合/);
  const failed = service.buildConclusion([
    slot(1, 'completed'),
    slot(2, 'failed'),
  ]);
  assert.match(failed, /失败组合/);
});

test('model_meta 横评字段向下兼容解析', () => {
  const meta = parseBatchModelMeta({
    targetModel: 'eval-fast',
    targetModelId: 'eval-fast',
    targetReasoningEffort: 'low',
    benchmarkGroupId: 'bm-1',
    benchmarkTitle: '测试横评',
    benchmarkOrder: 2,
    benchmarkTotal: 3,
  });
  assert.equal(meta?.benchmarkGroupId, 'bm-1');
  assert.equal(meta?.benchmarkTitle, '测试横评');
  assert.equal(meta?.benchmarkOrder, 2);
  assert.equal(meta?.benchmarkTotal, 3);
  assert.equal(meta?.targetModelId, 'eval-fast');
});
