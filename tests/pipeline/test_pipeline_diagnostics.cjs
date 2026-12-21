const { test } = require('node:test');
const assert = require('node:assert/strict');
const { transformFileSync } = require('@swc/core');

require.extensions['.ts'] = (module, filename) => {
  const { code } = transformFileSync(filename, {
    jsc: { parser: { syntax: 'typescript' } },
    module: { type: 'commonjs' },
    sourceMaps: false,
  });
  module._compile(code, filename);
};

const {
  aggregateBatchPipelineHealth,
  deriveRunPipelineHealth,
  resolvePipelineTeamDisplay,
} = require('../../shared/pipeline-diagnostics.ts');

const dimensions = (status) => ({
  accuracy: status,
  completeness: status,
  rigor: status,
  experience: status,
});

const trace = (overrides = {}) => ({
  version: 1,
  evidence: 'trace',
  endpoint: '/agent/api/v1/chat/text',
  reasoningSummary: '',
  toolCalls: [],
  retrievalQueries: [],
  retrievalContexts: [],
  truncated: false,
  ...overrides,
});

const diagnostics = (overrides = {}) => ({
  dimensions: dimensions('pass'),
  primary_cause: 'none',
  causeGroup: 'none',
  subCause: 'none',
  shortcomings: [],
  suggestion: '',
  evidence: 'trace',
  ...overrides,
});

const run = (overrides = {}) => ({
  seq: 77,
  answer: '正常',
  durationMs: 1000,
  question: '目标节点当前状态？',
  caseMeta: { module: 'device', accessMode: 'readonly' },
  ...overrides,
});

test('整改卡团队展示名优先完整名称并去重', () => {
  assert.equal(
    resolvePipelineTeamDisplay('提示词与编排', '提示词与编排优化'),
    '提示词与编排优化',
  );
  assert.equal(
    resolvePipelineTeamDisplay('后端与工具接口', '后端与工具接口研发'),
    '后端与工具接口研发',
  );
  assert.equal(
    resolvePipelineTeamDisplay('平台数据与模型', '平台数据与模型调优'),
    '平台数据与模型调优',
  );
  assert.equal(
    resolvePipelineTeamDisplay('知识库与检索', '知识库与检索运营'),
    '知识库与检索运营',
  );
  assert.equal(
    resolvePipelineTeamDisplay('知识库与检索', '知识库与检索'),
    '知识库与检索',
  );
  assert.equal(
    resolvePipelineTeamDisplay('', '知识库与检索运营'),
    '知识库与检索运营',
  );
});

test('单条与批次整改卡都输出完整团队展示名', () => {
  const single = deriveRunPipelineHealth(run({ answer: '字'.repeat(400) }));
  assert.equal(single.actions[0]?.teamDisplayLabel, '提示词与编排优化');
  const batch = aggregateBatchPipelineHealth([
    run({ seq: 72, answer: '字'.repeat(400) }),
  ]);
  assert.equal(batch?.actions[0]?.teamDisplayLabel, '提示词与编排优化');
});

test('知识库四态严格按过程证据区分', () => {
  const hit = deriveRunPipelineHealth(
    run({
      trace: trace({
        retrievalContexts: [
          { chunkId: 'a', score: 0.82, fileName: '设备手册', section: '', page: 1, text: '' },
          { chunkId: 'b', score: 0.61, fileName: '运维手册', section: '', page: 2, text: '' },
        ],
      }),
    }),
  );
  assert.equal(hit.layers[1].status, '已命中');
  assert.match(hit.layers[1].metric, /召回 2 条 · 最高 0\.820/);

  const noNeed = deriveRunPipelineHealth(run({ trace: trace() }));
  assert.equal(noNeed.layers[1].status, '无需检索');

  const recallMiss = deriveRunPipelineHealth(
    run({
      diagnostics: diagnostics({
        dimensions: { ...dimensions('pass'), completeness: 'flaw' },
        primary_cause: 'retrieval_recall',
        causeGroup: 'knowledge_rag',
        subCause: 'rag_recall_miss',
        basis: '知识库未召回',
        shortcomings: ['检索未命中'],
        suggestion: '补充同义检索词',
      }),
      trace: trace(),
    }),
  );
  assert.equal(recallMiss.layers[1].status, '检索召回不足');

  const contentGap = deriveRunPipelineHealth(
    run({
      diagnostics: diagnostics({
        dimensions: { ...dimensions('pass'), completeness: 'flaw' },
        primary_cause: 'knowledge_content',
        causeGroup: 'knowledge_rag',
        subCause: 'kb_content_gap',
        basis: '文档缺失',
        shortcomings: ['缺少累计字段说明'],
        suggestion: '补充文档',
      }),
      trace: trace(),
    }),
  );
  assert.equal(contentGap.layers[1].status, '知识库缺漏');

  const blackbox = deriveRunPipelineHealth(
    run({ trace: trace({ evidence: 'blackbox' }) }),
  );
  assert.equal(blackbox.layers[1].status, '未采集过程');
  assert.equal(blackbox.layers[1].metric, '历史黑盒记录');
});

