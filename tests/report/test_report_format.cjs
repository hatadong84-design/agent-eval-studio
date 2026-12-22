const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const { test } = require('node:test');
const { transformFileSync } = require('@swc/core');

const root = path.resolve(__dirname, '../..');
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function resolveShared(request, parent, isMain, options) {
  if (request === '@shared/efficiency-metrics') {
    return path.join(root, 'shared/efficiency-metrics.ts');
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
  judgeAccessModeByRule,
} = require('../../server/modules/test-bench/test-case-access-mode.ts');
const {
  aggregateEfficiencyIssues,
  deriveEfficiencyIssues,
} = require('../../shared/efficiency-metrics.ts');
const {
  buildReportHtml,
  countUniqueInlineScreenshots,
} = require('../../server/modules/test-bench/test-bench-report-template.ts');
const {
  deriveRunPipelineHealth,
} = require('../../shared/pipeline-diagnostics.ts');
const {
  AI_REVIEW_PRIMARY_CAUSE_LABELS,
  AI_REVIEW_PRIMARY_CAUSES,
} = require('../../shared/test-bench.interface.ts');
const {
  calculatePassRate,
  escapeHtml,
  formatAnswerHtml,
  formatDuration,
  formatRate,
  formatShanghaiTime,
  parseStoredSummary,
  renderTextWithSeqLinks,
  summarizeDurations,
  verdictPriority,
} = require('../../server/modules/test-bench/test-bench-report-format.ts');

const READONLY_CASES = [
  '2. 演示站点 2 号节点（DEMO-NODE-002）目前是开启还是关闭？当前档位是多少？',
  '3. 演示站点 3 号节点（DEMO-NODE-003）的运行模式是什么？有没有在执行定时计划？',
  '8. 应急演示区域整条线路的启停时间是几点？',
  '9. 演示站点今晚有多少个节点在运行？在线率是多少？',
  '11. 今天有没有未处理的告警、什么类型',
  '14. 设备 DEMO-NODE-002 最近的告警处理状态是什么？谁处理的？',
  '18. 演示站点 3 号节点（DEMO-NODE-003）昨天实际的启停时间分别是几点？',
  '19. 演示站点 3 号节点（DEMO-NODE-003）昨天的启停时间和计划时间相比有没有偏差？',
  '20. 演示站点过去一周的启停时间有没有异常？',
  '21. 演示站点 2 号节点（DEMO-NODE-002）过去 7 天的档位曲线是怎样的？有没有异常调整？',
  '23. 演示站点现在的调度策略是什么？是什么时候下发的？',
  '24. 目前全站有哪些区域在执行“夜间节能”策略？',
  '25. 演示站点 3 号节点（DEMO-NODE-003）为什么现在未开启？当前策略是什么？',
  '27. 今天天气阴，演示站点的启停时间会自动调整吗？',
];

const WRITE_CASES = [
  '请把演示站点 2 号节点档位调到 80%',
  '关闭 3 号节点',
  '下发“夜间节能”策略',
  '帮我重启网关',
  '为 DEMO-NODE-002 创建设备档案',
];

const makeLayers = (issue = false) => [
  {
    key: 'prompt_output',
    index: 1,
    label: '提示词与输出',
    status: issue ? '需修复' : '运行正常',
    tone: issue ? 'risk' : 'pass',
    metric: '612 字',
    issue,
  },
  {
    key: 'knowledge_rag',
    index: 2,
    label: '知识库与检索',
    status: '无需检索',
    tone: 'muted',
    metric: '实时查询',
    issue: false,
  },
  {
    key: 'tool_api',
    index: 3,
    label: '工具调度与接口',
    status: issue ? '返回空结果' : '运行正常',
    tone: issue ? 'warn' : 'pass',
    metric: '—',
    issue,
  },
  {
    key: 'data_efficiency',
    index: 4,
    label: '底层数据与效率',
    status: issue ? '响应偏慢' : '运行正常',
    tone: issue ? 'warn' : 'pass',
    metric: '18.2s',
    issue,
  },
];

const makeRow = (seq, overrides = {}) => ({
  seq,
  content: `Q${seq} 查询设备状态`,
  answer: '设备在线，当前亮度 80%。',
  accessModeLabel: '只读',
  moduleLabel: '设备管理',
  category: '设备管理',
  riskLevel: 'Q',
  statusLabel: '已完成',
  evidenceLabel: '无',
  readbackLabel: '未回读',
  factStatus: '',
  factLabel: '未对账',
  factReason: '',
  manualReason: '',
  autoRule: 'R09',
  autoReason: '',
  durationSec: 18.2,
  artifactCount: 0,
  verdict: 'pass',
  verdictLabel: '通过',
  aiReview: null,
  screenshots: [],
  screenshotNotice: '',
  searchText: `Q${seq} 设备管理 查询设备状态 设备在线`,
  priority: 4,
  hasState: false,
  answerChars: 12,
  pipelineLayers: makeLayers(),
  actions: [],
  efficiencyTags: [],
  ...overrides,
});

const makePipelineHealth = () => ({
  reviewed: 4,
  layers: [
    {
      key: 'prompt_output',
      index: 1,
      label: '提示词与输出',
      team: 'prompt_orchestration',
      teamLabel: '提示词与编排',
      status: '2 题需优化',
      tone: 'warn',
      bigNumber: '2/4',
      unit: '偏长或冗余',
      secondary: '平均 612 字 · 冗余 2 条',
      issueCount: 2,
      issueSeqs: [11, 12],
      total: 4,
      healthyRatio: 0.5,
    },
    {
      key: 'knowledge_rag',
      index: 2,
      label: '知识库与检索',
      team: 'knowledge_ops',
      teamLabel: '知识库与检索',
      status: '缺漏 1 题',
      tone: 'warn',
      bigNumber: '1',
      unit: '条命中检索',
      secondary: '召回均分 0.820 · 缺漏 1 题',
      issueCount: 1,
      issueSeqs: [12],
      total: 4,
      healthyRatio: 0.75,
    },
    {
      key: 'tool_api',
      index: 3,
      label: '工具调度与接口',
      team: 'tool_backend',
      teamLabel: '后端与工具接口',
      status: '调用正常',
      tone: 'pass',
      bigNumber: '2.4',
      unit: '次/题',
      secondary: '缺能力 0 题 · 调用偏多 0 题',
      issueCount: 0,
      issueSeqs: [],
      total: 4,
      healthyRatio: 1,
    },
    {
      key: 'data_efficiency',
      index: 4,
      label: '底层数据与效率',
      team: 'data_model',
      teamLabel: '平台数据与模型',
      status: '1 题异常',
      tone: 'warn',
      bigNumber: '13.8',
      unit: 's 中位',
      secondary: 'P90 27.1s · 达标 3/4 · 数据异常 1 题',
      issueCount: 1,
      issueSeqs: [11],
      total: 4,
      healthyRatio: 0.75,
    },
  ],
  actions: [
    {
      key: 'prompt_orchestration:prompt_output:回答偏长',
      team: 'prompt_orchestration',
      teamLabel: '提示词与编排',
      teamActionLabel: '提示词与编排优化',
      layer: 'prompt_output',
      layerLabel: '提示词与输出',
      title: '回答偏长且附带编号菜单',
      count: 10,
      seqs: [72, 73, 74, 75, 76, 77, 78, 79, 80, 81],
      suggestion: '先给结论再按需补充，删掉末尾编号选项菜单',
      priority: 'P0',
    },
    {
      key: 'data_model:data_efficiency:设备回读缺失',
      team: 'data_model',
      teamLabel: '平台数据与模型',
      teamActionLabel: '平台数据与模型调优',
      layer: 'data_efficiency',
      layerLabel: '底层数据与效率',
      title: '设备回读遥测缺失',
      count: 1,
      seqs: [11],
      suggestion: '补齐演示站点设备遥测与状态采集链路',
      priority: 'P2',
    },
    {
      key: 'tool_backend:tool_api:工具调用偏多',
      team: 'tool_backend',
      teamLabel: '后端与工具接口',
      teamActionLabel: '后端与工具接口研发',
      layer: 'tool_api',
      layerLabel: '工具调度与接口',
      title: '工具调用偏多',
      count: 13,
      seqs: [72, 73, 74, 75, 76, 77, 78, 79, 80, 81],
      suggestion: '合并可并行的设备状态读取接口',
      priority: 'P1',
    },
  ],
  legacyUpgradeCount: 2,
});

const makeInput = (overrides = {}) => ({
  batchId: '367a5871-15ce-46cf-a9d5-92714cf907b9',
  batchLabel: '演示站点回归批次-2',
  modelBadge: 'eval-balanced · 轻量',
  scopeLabel: '按用例批次',
  accessBadge: '仅只读',
  total: 2,
  completed: 2,
  failed: 0,
  aLevelCount: 0,
  writeCount: 0,
  generatedAt: '2026-12-08 16:00:00 (UTC+8)',
  kpi: {
    pass: 1,
    fail: 1,
    review: 0,
    unsupported: 0,
    notApplicable: 0,
    notJudged: 0,
    rate: 50,
    effectiveTotal: 2,
  },
  durations: {
    average: 18.2,
    median: 18.2,
    p95: 18.2,
    slowest: 18.2,
    slowestSeq: 11,
  },
  evidence: {
    answer: 2,
    screenshot: 0,
    inlineScreenshot: 0,
    state: 0,
    readback: 0,
  },
  rows: [
    makeRow(11),
    makeRow(12, {
      content: 'Q12 查询设备状态',
      verdict: 'fail',
      verdictLabel: '未通过',
      priority: 0,
      autoReason: '失败原因：设备未建档',
      aiReview: {
        verdict: 'fail',
        verdictLabel: '未通过',
        agreementLabel: '与规则一致',
        confidenceLabel: '高',
        reason: '设备未建档，无法完成查询',
        quote: '设备不存在',
        hasDiff: false,
      },
      actions: [
        {
          priority: 'P0',
          title: '设备未建档',
          layer: 'prompt_output',
          layerLabel: '提示词与输出',
          evidence: '回答表示设备不存在。',
          suggestion: '补齐设备档案后回归验证。',
          seqs: [12],
        },
      ],
      efficiencyTags: [{ label: '核心缺陷', tone: 'fail' }],
    }),
  ],
  aiSummary: {
    summary: '本批通过率 50%。',
    highlights: ['本批共 2 条用例，1 条通过。'],
    topIssues: ['Q12 设备未建档。'],
    suggestions: ['补齐设备档案后回归。'],
    fallback: false,
  },
  qualityDiagnostics: null,
  efficiency: {
    reviewed: 2,
    medianDurationMs: 18200,
    p90DurationMs: 20000,
    speedPassCount: 1,
    speedPassRate: 50,
    avgCharCount: 612,
    medianCharCount: 600,
    concisePassCount: 1,
    concisePassRate: 50,
    bloatCount: 0,
    bloatSeqs: [],
    traceRunCount: 2,
    avgToolCalls: 2.4,
  },
  efficiencyIssues: [],
  pipelineHealth: null,
  inlineImageNotice: '',
  previous: null,
  ...overrides,
});

test('只读查询不会被开启/调整/处理等名词误判为写入', () => {
  for (const content of READONLY_CASES) {
    assert.equal(
      judgeAccessModeByRule(content)?.accessMode,
      'readonly',
      content,
    );
  }
});

test('明确写操作指令仍判为写入', () => {
  for (const content of WRITE_CASES) {
    assert.equal(judgeAccessModeByRule(content)?.accessMode, 'write', content);
  }
});

test('生成时间固定为东八区格式', () => {
  assert.equal(
    formatShanghaiTime('2026-12-08T07:45:00.087Z'),
    '2026-12-08 15:45:00 (UTC+8)',
  );
  assert.equal(formatShanghaiTime('not-a-date'), '—');
});

test('同口径通过率使用 pass/(pass+fail)，零样本不除零', () => {
  assert.equal(calculatePassRate(17, 5), 77.3);
  assert.equal(calculatePassRate(0, 5), 0);
  assert.equal(calculatePassRate(0, 0), null);
  assert.equal(formatRate(77.3), '77.3%');
  assert.equal(formatRate(null), '—');
});

test('耗时汇总包含均值、中位数、P95 与最慢序号', () => {
  const summary = summarizeDurations([
    { seq: 1, seconds: 10 },
    { seq: 2, seconds: 20 },
    { seq: 3, seconds: 30 },
  ]);
  assert.equal(summary?.average, 20);
  assert.equal(summary?.median, 20);
  assert.equal(summary?.p95, 30);
  assert.equal(summary?.slowest, 30);
  assert.equal(summary?.slowestSeq, 3);
  assert.equal(formatDuration(20.05), '20.1s');
});

test('所有报告文本先转义，再允许受控制表/小节排版', () => {
  const escaped = escapeHtml(`<script>alert("x")</script> & '`);
  assert.match(escaped, /&lt;script&gt;/);
  assert.doesNotMatch(escaped, /<script>/);
  const html = formatAnswerHtml(
    '<script>alert(1)</script>\n项目\t实测值\n一、结论\n- 正常',
  );
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /<table class="answer-table">/);
  assert.match(html, /<h4 class="answer-subhead">一、结论<\/h4>/);
});

