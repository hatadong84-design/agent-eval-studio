const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const { test } = require('node:test');
const { transformFileSync } = require('@swc/core');

const root = path.resolve(__dirname, '../..');
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function resolveAlias(
  request,
  parent,
  isMain,
  options,
) {
  if (request === '@shared/api.interface') {
    return path.join(root, 'shared/test-bench.interface.ts');
  }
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
  parseAiReviewDiagnostics,
  buildAiReviewQualityDiagnostics,
  applyContextLeakDiagnosticGuard,
} = require('../../server/modules/test-bench/test-bench-ai-review-diagnostics.ts');
const {
  AI_REVIEW_CAUSE_GROUP_LABELS,
  isAiReviewDimensionsAllPass,
  isLegacyIncompleteDiagnosis,
  resolveAiReviewCause,
} = require('../../shared/test-bench.interface.ts');

const dimensions = (status) => ({
  accuracy: status,
  completeness: status,
  rigor: status,
  experience: status,
});

test('旧版缺明细判定只覆盖无二级且无依据不足建议的记录', () => {
  const legacy = {
    dimensions: dimensions('pass'),
    primary_cause: 'case_or_env',
    shortcomings: [],
    suggestion: '',
  };
  assert.equal(isAiReviewDimensionsAllPass(legacy), true);
  assert.equal(isLegacyIncompleteDiagnosis(legacy), true);
  assert.equal(
    isLegacyIncompleteDiagnosis({
      ...legacy,
      shortcomings: ['缺少具体定位'],
    }),
    false,
  );
  assert.equal(
    isLegacyIncompleteDiagnosis({
      ...legacy,
      primary_cause: 'none',
    }),
    false,
  );
});

test('批次质量汇总排除旧版全绿缺明细并不污染真实归因', () => {
  const real = {
    dimensions: { ...dimensions('pass'), completeness: 'flaw' },
    primary_cause: 'tool_selection',
    causeGroup: 'tool_api',
    subCause: 'api_capability_gap',
    basis: '接口无累计字段',
    shortcomings: ['缺少累计字段'],
    suggestion: '补充累计接口',
  };
  const legacy = {
    dimensions: dimensions('pass'),
    primary_cause: 'case_or_env',
    shortcomings: [],
    suggestion: '',
  };
  const quality = buildAiReviewQualityDiagnostics([
    { seq: 77, diagnostics: real },
    { seq: 78, diagnostics: legacy },
  ]);
  assert.ok(quality);
  assert.equal(quality.legacyIncompleteCount, 1);
  assert.equal(quality.causeGroups.length, 1);
  assert.equal(quality.causeGroups[0].causeGroup, 'tool_api');
  assert.deepEqual(quality.causeGroups[0].seqs, [77]);
  assert.deepEqual(quality.causeGroups[0].subCauses[0].seqs, [77]);
});

test('新诊断解析两级归因与非空依据建议', () => {
  const diagnostics = parseAiReviewDiagnostics(
    {
      dimensions: {
        ...dimensions('pass'),
        accuracy: 'fail',
        completeness: 'flaw',
      },
      primary_cause: 'tool_selection',
      causeGroup: 'tool_api',
      subCause: 'api_capability_gap',
      basis: '工具仅返回实时工况，接口无累计电量字段',
      shortcomings: ['缺少累计电量字段', '无法按日聚合'],
      suggestion: '补充目标节点累计用量与按日聚合能力',
    },
    (text) => text,
    'unsupported',
    { evidence: 'blackbox' },
  );
  assert.ok(diagnostics);
  assert.equal(diagnostics.causeGroup, 'tool_api');
  assert.equal(diagnostics.subCause, 'api_capability_gap');
  assert.equal(diagnostics.basis, '工具仅返回实时工况，接口无累计电量字段');
  assert.deepEqual(diagnostics.shortcomings, ['缺少累计电量字段', '无法按日聚合']);
  assert.equal(diagnostics.suggestion, '补充目标节点累计用量与按日聚合能力');
});

test('四维全 pass 强制归入 none', () => {
  const diagnostics = parseAiReviewDiagnostics(
    {
      dimensions: dimensions('pass'),
      primary_cause: 'none',
      causeGroup: 'none',
      subCause: 'none',
      shortcomings: [],
      suggestion: '',
    },
    (text) => text,
    'pass',
  );
  assert.ok(diagnostics);
  assert.equal(diagnostics.causeGroup, 'none');
  assert.equal(diagnostics.primary_cause, 'none');
  assert.equal(diagnostics.subCause, 'none');
  assert.deepEqual(diagnostics.shortcomings, []);
});

test('新字段漏写不足与建议时用依据兜底并记录缺项', () => {
  const missing = [];
  const diagnostics = parseAiReviewDiagnostics(
    {
      dimensions: { ...dimensions('pass'), rigor: 'flaw' },
      primary_cause: 'prompt_or_model',
      causeGroup: 'prompt_context',
      subCause: 'context_leak',
      basis: '回答提及重复提问次数，泄露多轮上下文',
      shortcomings: [],
      suggestion: '',
    },
    (text) => text,
    'fail',
    { onMissing: (fields) => missing.push(...fields) },
  );
  assert.ok(diagnostics);
  assert.deepEqual(diagnostics.shortcomings, [
    '回答提及重复提问次数，泄露多轮上下文',
  ]);
  assert.equal(diagnostics.suggestion, '回答提及重复提问次数，泄露多轮上下文');
  assert.ok(missing.includes('shortcomings'));
  assert.ok(missing.includes('suggestion'));
});