test('旧版四绿缺明细不混入故障计数，单独返回升级数', () => {
  const legacy = deriveRunPipelineHealth(
    run({
      diagnostics: diagnostics({
        primary_cause: 'case_or_env',
        causeGroup: undefined,
        subCause: undefined,
        evidence: 'blackbox',
      }),
      trace: trace({ evidence: 'blackbox' }),
    }),
  );
  assert.equal(legacy.legacyUpgradeRequired, true);
  assert.equal(legacy.overallStatus, 'legacy');
  assert.equal(legacy.actions.length, 0);

  const batch = aggregateBatchPipelineHealth([
    run({ seq: 77, diagnostics: legacyDiagnostics() }),
    run({ seq: 78, diagnostics: legacyDiagnostics() }),
    run({
      seq: 79,
      diagnostics: diagnostics({
        dimensions: { ...dimensions('pass'), completeness: 'flaw' },
        primary_cause: 'tool_selection',
        causeGroup: 'tool_api',
        subCause: 'api_capability_gap',
        basis: '接口缺累计字段',
        shortcomings: ['缺少累计字段'],
        suggestion: '补充累计接口',
      }),
    }),
  ]);
  assert.ok(batch);
  assert.equal(batch.reviewed, 3);
  assert.equal(batch.legacyUpgradeCount, 2);
  assert.equal(
    batch.actions.reduce((sum, item) => sum + item.count, 0),
    1,
  );
});

test('效率与内容异常按链路归并排序，Q77 同时出现偏长与缺字段', () => {
  const health = deriveRunPipelineHealth(
    run({
      seq: 77,
      answer: '字'.repeat(944),
      durationMs: 3000,
      caseMeta: { module: 'energy', accessMode: 'readonly' },
      trace: trace({
        toolCalls: [
          { name: 'get_single_device_status', status: 'completed', arguments: {}, metaData: {}, resultSummary: '' },
          { name: 'get_device_redis', status: 'completed', arguments: {}, metaData: {}, resultSummary: '' },
        ],
      }),
      diagnostics: diagnostics({
        dimensions: { ...dimensions('pass'), completeness: 'flaw' },
        primary_cause: 'tool_selection',
        causeGroup: 'tool_api',
        subCause: 'api_capability_gap',
        basis: '接口无累计电量字段',
        shortcomings: ['缺少累计电量字段'],
        suggestion: '补充目标节点累计用量与按日聚合能力',
      }),
    }),
  );
  assert.equal(health.layers[0].status, '偏长');
  assert.equal(health.layers[1].status, '无需检索');
  assert.equal(health.layers[2].status, '缺字段');
  assert.equal(health.actions.length, 2);
  assert.deepEqual(
    health.actions.map((item) => item.layer),
    ['prompt_output', 'tool_api'],
  );
  assert.match(health.layers[0].metric, /944 字（超 3\.1 倍）/);
  const promptAction = health.actions.find((item) => item.layer === 'prompt_output');
  const toolAction = health.actions.find((item) => item.layer === 'tool_api');
  assert.ok(promptAction);
  assert.ok(toolAction);
  assert.doesNotMatch(promptAction.evidence, /累计电量/);
  assert.match(promptAction.suggestion, /系统提示词/);
  assert.match(toolAction.evidence, /累计电量/);
});

test('全链路正常态没有整改卡，且不使用英文技术词', () => {
  const health = deriveRunPipelineHealth(
    run({
      answer: '当前为开启状态，档位 10%。',
      durationMs: 1200,
      trace: trace({
        toolCalls: [
          { name: 'get_single_device_status', status: 'completed', arguments: {}, metaData: {}, resultSummary: '' },
        ],
      }),
    }),
  );
  assert.equal(health.overallStatus, 'healthy');
  assert.equal(health.headline, '全链路正常');
  assert.equal(health.actions.length, 0);
  assert.equal(health.layers[0].status, '精简达标');
  assert.equal(health.layers[2].status, '正常');
  assert.equal(health.layers[3].status, '高效达标');
  const displayText = [
    ...health.layers.map((item) => `${item.status} ${item.metric}`),
    ...health.actions.map((item) => `${item.title} ${item.evidence} ${item.suggestion}`),
  ].join(' ');
  assert.doesNotMatch(
    displayText,
    /Trace|System Prompt|Prompt|completed|failed|running|\[sn\]/,
  );
});

function legacyDiagnostics() {
  return diagnostics({
    primary_cause: 'case_or_env',
    causeGroup: undefined,
    subCause: undefined,
    evidence: 'blackbox',
  });
}