test('AI 总结引用支持 Q 编号、序号和用例写法并统一显示 Q 编号', () => {
  const html = renderTextWithSeqLinks(
    '序号82、85 需要复核；用例86、90 也需核对；Q11 和 Q12',
  );
  assert.match(html, /href="#case-82"/);
  assert.match(html, /href="#case-85"/);
  assert.match(html, /href="#case-86"/);
  assert.match(html, /href="#case-90"/);
  assert.match(html, /href="#case-11"/);
  assert.match(html, /href="#case-12"/);
  assert.match(html, /data-open-seq="82"/);
  assert.match(html, />Q82</);
  assert.match(html, />Q11</);
  assert.match(html, /class="case-ref"/);
});

test('报告模板对恶意用例、回答和 AI 理由完整转义', () => {
  const html = buildReportHtml(
    makeInput({
      total: 1,
      completed: 1,
      kpi: {
        pass: 0,
        fail: 1,
        review: 0,
        unsupported: 0,
        notApplicable: 0,
        notJudged: 0,
        rate: 0,
        effectiveTotal: 1,
      },
      rows: [
        makeRow(82, {
          content: '<script>alert(1)</script>',
          answer: '<img onerror=alert(2)>',
          searchText: 'Q82 <script>alert(1)</script>',
          aiReview: {
            verdict: 'fail',
            verdictLabel: '未通过',
            agreementLabel: '与规则分歧',
            confidenceLabel: '高',
            reason: '<script>alert(3)</script>',
            quote: '<img onerror=alert(4)>',
            hasDiff: true,
          },
        }),
      ],
      aiSummary: {
        summary: '序号82 需要复核',
        highlights: ['<img onerror=alert(5)>'],
        topIssues: [],
        suggestions: [],
        fallback: false,
      },
    }),
  );
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>alert/);
  assert.doesNotMatch(html, /<img onerror/);
  assert.match(html, /href="#case-82"/);
  assert.match(html, /<title>演示站点回归批次-2 · 智能体实测报告<\/title>/);
  assert.match(html, /<h1 class="hero-title">演示站点回归批次-2<\/h1>/);
  assert.match(html, /data-open-seq="82"/);
});