test('旧 primary_cause 只读映射到一级大类且保留历史黑盒', () => {
  const diagnostics = parseAiReviewDiagnostics(
    {
      dimensions: { ...dimensions('pass'), experience: 'flaw' },
      primary_cause: 'prompt_or_model',
      shortcomings: ['语气生硬'],
      suggestion: '调整语气',
    },
    (text) => text,
    'fail',
  );
  assert.ok(diagnostics);
  const resolved = resolveAiReviewCause(diagnostics);
  assert.equal(resolved.causeGroup, 'prompt_context');
  assert.equal(resolved.subCause, null);
  assert.equal(resolved.legacy, true);
  assert.equal(AI_REVIEW_CAUSE_GROUP_LABELS.prompt_context, '提示词与上下文');
});

test('无召回 Trace 时拒绝知识库与检索归因', () => {
  const diagnostics = parseAiReviewDiagnostics(
    {
      dimensions: { ...dimensions('pass'), completeness: 'fail' },
      primary_cause: 'retrieval_recall',
      causeGroup: 'knowledge_rag',
      subCause: 'rag_recall_miss',
      basis: '知识库没有召回',
      shortcomings: ['召回为空'],
      suggestion: '补齐召回',
    },
    (text) => text,
    'fail',
    { hasRetrievalContexts: false },
  );
  assert.equal(diagnostics, undefined);
});

test('回答暴露重复提问时兜底归入上下文泄露', () => {
  const parsed = parseAiReviewDiagnostics(
    {
      dimensions: {
        accuracy: 'pass',
        completeness: 'pass',
        rigor: 'pass',
        experience: 'pass',
      },
      primary_cause: 'none',
      causeGroup: 'none',
      subCause: 'none',
      shortcomings: [],
      suggestion: '',
    },
    (text) => text,
    'pass',
  );
  const guarded = applyContextLeakDiagnosticGuard(
    parsed,
    '这是同一问题的第 6 次核对，结论没有不同。顺带说一句，建议直接看列表页。',
  );
  assert.ok(guarded);
  assert.equal(guarded.causeGroup, 'prompt_context');
  assert.equal(guarded.subCause, 'context_leak');
  assert.equal(guarded.dimensions.experience, 'flaw');
  assert.ok(guarded.basis);
  assert.ok(guarded.suggestion);
});

test('Trace 旧归因缺二级子因时汇总标注旧版归因', () => {
  const quality = buildAiReviewQualityDiagnostics([
    {
      seq: 77,
      diagnostics: {
        dimensions: { ...dimensions('pass'), rigor: 'fail' },
        primary_cause: 'tool_selection',
        causeGroup: 'tool_api',
        evidence: 'trace',
        basis: '接口无累计电量字段',
        shortcomings: ['缺少累计电量'],
        suggestion: '补充聚合字段',
      },
    },
  ]);
  assert.ok(quality);
  const tool = quality.causeGroups.find(
    (group) => group.causeGroup === 'tool_api',
  );
  assert.ok(tool);
  assert.equal(tool.subCauses[0].label, '旧版归因');
  assert.equal(tool.subCauses[0].legacy, true);
});

test('批次质量汇总按一级聚合并按二级列出题号', () => {
  const quality = buildAiReviewQualityDiagnostics([
    {
      seq: 72,
      diagnostics: {
        dimensions: { ...dimensions('pass'), experience: 'flaw' },
        primary_cause: 'prompt_or_model',
        causeGroup: 'prompt_context',
        subCause: 'context_leak',
        basis: '回答暴露多轮上下文',
        shortcomings: ['暴露重复提问次数'],
        suggestion: '隔离多轮上下文',
      },
    },
    {
      seq: 77,
      diagnostics: {
        dimensions: { ...dimensions('pass'), rigor: 'fail' },
        primary_cause: 'tool_selection',
        causeGroup: 'tool_api',
        subCause: 'api_capability_gap',
        basis: '接口无累计电量字段',
        shortcomings: ['缺少累计电量'],
        suggestion: '补充聚合字段',
      },
    },
    {
      seq: 84,
      diagnostics: {
        dimensions: { ...dimensions('pass'), completeness: 'fail' },
        primary_cause: 'case_or_env',
        basis: '旧数据只有一级归因',
        shortcomings: ['旧数据缺二级归因'],
        suggestion: '重新复核',
      },
    },
  ]);
  assert.ok(quality);
  const tool = quality.causeGroups.find(
    (group) => group.causeGroup === 'tool_api',
  );
  assert.ok(tool);
  assert.equal(tool.count, 1);
  assert.equal(tool.subCauses[0].label, '接口缺字段/缺聚合能力');
  assert.deepEqual(tool.subCauses[0].seqs, [77]);
  const hardware = quality.causeGroups.find(
    (group) => group.causeGroup === 'data_hardware',
  );
  assert.ok(hardware);
  assert.equal(hardware.subCauses[0].label, '历史黑盒');
  assert.equal(hardware.subCauses[0].legacy, true);
});