test('外发报告对 12-18 位设备号脱敏且保留可读文案', () => {
  const sampleSn = '900000000000001';
  const html = buildReportHtml(
    makeInput({
      rows: [
        makeRow(82, {
          content: `设备 ${sampleSn} 当前档位是多少？`,
          answer: `设备 ${sampleSn} 在线，档位 80%。`,
          searchText: `Q82 ${sampleSn} 设备管理`,
          aiReview: {
            verdict: 'pass',
            verdictLabel: '通过',
            agreementLabel: '与规则一致',
            confidenceLabel: '高',
            reason: `设备 ${sampleSn} 回答正确`,
            quote: `${sampleSn} 在线`,
            hasDiff: false,
          },
        }),
      ],
      total: 1,
      completed: 1,
    }),
  );
  assert.doesNotMatch(html, new RegExp(sampleSn));
  assert.match(html, /设备号已脱敏/);
  assert.match(html, /当前档位是多少/);
  assert.match(html, /档位 80%/);
});

test('报告固定为四段信息架构与四项核心指标', () => {
  const html = buildReportHtml(makeInput());
  assert.match(html, /<div class="page">/);
  assert.match(html, /<header class="card">/);
  assert.equal((html.match(/class="kpi-item"/g) || []).length, 4);
  assert.equal((html.match(/class="card section"/g) || []).length, 3);
  assert.match(html, /智能体全链路健康度/);
  assert.match(html, /分区域整改清单/);
  assert.match(html, /实测明细（2 条）/);
  assert.match(html, /class="anomaly-strip"/);
  assert.match(html, /class="exec-box"/);
  assert.doesNotMatch(html, /metric-line/);
  assert.doesNotMatch(html, /summary-card/);
  assert.doesNotMatch(html, /#8b7aa8/);
  assert.doesNotMatch(html, /#6d28d9/);
  assert.doesNotMatch(html, /border-left:\s*2px/);
});

test('报告主表固定为 6 列，详情由居中弹窗承载', () => {
  const html = buildReportHtml(makeInput());
  assert.match(html, /<th class="col-seq">题号<\/th>/);
  assert.match(html, /<th class="col-q">实测问题与场景<\/th>/);
  assert.match(html, /<th class="col-verdict">判定结果<\/th>/);
  assert.match(html, /<th class="col-diag">核心诊断与效率标签<\/th>/);
  assert.match(html, /<th class="col-metrics">耗时 \/ 篇幅<\/th>/);
  assert.match(html, /<th class="col-act no-print">详情<\/th>/);
  assert.match(html, /id="case-modal-12"/);
  assert.match(html, /class="m-pipeline"/);
  assert.match(html, /class="answer-box is-clamped"/);
  assert.match(html, /class="modal-backdrop"/);
  assert.doesNotMatch(html, /aria-controls="detail-/);
});

test('异常直达条拆清未通过与客观不支持并可直接打开弹窗', () => {
  const html = buildReportHtml(
    makeInput({
      rows: [
        makeRow(11, { verdict: 'pass', verdictLabel: '通过' }),
        makeRow(12, {
          verdict: 'fail',
          verdictLabel: '未通过',
          autoReason: '失败原因：设备未建档',
        }),
        makeRow(13, {
          verdict: 'unsupported',
          verdictLabel: '客观不支持',
          aiReview: {
            verdict: 'unsupported',
            verdictLabel: '客观不支持',
            agreementLabel: '规则判定缺失',
            confidenceLabel: '中',
            reason: '平台缺少累计时长字段',
            quote: '',
            hasDiff: false,
          },
        }),
      ],
      total: 3,
      kpi: {
        pass: 1,
        fail: 1,
        review: 0,
        unsupported: 1,
        notApplicable: 0,
        notJudged: 0,
        rate: 50,
        effectiveTotal: 2,
      },
    }),
  );
  assert.match(html, /未通过 · 需修复 \(1\)/);
  assert.match(html, /客观不支持 · 边界 \(1\)/);
  assert.match(html, /class="anomaly-chip is-fail" data-open-seq="12"/);
  assert.match(html, /class="anomaly-chip" data-open-seq="13"/);
  assert.match(html, /设备未建档/);
  assert.match(html, /平台缺少累计时长字段/);
});

test('四层健康度与分区域整改使用中性卡片和题号直达', () => {
  const html = buildReportHtml(
    makeInput({ pipelineHealth: makePipelineHealth() }),
  );
  assert.match(html, /基于 4 条执行记录/);
  assert.equal((html.match(/class="layer-card"/g) || []).length, 4);
  assert.match(html, /提示词与输出/);
  assert.match(html, /知识库与检索/);
  assert.match(html, /工具调度与接口/);
  assert.match(html, /底层数据与效率/);
  assert.match(html, /2\/4/);
  assert.match(html, /13\.8/);
  assert.match(html, /width:50%/);
  assert.match(html, /width:75%/);
  assert.match(html, /另有 2 条旧版复核记录/);
  assert.match(html, /class="area-grid"/);
  assert.equal((html.match(/class="area-col"/g) || []).length, 3);
  assert.match(html, /提示词与输出/);
  assert.match(html, /工具与接口/);
  assert.match(html, /平台数据与模型/);
  assert.match(html, /class="prio p0">P0/);
  assert.match(html, /class="seq-btn/);
  assert.match(html, /data-open-seq="72"/);
  assert.match(html, /等 10 题/);
  assert.doesNotMatch(html, /分团队/);
  assert.doesNotMatch(html, /border-left/);
});

test('无全链路采证时仍保留四段结构并显示空态', () => {
  const html = buildReportHtml(makeInput({ pipelineHealth: null }));
  assert.match(html, /智能体全链路健康度/);
  assert.match(html, /本批暂无全链路采证数据/);
  assert.match(html, /分区域整改清单/);
  assert.match(html, /本区域暂无整改项/);
  assert.match(html, /<h1 class="hero-title">演示站点回归批次-2<\/h1>/);
});

test('筛选工具栏、弹窗交互与打印样式齐备', () => {
  const html = buildReportHtml(makeInput());
  assert.match(html, /id="verdict-tabs"/);
  assert.match(html, /data-verdict="fail"/);
  assert.match(html, /data-verdict="unsupported"/);
  assert.match(html, /id="scene-select"/);
  assert.match(html, /id="search-input"/);
  assert.match(html, /id="filter-bar"/);
  assert.match(html, /id="modal-backdrop"/);
  assert.match(html, /id="lightbox"/);
  assert.match(html, /btn-answer-toggle|js-answer-toggle/);
  assert.match(html, /@media print/);
  assert.match(html, /\.ai-full\[hidden\] \{ display: block !important; \}/);
  assert.match(html, /\.col-act \{ display: none; \}/);
  assert.match(html, /@media \(max-width: 960px\)/);
  assert.match(html, /@media \(max-width: 720px\)/);
  assert.match(html, /grid-template-columns: repeat\(4, minmax\(0, 1fr\)\)/);
  assert.match(html, /grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/);
});

test('报告内联脚本语法有效', () => {
  const html = buildReportHtml(makeInput());
  const scripts = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g));
  assert.ok(scripts.length > 0);
  scripts.forEach((match) => {
    assert.doesNotThrow(() => new Function(match[1]));
  });
});

test('判定胶囊与健康卡支持选中悬起、叠加筛选和空态清除', () => {
  const html = buildReportHtml(
    makeInput({ pipelineHealth: makePipelineHealth() }),
  );
  assert.match(
    html,
    /class="dist-btn is-pass" data-jump-filter="pass" aria-pressed="false"/,
  );
  assert.match(
    html,
    /class="dist-btn is-fail" data-jump-filter="fail" aria-pressed="false"/,
  );
  assert.match(
    html,
    /class="dist-btn is-unsupported" data-jump-filter="unsupported" aria-pressed="false"/,
  );
  assert.match(html, /id="btn-clear-empty"/);
  assert.match(html, /\.dist-btn\.is-active,[\s\S]*?transform: translateY\(-4px\);/);
  assert.match(
    html,
    /\.layer-card\.is-active \{[^}]*border-color: var\(--brand\);[^}]*transform: translateY\(-4px\);/,
  );
  assert.match(html, /\.kpi-grid \{[^}]*overflow: visible;/);
  assert.match(html, /\.pipeline-grid \{[^}]*overflow: visible;/);
  assert.match(html, /function syncDistButtons\(\)/);
  assert.match(html, /if \(state\.verdict === next\)/);
  assert.match(html, /if \(state\.layer\) scrollToCases\(\);/);
  assert.match(html, /id="btn-clear-filters"/);
  assert.match(html, /getElementById\('btn-clear-empty'\)/);
  assert.match(html, /prefers-reduced-motion/);
});

test('报告包含环比与 AI 总结三栏，且不引用外部资源', () => {
  const html = buildReportHtml(
    makeInput({
      previous: { previousRate: 100, rateDelta: -50 },
    }),
  );
  assert.match(html, /较上批 100% 下降 50.0%/);
  assert.match(html, /关键结论/);
  assert.match(html, /主要问题/);
  assert.match(html, /优化建议/);
  assert.match(html, /id="btn-ai-toggle"/);
  assert.doesNotMatch(html, /https?:\/\//);
  assert.doesNotMatch(html, /<link/);
  assert.doesNotMatch(html, /@import/);
});

test('报告正文、详情与打印内容不展开 Trace 原文', () => {
  const html = buildReportHtml({
    ...makeInput(),
    metrics: {
      trace: {
        evidence: 'trace',
        toolCalls: [
          {
            name: 'query_device',
            arguments: { llm_prompt: 'SECRET-PROMPT' },
            resultSummary: 'TRACE-RAW-RESULT',
          },
        ],
        retrievalQueries: [{ query: 'TRACE-RAW-QUERY' }],
        retrievalContexts: [{ fileName: 'TRACE-RAW-FILE', text: 'TRACE-RAW-TEXT' }],
      },
    },
    traceEvidence: [{ resultSummary: 'TRACE-RAW-RESULT' }],
  });
  assert.doesNotMatch(html, /llm_prompt/);
  assert.doesNotMatch(html, /SECRET-PROMPT/);
  assert.doesNotMatch(html, /TRACE-RAW/);
  assert.doesNotMatch(html, /查看执行 Trace/);
  assert.doesNotMatch(html, /召回片段/);
});

test('健康度看板 960px 断点折为两列，整改清单折为单列', () => {
  const html = buildReportHtml(
    makeInput({ pipelineHealth: makePipelineHealth() }),
  );
  assert.match(
    html,
    /\.pipeline-grid \{[^}]*grid-template-columns: repeat\(4, minmax\(0, 1fr\)\);/,
  );
  assert.match(
    html,
    /@media \(max-width: 960px\) \{\s*\.kpi-grid, \.pipeline-grid \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); \}/,
  );
  assert.match(
    html,
    /\.area-grid, \.ai-full-grid \{ grid-template-columns: 1fr; \}/,
  );
});

test('效率派生问题输出量化依据与四类改法', () => {
  const issues = deriveEfficiencyIssues({
    tier: 'simple',
    durationMs: 15200,
    speedOk: false,
    charCount: 680,
    conciseOk: false,
    toolCallCount: 5,
    bloatFlags: ['numbered_menu', 'context_repeat'],
    hasTrace: true,
    seq: 72,
  });
  assert.deepEqual(
    issues.map((item) => item.subCause),
    ['answer_too_long', 'redundant_template', 'slow_excessive_tools'],
  );
  assert.match(issues[0].evidence, /简单问题回复 680 字/);
  assert.match(issues[0].evidence, /5\.7 倍/);
  assert.match(issues[1].evidence, /编号菜单/);
  assert.match(issues[2].evidence, /15\.2s/);
  assert.match(issues[2].evidence, /5 次工具/);
  assert.match(issues[0].suggestion, /先给结论再按需补充/);

  const slowOnly = deriveEfficiencyIssues({
    tier: 'simple',
    durationMs: 8000,
    speedOk: false,
    charCount: 100,
    conciseOk: true,
    toolCallCount: 2,
    bloatFlags: [],
    hasTrace: true,
    seq: 73,
  });
  assert.deepEqual(
    slowOnly.map((item) => item.subCause),
    ['slow_response'],
  );
  assert.match(slowOnly[0].suggestion, /更低推理强度/);
});

test('批次效率问题按命中条数倒序聚合且题号去重', () => {
  const base = {
    tier: 'simple',
    durationMs: 12000,
    speedOk: false,
    charCount: 700,
    conciseOk: false,
    toolCallCount: 1,
    bloatFlags: ['numbered_menu'],
    hasTrace: true,
  };
  const groups = aggregateEfficiencyIssues([
    { ...base, seq: 72 },
    { ...base, seq: 73 },
    {
      ...base,
      seq: 74,
      charCount: 130,
      conciseOk: false,
      durationMs: 4000,
      speedOk: true,
      bloatFlags: [],
    },
  ]);
  assert.equal(groups[0].subCause, 'answer_too_long');
  assert.equal(groups[0].count, 3);
  assert.deepEqual(groups[0].seqs, [72, 73, 74]);
  assert.equal(
    groups.find((item) => item.subCause === 'redundant_template').count,
    2,
  );
});

test('7 类责任归因标签在共享契约中可用', () => {
  assert.deepEqual([...AI_REVIEW_PRIMARY_CAUSES], [
    'none',
    'retrieval_recall',
    'knowledge_content',
    'tool_selection',
    'tool_execution',
    'platform_data',
    'prompt_or_model',
    'case_or_env',
  ]);
  assert.equal(AI_REVIEW_PRIMARY_CAUSE_LABELS.retrieval_recall, '知识库召回');
  assert.equal(AI_REVIEW_PRIMARY_CAUSE_LABELS.knowledge_content, '知识库内容');
  assert.equal(AI_REVIEW_PRIMARY_CAUSE_LABELS.tool_selection, '工具选择');
  assert.equal(AI_REVIEW_PRIMARY_CAUSE_LABELS.tool_execution, '工具执行');
  assert.equal(AI_REVIEW_PRIMARY_CAUSE_LABELS.platform_data, '平台数据');
  assert.equal(AI_REVIEW_PRIMARY_CAUSE_LABELS.prompt_or_model, '提示词与模型');
  assert.equal(AI_REVIEW_PRIMARY_CAUSE_LABELS.case_or_env, '硬件与用例');
});

test('已存 AI 总结可拆回结论/问题/建议，异常排序符合口径', () => {
  const parsed = parseStoredSummary(
    '本批通过率 77.3%\n要点：完成全部\n主要问题：设备缺失\n优化建议：补档案',
  );
  assert.equal(parsed.summary, '本批通过率 77.3%');
  assert.deepEqual(parsed.highlights, ['完成全部']);
  assert.deepEqual(parsed.topIssues, ['设备缺失']);
  assert.deepEqual(parsed.suggestions, ['补档案']);
  assert.equal(verdictPriority('fail', true), 0);
  assert.equal(verdictPriority('review', false), 1);
  assert.equal(verdictPriority('unsupported', false), 2);
  assert.equal(verdictPriority('pass', true), 3);
  assert.equal(verdictPriority('pass', false), 4);
});

test('回答 HTML 清洗 Markdown 粗体且不残留星号', () => {
  const html = formatAnswerHtml(
    '**单位功率密度（LPD，单位 W/m²）**\nEnglish **bold**',
  );
  assert.match(
    html,
    /<strong>单位功率密度（LPD，单位 W\/m²）<\/strong>/,
  );
  assert.match(html, /<strong>bold<\/strong>/);
  assert.doesNotMatch(html, /\*\*/);
});

test('内嵌实拍按 dataUrl 去重计数', () => {
  const rows = [
    makeRow(1, {
      screenshots: [{ label: 'a', dataUrl: 'data:image/png;base64,AAA' }],
    }),
    makeRow(2, {
      screenshots: [
        { label: 'a', dataUrl: 'data:image/png;base64,AAA' },
        { label: 'b', dataUrl: 'data:image/png;base64,BBB' },
      ],
    }),
  ];
  assert.equal(countUniqueInlineScreenshots(rows), 2);
});

test('报告头部只展示回答数与真实内嵌实拍数', () => {
  const html = buildReportHtml(
    makeInput({
      evidence: {
        answer: 2,
        screenshot: 17,
        inlineScreenshot: 2,
        state: 0,
        readback: 0,
      },
    }),
  );
  assert.match(html, /2 回答 · 内嵌 2 张实拍/);
  assert.doesNotMatch(html, /17 张异常实拍/);
  const zero = buildReportHtml(
    makeInput({
      evidence: {
        answer: 2,
        screenshot: 17,
        inlineScreenshot: 0,
        state: 0,
        readback: 0,
      },
    }),
  );
  assert.match(zero, /2 回答/);
  assert.doesNotMatch(zero, /内嵌 0 张/);
});

test('知识库命中但未异常的用例也进入 rag 筛选', () => {
  const hitLayers = makeLayers().map((layer) =>
    layer.key === 'knowledge_rag'
      ? {
          ...layer,
          status: '已命中',
          tone: 'info',
          metric: '召回 2 条 · 最高 0.820',
          issue: false,
        }
      : layer,
  );
  const html = buildReportHtml(
    makeInput({ rows: [makeRow(111, { pipelineLayers: hitLayers })] }),
  );
  assert.match(html, /data-layer="rag"/);
});

test('多轮工具拖慢时第4层耗时使用真实阈值', () => {
  const trace = {
    evidence: 'trace',
    toolCalls: Array.from({ length: 5 }, (_, index) => ({
      name: `tool-${index}`,
      resultSummary: 'ok',
    })),
    retrievalContexts: [],
  };
  const efficiency = {
    tier: 'complex',
    durationMs: 17700,
    speedOk: false,
    charCount: 300,
    conciseOk: true,
    toolCallCount: 5,
    bloatFlags: [],
    hasTrace: true,
    seq: 111,
  };
  const health = deriveRunPipelineHealth({
    seq: 111,
    answer: '设备运行正常。',
    durationMs: 17700,
    question: '请综合分析设备运行情况。',
    caseMeta: { module: 'knowledge', accessMode: 'readonly' },
    efficiency,
    trace,
    diagnostics: null,
  });
  const dataLayer = health.layers.find(
    (layer) => layer.key === 'data_efficiency',
  );
  assert.ok(dataLayer);
  assert.match(dataLayer.metric, /17\.7s（>12s）/);
  assert.doesNotMatch(dataLayer.metric, /≤12s/);
  assert.equal(dataLayer.status, '多轮调用拖慢');
  assert.equal(dataLayer.issue, false);
});

test('AI 总结顶部概览使用当前实测计数并标注旧快照', () => {
  const diffReview = {
    verdict: 'pass',
    verdictLabel: '通过',
    agreementLabel: '与规则分歧',
    confidenceLabel: '高',
    reason: '规则与 AI 分歧',
    quote: '',
    hasDiff: true,
  };
  const html = buildReportHtml(
    makeInput({
      total: 16,
      completed: 16,
      kpi: {
        pass: 14,
        fail: 0,
        review: 0,
        unsupported: 2,
        notApplicable: 0,
        notJudged: 0,
        rate: 100,
        effectiveTotal: 14,
      },
      rows: [
        makeRow(1, { aiReview: diffReview }),
        makeRow(2, { aiReview: diffReview }),
        makeRow(3, { aiReview: diffReview }),
      ],
      aiSummary: {
        summary: '本批通过13条，1条不支持，2处分歧',
        highlights: [],
        topIssues: [],
        suggestions: [],
        fallback: true,
      },
    }),
  );
  assert.match(
    html,
    /当前实测：<strong class="num">14<\/strong> 通过 · <strong class="num">2<\/strong> 不支持 · <strong class="num">3<\/strong> 分歧/,
  );
  assert.match(html, /缓存总结计数已过期，以当前实测为准/);
});

test('缺少 layer.index 时不渲染 undefined.，且无 AI 复核时按钮显示查看规则自动汇总', () => {
  const layersWithoutIndex = makeLayers().map(({ index: _omit, ...rest }) => rest);
  const html = buildReportHtml(
    makeInput({
      rows: [
        makeRow(11, { aiReview: null, pipelineLayers: layersWithoutIndex }),
        makeRow(12, { aiReview: null, pipelineLayers: layersWithoutIndex }),
      ],
    }),
  );
  assert.equal(html.includes('undefined.'), false);
  assert.match(html, /1\. 提示词与输出/);
  assert.match(html, /2\. 知识库与检索/);
  assert.match(html, /3\. 工具调度与接口/);
  assert.match(html, /4\. 底层数据与效率/);
  assert.match(html, /查看规则自动汇总/);
  assert.doesNotMatch(html, /<span>完整 AI 总结<\/span>/);
});
