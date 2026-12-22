import type {
  AiReviewQualityDiagnostics,
  TestEfficiencySummary,
  TestVerdict,
} from '@shared/api.interface';
import type { EfficiencyIssueGroup } from '@shared/efficiency-metrics';
import type {
  BatchPipelineActionGroup,
  BatchPipelineHealth,
  BatchPipelineLayerSummary,
} from '@shared/pipeline-diagnostics';
import {
  escapeHtml,
  formatAnswerHtml,
  formatDuration,
  formatRate,
  renderTextWithSeqLinks,
} from './test-bench-report-format';

export interface ReportScreenshotView {
  label: string;
  dataUrl: string;
}

export interface ReportAiReviewView {
  verdict: TestVerdict;
  verdictLabel: string;
  agreementLabel: string;
  confidenceLabel: string;
  reason: string;
  quote: string;
  hasDiff: boolean;
}

export interface ReportPipelineNodeView {
  key: string;
  index: number;
  label: string;
  status: string;
  tone: string;
  metric: string;
  issue: boolean;
}

export interface ReportActionView {
  priority: string;
  title: string;
  layer: string;
  layerLabel: string;
  evidence: string;
  suggestion: string;
  seqs: number[];
}

export interface ReportTagView {
  label: string;
  tone: 'fail' | 'warn' | 'neutral';
}

export interface ReportRowView {
  seq: number;
  content: string;
  answer: string;
  accessModeLabel: string;
  moduleLabel: string;
  category: string;
  riskLevel: string;
  statusLabel: string;
  evidenceLabel: string;
  readbackLabel: string;
  factStatus: string;
  factLabel: string;
  factReason: string;
  manualReason: string;
  autoRule: string;
  autoReason: string;
  durationSec: number;
  artifactCount: number;
  verdict: TestVerdict;
  verdictLabel: string;
  aiReview: ReportAiReviewView | null;
  screenshots: ReportScreenshotView[];
  screenshotNotice: string;
  searchText: string;
  priority: number;
  hasState: boolean;
  answerChars?: number;
  pipelineLayers?: ReportPipelineNodeView[];
  actions?: ReportActionView[];
  efficiencyTags?: ReportTagView[];
}

export interface ReportAiSummaryView {
  summary: string;
  highlights: string[];
  topIssues: string[];
  suggestions: string[];
  fallback: boolean;
}

export interface ReportKpiView {
  pass: number;
  fail: number;
  review: number;
  unsupported: number;
  notApplicable: number;
  notJudged: number;
  rate: number | null;
  effectiveTotal: number;
}

export interface ReportEvidenceView {
  answer: number;
  screenshot: number;
  inlineScreenshot: number;
  state: number;
  readback: number;
}

export const countUniqueInlineScreenshots = (
  rows: ReportRowView[],
): number =>
  new Set(
    rows.flatMap((row) => row.screenshots.map((shot) => shot.dataUrl)),
  ).size;

export interface ReportDurationView {
  average: number;
  median: number;
  p95: number;
  slowest: number;
  slowestSeq: number;
}

export interface ReportComparisonView {
  previousRate: number | null;
  rateDelta: number | null;
}

export interface ReportTemplateInput {
  batchId: string;
  batchLabel: string;
  modelBadge: string;
  scopeLabel: string;
  accessBadge: string;
  total: number;
  completed: number;
  failed: number;
  aLevelCount: number;
  writeCount: number;
  generatedAt: string;
  kpi: ReportKpiView;
  durations: ReportDurationView | null;
  evidence: ReportEvidenceView;
  rows: ReportRowView[];
  aiSummary: ReportAiSummaryView;
  qualityDiagnostics: AiReviewQualityDiagnostics | null;
  efficiency: TestEfficiencySummary | null;
  efficiencyIssues: EfficiencyIssueGroup[];
  pipelineHealth: BatchPipelineHealth | null;
  inlineImageNotice: string;
  previous?: ReportComparisonView | null;
}

interface SceneView {
  name: string;
  total: number;
  pass: number;
}

interface AreaDefinition {
  key: 'prompt' | 'tool' | 'data';
  label: string;
}

const AREA_DEFINITIONS: AreaDefinition[] = [
  { key: 'prompt', label: '提示词与输出' },
  { key: 'tool', label: '工具与接口' },
  { key: 'data', label: '平台数据与模型' },
];

const LAYER_FILTER_KEYS: Record<string, string> = {
  prompt_output: 'prompt',
  knowledge_rag: 'rag',
  tool_api: 'tool',
  data_efficiency: 'data',
};

const LAYER_FILTER_LABELS: Record<string, string> = {
  prompt: '提示词与输出',
  rag: '知识库与检索',
  tool: '工具调度与接口',
  data: '底层数据与效率',
};

const EFFICIENCY_TAG_LABELS: Record<string, string> = {
  answer_too_long: '回答偏长',
  redundant_template: '回答冗余',
  slow_excessive_tools: '工具调用偏多',
  slow_response: '响应偏慢',
};

const numberFormat = new Intl.NumberFormat('zh-CN');

const SENSITIVE_DEVICE_NUMBER_PATTERN = /\b\d{12,18}\b/gu;

const redactSensitiveNumbers = (value: unknown): string =>
  String(value ?? '').replace(
    SENSITIVE_DEVICE_NUMBER_PATTERN,
    '设备号已脱敏',
  );

const formatCount = (value: number): string =>
  numberFormat.format(Number.isFinite(value) ? value : 0);

const formatRateCompact = (rate: number | null): string =>
  formatRate(rate).replace(/\.0%$/u, '%');

const truncate = (value: string, max: number): string => {
  const text = String(value ?? '').trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
};

const cleanQuestion = (value: string): string =>
  String(value ?? '')
    .replace(/^\s*\d+[.、)]\s*/u, '')
    .replace(/^Q\s*\d+\s*[·:：.\-]?\s*/iu, '')
    .trim();

const shortReason = (row: ReportRowView): string => {
  if (row.factStatus === 'mismatch') {
    return `事实冲突：${row.factReason || '回答与真实遥测不一致'}`;
  }
  if (row.verdict === 'pass') return '';
  const raw =
    row.aiReview?.reason || row.manualReason || row.autoReason || '';
  return raw
    .replace(/^(失败原因|通过依据（结构校验）|通过依据|规则依据|人工理由)\s*[：:]\s*/u, '')
    .replace(/\s+/gu, ' ')
    .trim();
};

const briefReason = (row: ReportRowView, max = 38): string => {
  const text = shortReason(row);
  if (!text) return row.verdict === 'unsupported' ? '能力边界' : '需复核';
  const first = text.split(/[；;。]/u)[0] ?? text;
  return truncate(first, max);
};

const answerCharCount = (row: ReportRowView): number =>
  Number.isFinite(row.answerChars)
    ? Number(row.answerChars)
    : row.answer.replace(/\s+/gu, '').length;

const verdictMeta = (
  verdict: string,
  fallbackLabel = '',
): { label: string; dot: string; className: string } => {
  if (verdict === 'pass') {
    return { label: fallbackLabel || '通过', dot: 'ok', className: '' };
  }
  if (verdict === 'fail') {
    return { label: fallbackLabel || '未通过', dot: 'fail', className: ' is-fail' };
  }
  if (verdict === 'unsupported' || verdict === 'not_applicable') {
    return {
      label: fallbackLabel || '客观不支持',
      dot: 'muted',
      className: '',
    };
  }
  if (verdict === 'review') {
    return { label: fallbackLabel || '待复核', dot: 'warn', className: '' };
  }
  return { label: fallbackLabel || '未判定', dot: 'muted', className: '' };
};

const toneClass = (tone: string): string => {
  if (tone === 'risk') return ' is-fail';
  if (tone === 'warn') return ' is-warn';
  return '';
};

const toneDot = (tone: string): string => {
  if (tone === 'risk') return 'fail';
  if (tone === 'warn') return 'warn';
  if (tone === 'pass') return 'ok';
  return 'muted';
};

const renderQRef = (seq: number): string =>
  `<a href="#case-${seq}" class="case-ref" data-seq="${seq}" data-open-seq="${seq}">Q${seq}</a>`;

const renderQButton = (seq: number, fail = false): string =>
  `<button type="button" class="seq-btn${fail ? ' is-fail' : ''} mono" data-open-seq="${seq}">Q${seq}</button>`;

const renderSummaryList = (items: string[]): string =>
  items.length > 0
    ? `<ul>${items
        .map((item) => `<li>${renderTextWithSeqLinks(item)}</li>`)
        .join('')}</ul>`
    : '';

const buildSceneViews = (rows: ReportRowView[]): SceneView[] => {
  const scenes = new Map<string, SceneView>();
  for (const row of rows) {
    const name = row.category || row.moduleLabel || '未归类';
    const current = scenes.get(name) ?? { name, total: 0, pass: 0 };
    current.total += 1;
    if (row.verdict === 'pass') current.pass += 1;
    scenes.set(name, current);
  }
  return Array.from(scenes.values()).sort(
    (a, b) =>
      b.total - a.total ||
      b.pass - a.pass ||
      a.name.localeCompare(b.name, 'zh-CN'),
  );
};

const pipelineLayersFor = (row: ReportRowView): ReportPipelineNodeView[] => {
  if (row.pipelineLayers && row.pipelineLayers.length > 0) {
    return row.pipelineLayers;
  }
  const issue = row.verdict === 'fail';
  return [
    {
      key: 'prompt_output',
      index: 1,
      label: '提示词与输出',
      status: issue ? '需修复' : '运行正常',
      tone: issue ? 'risk' : 'pass',
      metric: `${formatCount(answerCharCount(row))} 字`,
      issue,
    },
    {
      key: 'knowledge_rag',
      index: 2,
      label: '知识库与检索',
      status: '未命中检索',
      tone: 'muted',
      metric: '实时查询为主',
      issue: false,
    },
    {
      key: 'tool_api',
      index: 3,
      label: '工具调度与接口',
      status: issue ? '需核对' : '运行正常',
      tone: issue ? 'warn' : 'pass',
      metric: '—',
      issue,
    },
    {
      key: 'data_efficiency',
      index: 4,
      label: '底层数据与效率',
      status: issue ? '需关注' : '运行正常',
      tone: issue ? 'warn' : 'pass',
      metric: formatDuration(row.durationSec),
      issue,
    },
  ];
};

const actionsFor = (row: ReportRowView): ReportActionView[] => {
  if (row.actions && row.actions.length > 0) return row.actions;
  if (row.verdict !== 'fail' && row.verdict !== 'unsupported') return [];
  const layer = row.verdict === 'unsupported' ? 'data_efficiency' : 'prompt_output';
  return [
    {
      priority: 'P2',
      title: row.verdict === 'unsupported' ? '能力边界待确认' : '核心回答需修复',
      layer,
      layerLabel:
        row.verdict === 'unsupported' ? '底层数据与效率' : '提示词与输出',
      evidence: briefReason(row, 80),
      suggestion:
        row.verdict === 'unsupported'
          ? '补齐平台数据或硬件能力后重新验证该用例。'
          : '按问题依据逐题复核回答与执行过程，补充约束后回归验证。',
      seqs: [row.seq],
    },
  ];
};

const tagsFor = (row: ReportRowView): ReportTagView[] => {
  const tags = [...(row.efficiencyTags ?? [])];
  if (row.verdict === 'fail' && !tags.some((tag) => tag.tone === 'fail')) {
    tags.unshift({ label: '核心缺陷', tone: 'fail' });
  }
  if (row.aiReview?.hasDiff) {
    tags.push({ label: '规则分歧', tone: 'neutral' });
  }
  return tags.slice(0, 4);
};

const renderTags = (row: ReportRowView): string => {
  const tags = tagsFor(row);
  if (tags.length === 0) return '';
  return `<div class="diag-tags">${tags
    .map(
      (tag) =>
        `<span class="tag${tag.tone === 'fail' ? ' is-fail' : ''}">${escapeHtml(
          tag.label,
        )}</span>`,
    )
    .join('')}</div>`;
};

const renderHeader = (input: ReportTemplateInput): string => {
  const meta: string[] = [
    '<span><strong>智能体实测报告</strong></span>',
    `<span>${escapeHtml(input.scopeLabel)}（${escapeHtml(input.accessBadge)}）</span>`,
    `<span class="num">${escapeHtml(input.generatedAt)}</span>`,
    `<span>${formatCount(input.evidence.answer)} 回答${
      input.evidence.inlineScreenshot > 0
        ? ` · 内嵌 ${formatCount(input.evidence.inlineScreenshot)} 张实拍`
        : ''
    }</span>`,
  ];
  return `<header class="card">
  <div class="hero-top">
    <div class="hero-title-group">
      <div class="hero-title-row">
        <h1 class="hero-title">${escapeHtml(input.batchLabel)}</h1>
        ${input.modelBadge ? `<span class="model-tag">${escapeHtml(input.modelBadge)}</span>` : ''}
      </div>
      <div class="hero-meta">${meta.join('<span class="sep">·</span>')}</div>
    </div>
    <button type="button" class="btn btn-primary no-print" id="btn-print">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>
      <span>打印 / 导出 PDF</span>
    </button>
  </div>
  <div class="hero-body">
    ${renderExecBox(input)}
    ${renderAiFull(input)}
    ${renderKpiGrid(input)}
    ${renderAnomalyStrip(input)}
  </div>
</header>`;
};

const renderExecBox = (input: ReportTemplateInput): string => {
  const { kpi } = input;
  const failRows = input.rows.filter((row) => row.verdict === 'fail');
  const objectiveUnsupported = kpi.unsupported + kpi.notApplicable;
  const completedText =
    input.total > 0 && input.completed >= input.total
      ? '全部完成'
      : `完成 ${formatCount(input.completed)}/${formatCount(input.total)} 条`;
  const rateText = formatRate(kpi.rate);
  const previous = input.previous;
  const deltaText =
    previous && previous.previousRate !== null
      ? `，较上批 ${formatRateCompact(previous.previousRate)} ${
          (previous.rateDelta ?? 0) >= 0 ? '提升' : '下降'
        } ${Math.abs(previous.rateDelta ?? 0).toFixed(1)}%`
      : '';
  const failText =
    failRows.length > 0
      ? `主要风险为 <span class="txt-fail">${failRows
          .slice(0, 2)
          .map(
            (row) =>
              `${renderQRef(row.seq)} ${escapeHtml(briefReason(row, 24))}`,
          )
          .join('、')}</span>`
      : '本批未出现未通过项';
  const efficiency = input.efficiency;
  const efficiencyBits: string[] = [];
  if (efficiency) {
    efficiencyBits.push(`平均回复 ${formatCount(efficiency.avgCharCount)} 字`);
    const slowCount = Math.max(0, efficiency.reviewed - efficiency.speedPassCount);
    if (slowCount > 0) efficiencyBits.push(`${slowCount} 题响应偏慢`);
    const longCount = Math.max(
      0,
      efficiency.reviewed - efficiency.concisePassCount,
    );
    if (longCount > 0) efficiencyBits.push(`${longCount} 题篇幅超标`);
  }
  const efficiencyText =
    efficiencyBits.length > 0
      ? `，<span class="txt-warn">${escapeHtml(efficiencyBits.join('、'))}</span>`
      : '';
  const hasAiReview = input.rows.some((row) => Boolean(row.aiReview));
  const summaryToggleLabel = hasAiReview ? '完整 AI 总结' : '查看规则自动汇总';
  return `<div class="exec-box">
    <p class="exec-text"><strong>核心结论：</strong>本批 ${formatCount(
      input.total,
    )} 条实测${completedText}（${formatCount(
      input.failed,
    )} 运行异常），有效通过率 <strong>${escapeHtml(
      rateText,
    )}</strong>（${formatCount(kpi.pass)}/${formatCount(
      kpi.effectiveTotal,
    )}${deltaText}）。${failText}${efficiencyText}。</p>
    <button type="button" class="ai-toggle no-print" id="btn-ai-toggle" aria-expanded="false" aria-controls="ai-full">
      <span>${summaryToggleLabel}</span>
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>
    </button>
  </div>`;
};

const extractSummaryCounts = (
  text: string,
): { pass: number | null; unsupported: number | null; diff: number | null } => {
  const parse = (match: RegExpMatchArray | null): number | null => {
    const value = Number(match?.[1]);
    return Number.isFinite(value) ? value : null;
  };
  return {
    pass:
      parse(text.match(/通过\s*(\d+)/u)) ??
      parse(text.match(/(\d+)\s*条?\s*通过/u)),
    unsupported:
      parse(text.match(/(\d+)\s*条?\s*(?:不支持|不适用)/u)) ??
      parse(text.match(/(?:不支持|不适用)\s*(\d+)/u)),
    diff:
      parse(text.match(/(\d+)\s*(?:处|条)?\s*分歧/u)) ??
      parse(text.match(/分歧\s*(\d+)/u)),
  };
};

const renderAiFull = (input: ReportTemplateInput): string => {
  const summary = input.aiSummary;
  const hasSummary =
    Boolean(summary.summary) ||
    summary.highlights.length > 0 ||
    summary.topIssues.length > 0 ||
    summary.suggestions.length > 0;
  const highlights = Array.from(
    new Set(
      [summary.summary, ...summary.highlights].filter(
        (item): item is string => Boolean(item),
      ),
    ),
  );
  const emptyText = '<li>暂无完整总结，请重新生成报告。</li>';
  const summaryText = [
    summary.summary,
    ...summary.highlights,
    ...summary.topIssues,
    ...summary.suggestions,
  ]
    .filter(Boolean)
    .join(' ');
  const counts = extractSummaryCounts(summaryText);
  const unsupportedTotal = input.kpi.unsupported + input.kpi.notApplicable;
  const diffTotal = input.rows.filter((row) => row.aiReview?.hasDiff).length;
  const staleSummary =
    (counts.pass !== null && counts.pass !== input.kpi.pass) ||
    (counts.unsupported !== null && counts.unsupported !== unsupportedTotal) ||
    (counts.diff !== null && counts.diff !== diffTotal);
  const passText = formatCount(input.kpi.pass);
  const unsupportedText = formatCount(unsupportedTotal);
  const diffText = formatCount(diffTotal);
  const overview = [
    '<div class="ai-overview"><span>当前实测：',
    `<strong class="num">${passText}</strong> 通过 · `,
    `<strong class="num">${unsupportedText}</strong> 不支持 · `,
    `<strong class="num">${diffText}</strong> 分歧</span>`,
    staleSummary
      ? '<span class="ai-stale">缓存总结计数已过期，以当前实测为准</span>'
      : '',
    '</div>',
  ].join('');
  return `<div class="ai-full" id="ai-full" hidden>
    ${overview}
    <div class="ai-full-grid">
      <div class="ai-col"><h4>关键结论</h4>${
        highlights.length > 0
          ? renderSummaryList(highlights)
          : hasSummary
            ? '<ul><li>暂无关键结论。</li></ul>'
            : `<ul>${emptyText}</ul>`
      }</div>
      <div class="ai-col"><h4>主要问题</h4>${
        summary.topIssues.length > 0
          ? renderSummaryList(summary.topIssues)
          : '<ul><li>暂无集中问题归因。</li></ul>'
      }</div>
      <div class="ai-col"><h4>优化建议</h4>${
        summary.suggestions.length > 0
          ? renderSummaryList(summary.suggestions)
          : '<ul><li>暂无新增优化建议。</li></ul>'
      }</div>
    </div>
    <div class="ai-foot">
      <span>证据覆盖：回答 ${formatCount(input.evidence.answer)} 条 · 实拍 ${formatCount(
        input.evidence.screenshot,
      )} 张${
        input.evidence.inlineScreenshot > 0
          ? ` · 内嵌 ${formatCount(input.evidence.inlineScreenshot)} 张`
          : ''
      }</span>
      <span>基于当次测试全链路采证生成</span>
    </div>
  </div>`;
};

const renderKpiGrid = (input: ReportTemplateInput): string => {
  const { kpi, efficiency, durations } = input;
  const objectiveUnsupported = kpi.unsupported + kpi.notApplicable;
  const diffCount = input.rows.filter((row) => row.aiReview?.hasDiff).length;
  const reviewedCount = input.rows.filter((row) => row.aiReview).length;
  const total = kpi.pass + kpi.fail + objectiveUnsupported;
  const barTotal = total > 0 ? total : 1;
  const width = (value: number): string =>
    `${Math.round((value / barTotal) * 1000) / 10}%`;
  const previous = input.previous;
  const deltaText =
    previous && previous.previousRate !== null
      ? `较上批 ${(previous.rateDelta ?? 0) >= 0 ? '+' : ''}${(
          previous.rateDelta ?? 0
        ).toFixed(1)}%`
      : '较上批 —';
  const speedPass =
    efficiency && Number.isFinite(efficiency.speedPassCount)
      ? efficiency.speedPassCount
      : 0;
  const efficiencyReviewed = efficiency?.reviewed ?? 0;
  const median = efficiency
    ? formatDuration(efficiency.medianDurationMs / 1000)
    : durations
      ? formatDuration(durations.median)
      : '—';
  const p90 = efficiency
    ? formatDuration(efficiency.p90DurationMs / 1000)
    : durations
      ? formatDuration(durations.p95)
      : '—';
  const avgChars = efficiency
    ? formatCount(efficiency.avgCharCount)
    : formatCount(
        Math.round(
          input.rows.reduce((sum, row) => sum + answerCharCount(row), 0) /
            Math.max(1, input.rows.length),
        ),
      );
  return `<div class="kpi-grid">
    <div class="kpi-item">
      <div class="kpi-head"><span>有效通过率</span><span class="kpi-note-muted num">${escapeHtml(
        deltaText,
      )}</span></div>
      <div class="kpi-val-row"><span class="kpi-big brand num">${escapeHtml(
        formatRate(kpi.rate),
      )}</span><span class="kpi-unit num">${formatCount(
        kpi.pass,
      )} / ${formatCount(kpi.effectiveTotal)} 题</span></div>
      <div class="kpi-sub">不含 ${formatCount(
        objectiveUnsupported,
      )} 条客观不支持，${formatCount(input.failed)} 运行异常${
        kpi.review > 0 ? ` · 待复核 ${formatCount(kpi.review)}` : ''
      }</div>
    </div>
    <div class="kpi-item">
      <div class="kpi-head"><span>判定分布</span><span class="kpi-note-muted num">共 ${formatCount(
        input.total,
      )} 题</span></div>
      <div class="dist-links">
        <button type="button" class="dist-btn is-pass" data-jump-filter="pass" aria-pressed="false"><span>通过</span><span class="dist-count num">${formatCount(
          kpi.pass,
        )}</span></button>
        <button type="button" class="dist-btn is-fail" data-jump-filter="fail" aria-pressed="false"><span>未通过</span><span class="dist-count num">${formatCount(
          kpi.fail,
        )}</span></button>
        <button type="button" class="dist-btn is-unsupported" data-jump-filter="unsupported" aria-pressed="false"><span>不支持</span><span class="dist-count num">${formatCount(
          objectiveUnsupported,
        )}</span></button>
      </div>
      <div class="ratio-bar" aria-label="判定比例">
        ${kpi.pass > 0 ? `<span class="seg-pass" style="width:${width(kpi.pass)}"></span>` : ''}
        ${kpi.fail > 0 ? `<span class="seg-fail" style="width:${width(kpi.fail)}"></span>` : ''}
        ${
          objectiveUnsupported > 0
            ? `<span class="seg-unsup" style="width:${width(objectiveUnsupported)}"></span>`
            : ''
        }
      </div>
      <div class="kpi-sub">点击筛选明细，再次点击取消</div>
    </div>
    <div class="kpi-item">
      <div class="kpi-head"><span>响应效率与篇幅</span><span class="kpi-note-muted num">达标 ${formatCount(
        speedPass,
      )} / ${formatCount(efficiencyReviewed)}</span></div>
      <div class="kpi-val-row"><span class="kpi-big num">${escapeHtml(
        median,
      )}</span><span class="kpi-unit num">中位 · P90 ${escapeHtml(
        p90,
      )}</span></div>
      <div class="kpi-sub">平均回复 <strong class="num">${avgChars}</strong> 字${
        durations ? ` · 均值 <span class="num">${escapeHtml(formatDuration(durations.average))}</span>` : ''
      }</div>
    </div>
    <div class="kpi-item">
      <div class="kpi-head"><span>AI 复核与规则校对</span><span class="kpi-note-muted num">${formatCount(
        reviewedCount,
      )} / ${formatCount(input.total)} 生效</span></div>
      <div class="kpi-val-row"><span class="kpi-big num">${formatCount(
        diffCount,
      )}</span><span class="kpi-unit">条判定分歧</span></div>
      <div class="kpi-sub">${
        diffCount > 0
          ? `<button type="button" class="link-btn no-print" data-jump-filter="diff">筛看全部 ${formatCount(
              diffCount,
            )} 条分歧记录</button>`
          : 'AI 与规则判定暂未出现分歧'
      }</div>
    </div>
  </div>`;
};

const renderAnomalyStrip = (input: ReportTemplateInput): string => {
  const failRows = input.rows.filter((row) => row.verdict === 'fail');
  const unsupportedRows = input.rows.filter(
    (row) => row.verdict === 'unsupported' || row.verdict === 'not_applicable',
  );
  if (failRows.length === 0 && unsupportedRows.length === 0) return '';
  const renderChips = (
    rows: ReportRowView[],
    fail: boolean,
  ): string =>
    rows
      .map(
        (row) =>
          `<button type="button" class="anomaly-chip${fail ? ' is-fail' : ''}" data-open-seq="${row.seq}"><strong class="mono">Q${row.seq}</strong><span>${escapeHtml(
            briefReason(row),
          )}</span></button>`,
      )
      .join('');
  return `<div class="anomaly-strip">
    ${
      failRows.length > 0
        ? `<div class="anomaly-row"><span class="anomaly-label is-fail"><span class="dot fail"></span>未通过 · 需修复 (${formatCount(
            failRows.length,
          )})</span><div class="anomaly-chips">${renderChips(
            failRows,
            true,
          )}</div></div>`
        : ''
    }
    ${
      unsupportedRows.length > 0
        ? `<div class="anomaly-row"><span class="anomaly-label"><span class="dot muted"></span>客观不支持 · 边界 (${formatCount(
            unsupportedRows.length,
          )})</span><div class="anomaly-chips">${renderChips(
            unsupportedRows,
            false,
          )}</div></div>`
        : ''
    }
  </div>`;
};

const renderHealthSection = (input: ReportTemplateInput): string => {
  const pipeline = input.pipelineHealth;
  const layers = pipeline?.layers ?? [];
  const cards = layers
    .map((layer) => {
      const ratio = Number.isFinite(layer.healthyRatio)
        ? Math.max(0, Math.min(1, layer.healthyRatio))
        : 0;
      const percent = Math.round(ratio * 100);
      const tone = toneClass(layer.tone);
      const dot = toneDot(layer.tone);
      return `<button type="button" class="layer-card" data-layer-filter="${escapeHtml(
        LAYER_FILTER_KEYS[layer.key] ?? layer.key,
      )}" aria-pressed="false">
        <div class="layer-top"><span class="layer-name"><span class="layer-num">${
          layer.index
        }</span>${escapeHtml(layer.label)}</span><span class="layer-status${tone}"><span class="dot ${dot}"></span>${escapeHtml(
          layer.status,
        )}</span></div>
        <div class="layer-metric"><strong class="num">${escapeHtml(
          layer.bigNumber,
        )}</strong><span>${escapeHtml(layer.unit)}</span></div>
        <div class="layer-desc">${escapeHtml(layer.secondary)}</div>
        <div class="layer-bar-row"><span class="layer-bar"><i style="width:${percent}%"></i></span><span class="layer-pct num">${
          layer.key === 'prompt_output'
            ? '达标'
            : layer.key === 'knowledge_rag'
              ? '健康'
              : '正常'
        } ${percent}%</span></div>
      </button>`;
    })
    .join('');
  return `<section class="card section">
    <div class="section-head"><h2>智能体全链路健康度</h2><span class="section-hint">基于 ${formatCount(
      pipeline?.reviewed ?? 0,
    )} 条执行记录 · 点击任意环节筛选对应题目</span></div>
    ${
      cards
        ? `<div class="pipeline-grid" id="pipeline-grid">${cards}</div>`
        : '<p class="area-empty">本批暂无全链路采证数据，旧版记录暂不展示四层诊断。</p>'
    }
    ${
      pipeline && pipeline.legacyUpgradeCount > 0
        ? `<p class="summary-note">另有 ${formatCount(
            pipeline.legacyUpgradeCount,
          )} 条旧版复核记录（未采集新明细）已排除出故障统计</p>`
        : ''
    }
  </section>`;
};

const areaKeyForLayer = (layer: string): AreaDefinition['key'] => {
  if (layer === 'tool_api') return 'tool';
  if (layer === 'prompt_output') return 'prompt';
  return 'data';
};

const renderAreaAction = (
  action: BatchPipelineActionGroup,
  failSeqs: Set<number>,
): string => {
  const seqButtons = action.seqs
    .slice(0, 8)
    .map((seq) => renderQButton(seq, failSeqs.has(seq)))
    .join('');
  const more =
    action.seqs.length > 8
      ? `<span class="seq-more">等 ${formatCount(action.seqs.length)} 题</span>`
      : '';
  return `<div class="action-item">
    <div class="action-top"><span class="action-title-wrap"><span class="prio${
      action.priority === 'P0' ? ' p0' : ''
    }">${escapeHtml(action.priority)}</span><span class="action-title">${escapeHtml(
      action.title,
    )}</span></span><span class="action-hit num">${formatCount(
      action.count,
    )} 题</span></div>
    <p class="action-fix">${escapeHtml(
      action.suggestion || '按问题标题逐题排查并补齐能力',
    )}</p>
    <div class="seq-row">${seqButtons}${more}</div>
  </div>`;
};

const renderAreasSection = (input: ReportTemplateInput): string => {
  const actions = input.pipelineHealth?.actions ?? [];
  const failSeqs = new Set(
    input.rows
      .filter((row) => row.verdict === 'fail')
      .map((row) => row.seq),
  );
  const priorityOrder: Record<string, number> = { P0: 0, P1: 1, P2: 2 };
  const columns = AREA_DEFINITIONS.map((area) => {
    const list = actions
      .filter((action) => areaKeyForLayer(action.layer) === area.key)
      .sort(
        (left, right) =>
          (priorityOrder[left.priority] ?? 9) -
            (priorityOrder[right.priority] ?? 9) || right.count - left.count,
      );
    return `<div class="area-col">
      <div class="area-head"><span class="area-name">${escapeHtml(
        area.label,
      )}</span><span class="area-count num">${formatCount(
        list.length,
      )} 项</span></div>
      <div class="area-list">${
        list.length > 0
          ? list.map((action) => renderAreaAction(action, failSeqs)).join('')
          : '<p class="area-empty">本区域暂无整改项。</p>'
      }</div>
    </div>`;
  }).join('');
  return `<section class="card section">
    <div class="section-head"><h2>分区域整改清单</h2><span class="section-hint">按智能体架构区域归组 · 点击题号直达该题诊断与现场截图</span></div>
    <div class="area-grid">${columns}</div>
  </section>`;
};

const renderSceneOptions = (input: ReportTemplateInput): string => {
  const scenes = buildSceneViews(input.rows);
  return `<option value="all">全部场景 (${formatCount(
    input.rows.length,
  )})</option>${scenes
    .map(
      (scene) =>
        `<option value="${escapeHtml(scene.name)}">${escapeHtml(
          scene.name,
        )} (${formatCount(scene.total)})</option>`,
    )
    .join('')}`;
};

const renderDetailsSection = (input: ReportTemplateInput): string => {
  const rows = input.rows
    .slice()
    .sort((a, b) => a.priority - b.priority || a.seq - b.seq);
  const objectiveUnsupported = input.kpi.unsupported + input.kpi.notApplicable;
  const diffCount = rows.filter((row) => row.aiReview?.hasDiff).length;
  const body = rows.map((row) => renderCaseRow(row)).join('');
  return `<section class="card section" id="cases-section">
    <div class="section-head"><h2>实测明细（${formatCount(
      input.total,
    )} 条）</h2><span class="section-hint">点击任意行打开居中诊断弹窗，支持 ← / → 键盘翻页</span></div>
    <div class="toolbar no-print">
      <div class="tabs" id="verdict-tabs">
        <button type="button" class="tab-btn is-active" data-verdict="all">全部 <span class="tab-cnt num">${formatCount(
          rows.length,
        )}</span></button>
        <button type="button" class="tab-btn" data-verdict="fail">未通过 <span class="tab-cnt num">${formatCount(
          input.kpi.fail,
        )}</span></button>
        <button type="button" class="tab-btn" data-verdict="unsupported">不支持 <span class="tab-cnt num">${formatCount(
          objectiveUnsupported,
        )}</span></button>
        <button type="button" class="tab-btn" data-verdict="pass">通过 <span class="tab-cnt num">${formatCount(
          input.kpi.pass,
        )}</span></button>
        ${
          diffCount > 0
            ? `<button type="button" class="tab-btn" data-verdict="diff">规则分歧 <span class="tab-cnt num">${formatCount(
                diffCount,
              )}</span></button>`
            : ''
        }
        ${
          input.kpi.review > 0
            ? `<button type="button" class="tab-btn" data-verdict="review">待复核 <span class="tab-cnt num">${formatCount(
                input.kpi.review,
              )}</span></button>`
            : ''
        }
      </div>
      <div class="toolbar-right">
        <select class="select-ctrl" id="scene-select" aria-label="按场景筛选">${renderSceneOptions(
          input,
        )}</select>
        <span class="search-wrap">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          <input type="search" class="search-input" id="search-input" placeholder="搜索题号、问题或诊断..." autocomplete="off">
        </span>
      </div>
    </div>
    <div class="filter-bar no-print" id="filter-bar" hidden><span id="filter-text"></span><button type="button" class="link-btn" id="btn-clear-filters">清除筛选</button></div>
    <div class="table-wrap">
      <table class="cases-table">
        <thead><tr><th class="col-seq">题号</th><th class="col-q">实测问题与场景</th><th class="col-verdict">判定结果</th><th class="col-diag">核心诊断与效率标签</th><th class="col-metrics">耗时 / 篇幅</th><th class="col-act no-print">详情</th></tr></thead>
        <tbody id="cases-tbody">${body}</tbody>
      </table>
      <div class="empty-state" id="empty-state" hidden>
        <p>当前筛选条件下暂无匹配记录。</p>
        <button type="button" class="btn btn-sm" id="btn-clear-empty">清除筛选</button>
      </div>
    </div>
  </section>`;
};

const renderCaseRow = (row: ReportRowView): string => {
  const meta = verdictMeta(row.verdict, row.verdictLabel);
  const reason = shortReason(row);
  const chars = answerCharCount(row);
  const pipelineLayers = pipelineLayersFor(row);
  const layers = pipelineLayers
    .filter((layer) => layer.issue)
    .map((layer) => LAYER_FILTER_KEYS[layer.key] ?? layer.key);
  const knowledgeLayer = pipelineLayers.find(
    (layer) => layer.key === 'knowledge_rag',
  );
  if (knowledgeLayer?.status === '已命中' && !layers.includes('rag')) {
    layers.push('rag');
  }
  if (layers.length === 0) {
    actionsFor(row).forEach((action) => {
      layers.push(LAYER_FILTER_KEYS[action.layer] ?? 'prompt');
    });
  }
  const searchText = [
    row.searchText,
    reason,
    tagsFor(row)
      .map((tag) => tag.label)
      .join(' '),
  ]
    .filter(Boolean)
    .join(' ');
  const shotIcon = row.screenshots.length
    ? '<span class="shot-icon" title="含现场实拍截图"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg></span>'
    : '';
  return `<tr class="case-row" id="case-${row.seq}" data-seq="${
    row.seq
  }" data-verdict="${escapeHtml(row.verdict)}" data-verdict-label="${escapeHtml(
    meta.label,
  )}" data-diff="${
    row.aiReview?.hasDiff ? '1' : '0'
  }" data-scene="${escapeHtml(
    row.category || row.moduleLabel || '未归类',
  )}" data-layer="${escapeHtml(layers.join(' '))}" data-search="${escapeHtml(
    searchText,
  )}" data-title="${escapeHtml(
    cleanQuestion(row.content) || '—',
  )}" data-duration="${escapeHtml(
    formatDuration(row.durationSec),
  )}" data-chars="${chars}" data-ai-note="${escapeHtml(
    row.aiReview
      ? `${row.aiReview.agreementLabel} · ${row.aiReview.confidenceLabel}置信度`
      : '',
  )}" tabindex="0" aria-label="打开 Q${row.seq} 详情">
    <td class="col-seq mono">Q${row.seq}</td>
    <td class="col-q"><div class="q-title">${escapeHtml(
      cleanQuestion(row.content) || '—',
    )}</div><span class="q-scene">${escapeHtml(
      row.category || row.moduleLabel || '未归类',
    )}</span></td>
    <td class="col-verdict"><div class="verdict-cell"><span class="v-label${meta.className}"><span class="dot ${
      meta.dot
    }"></span>${escapeHtml(meta.label)}</span>${
      row.aiReview?.hasDiff ? '<span class="v-sub">规则分歧</span>' : ''
    }</div></td>
    <td class="col-diag">${reason ? `<div class="diag-reason">${escapeHtml(reason)}</div>` : ''}${renderTags(
      row,
    )}</td>
    <td class="col-metrics"><div class="m-time num${
      row.durationSec >= 15 ? ' is-slow' : ''
    }">${escapeHtml(formatDuration(row.durationSec))}</div><div class="m-chars num">${formatCount(
      chars,
    )} 字</div></td>
    <td class="col-act no-print">${shotIcon}<button type="button" class="open-link" data-open-seq="${
      row.seq
    }">查看详情</button></td>
  </tr>`;
};

const renderModalBody = (row: ReportRowView): string => {
  const review = row.aiReview;
  const layers = pipelineLayersFor(row);
  const actions = actionsFor(row);
  const chars = answerCharCount(row);
  const shot = row.screenshots[0] ?? null;
  const shotCaption = shot ? `Q${row.seq} · ${shot.label}` : '';
  const ruleNote = review
    ? `AI 复核：${review.agreementLabel} · ${review.confidenceLabel}置信度`
    : '未复核';
  const reason = review?.reason || shortReason(row) || '暂无复核理由';
  return `<section class="m-block">
    <div class="m-block-head"><h4>AI 复核与四层链路体检</h4><span class="m-block-sub">${escapeHtml(
      ruleNote,
    )}</span></div>
    <p class="review-reason">${escapeHtml(reason)}</p>
    ${
      review?.quote
        ? `<p class="review-quote"><strong>关键原句：</strong>${escapeHtml(
            review.quote,
          )}</p>`
        : ''
    }
    <div class="m-pipeline">${layers
      .map(
        (layer, idx) =>
          `<div class="mp-node"><span class="mp-name">${layer.index ?? idx + 1}. ${escapeHtml(
            layer.label,
          )}</span><span class="mp-state${toneClass(
            layer.tone,
          )}"><span class="dot ${toneDot(layer.tone)}"></span>${escapeHtml(
            layer.status,
          )}</span><span class="mp-detail">${escapeHtml(
            layer.metric,
          )}</span></div>`,
      )
      .join('')}</div>
    <div class="m-issues">${
      actions.length > 0
        ? actions
            .map(
              (action) =>
                `<div class="m-issue"><div class="mi-top"><span class="mi-title"><span class="prio${
                  action.priority === 'P0' ? ' p0' : ''
                }">${escapeHtml(action.priority)}</span>${escapeHtml(
                  action.title,
                )}</span><span class="mi-area">所属区域：${escapeHtml(
                  action.layerLabel,
                )}</span></div><p class="mi-line"><strong>问题依据：</strong>${
                  action.evidence
                    ? renderTextWithSeqLinks(action.evidence)
                    : '—'
                }</p><p class="mi-line"><strong>优化建议：</strong>${
                  action.suggestion
                    ? renderTextWithSeqLinks(action.suggestion)
                    : '—'
                }</p></div>`,
            )
            .join('')
        : '<p class="modal-empty">暂无结构化整改建议。</p>'
    }</div>
  </section>
  <section class="m-block">
    <div class="m-block-head"><h4>智能体完整回答</h4><span class="m-block-sub num">共 ${formatCount(
      chars,
    )} 字</span></div>
    <div class="answer-box is-clamped">${formatAnswerHtml(row.answer)}</div>
    <div class="answer-foot"><span class="m-block-sub">已自动清洗原始标记符号</span><button type="button" class="btn btn-sm js-answer-toggle">展开全文</button></div>
  </section>
  ${
    shot
      ? `<section class="m-block"><div class="m-block-head"><h4>异常现场实拍截图</h4><span class="m-block-sub">点击图片可放大查看全图</span></div><div class="shot-card js-shot-card" role="button" tabindex="0" aria-label="放大查看截图" data-caption="${escapeHtml(
          shotCaption,
        )}"><img src="${escapeHtml(shot.dataUrl)}" alt="${escapeHtml(
          shotCaption,
        )}"><div class="shot-cap"><span>${escapeHtml(
          shotCaption,
        )}</span><span class="shot-zoom">点击放大</span></div></div></section>`
      : ''
  }`;
};

const renderModalTemplates = (rows: ReportRowView[]): string =>
  rows
    .map(
      (row) =>
        `<template id="case-modal-${row.seq}">${renderModalBody(row)}</template>`,
    )
    .join('');

const renderModalSkeleton = (): string => `<div class="modal-backdrop" id="modal-backdrop" hidden>
  <div class="detail-modal" id="detail-modal" role="dialog" aria-modal="true" aria-labelledby="modal-title" tabindex="-1">
    <div class="modal-header"><div class="modal-head-main"><h3 class="modal-title" id="modal-title"></h3><div class="modal-meta" id="modal-meta"></div></div><button type="button" class="modal-close-x" id="modal-close-x" aria-label="关闭弹窗"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button></div>
    <div class="modal-body" id="modal-body"></div>
    <div class="modal-footer"><div class="modal-foot-left"><span class="num" id="modal-counter"></span><span>支持 ← / → 切换 · Esc 关闭</span></div><div class="modal-foot-right"><button type="button" class="btn" id="btn-prev">上一条</button><button type="button" class="btn" id="btn-next">下一条</button><button type="button" class="btn btn-primary" id="btn-close-foot">关闭</button></div></div>
  </div>
</div>
<div class="lightbox" id="lightbox" hidden role="dialog" aria-modal="true" aria-label="大图预览"><img id="lightbox-img" alt=""><div class="lightbox-bar"><span id="lightbox-caption"></span><button type="button" class="lightbox-close" id="lightbox-close">关闭预览 (Esc)</button></div></div>`;

const REPORT_CSS = `
:root {
  /* Restrained Palette: White/Gray base + 1 Brand Blue + Surgical Red/Amber */
  --bg: #f5f6f8;
  --surface: #ffffff;
  --subtle: #f8fafc;
  --ink: #111827;
  --ink-2: #374151;
  --ink-3: #6b7280;
  --border: #e5e7eb;
  --border-2: #d1d5db;

  --brand: #2563eb;
  --brand-hover: #1d4ed8;
  --brand-soft: #eff6ff;
  --fail: #dc2626;
  --fail-soft: #fef2f2;
  --warn: #b45309;
  --ok: #16a34a;

  --radius: 10px;
  --shadow: 0 1px 2px rgba(17, 24, 39, 0.04);
  --shadow-modal: 0 20px 50px rgba(17, 24, 39, 0.2);
  --font-sans: "PingFang SC", "Microsoft YaHei UI", "Hiragino Sans GB", "Noto Sans SC", -apple-system, BlinkMacSystemFont, sans-serif;
  --font-mono: ui-monospace, "Cascadia Code", "SFMono-Regular", Menlo, Consolas, monospace;
}

*, *::before, *::after { box-sizing: border-box; }
::selection { background: #dbeafe; color: #1e3a8a; }
html { scroll-behavior: smooth; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--ink);
  font-family: var(--font-sans);
  font-size: 14px;
  line-height: 1.6;
  -webkit-font-smoothing: antialiased;
}
::-webkit-scrollbar { width: 7px; height: 7px; }
::-webkit-scrollbar-thumb { background: #cbd5e1; border-radius: 999px; }

button, input, select { font-family: inherit; }
button:focus-visible, input:focus-visible, select:focus-visible, [tabindex]:focus-visible {
  outline: 2px solid var(--brand);
  outline-offset: 2px;
}

.num { font-variant-numeric: tabular-nums; }
.mono { font-family: var(--font-mono); font-variant-numeric: tabular-nums; }

.page {
  max-width: 1160px;
  margin: 0 auto;
  padding: 20px 20px 44px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

/* Shared Card */
.card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 12px;
  box-shadow: var(--shadow);
}

/* 1. Header & Executive Summary */
.hero-top {
  padding: 20px 24px 16px;
  border-bottom: 1px solid var(--border);
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
}
.hero-title-group {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.hero-title-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.hero-title {
  margin: 0;
  font-size: 21px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--ink);
  line-height: 1.25;
}
.model-tag {
  padding: 2px 9px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 600;
  background: var(--subtle);
  color: var(--ink-2);
  border: 1px solid var(--border);
}
.hero-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
  font-size: 12.5px;
  color: var(--ink-3);
}
.hero-meta strong { color: var(--ink-2); font-weight: 600; }
.sep { color: #d1d5db; }

.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 33px;
  padding: 0 13px;
  border-radius: 8px;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  border: 1px solid var(--border-2);
  background: var(--surface);
  color: var(--ink-2);
  white-space: nowrap;
  flex-shrink: 0;
  transition: background-color 140ms ease, border-color 140ms ease;
}
.btn:hover { background: var(--subtle); border-color: #9ca3af; color: var(--ink); }
.btn:disabled { opacity: 0.45; cursor: not-allowed; }
.btn-primary {
  background: var(--brand);
  border-color: var(--brand);
  color: #ffffff;
}
.btn-primary:hover { background: var(--brand-hover); border-color: var(--brand-hover); color: #ffffff; }

.hero-body {
  padding: 16px 24px 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

/* Executive Conclusion (Neutral gray box, minimal ink accents) */
.exec-box {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 13px 16px;
  background: var(--subtle);
  border: 1px solid var(--border);
  border-radius: var(--radius);
}
.exec-text {
  margin: 0;
  font-size: 13.5px;
  line-height: 1.65;
  color: var(--ink-2);
}
.exec-text strong { color: var(--ink); font-weight: 600; }
.txt-fail { color: var(--fail); font-weight: 600; }
.txt-warn { color: var(--warn); font-weight: 600; }

.ai-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid var(--border-2);
  background: var(--surface);
  color: var(--ink-2);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
}
.ai-toggle:hover { border-color: #9ca3af; color: var(--ink); }
.ai-toggle svg { transition: transform 160ms ease; }
.ai-toggle[aria-expanded="true"] svg { transform: rotate(180deg); }

.ai-full {
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 14px 16px;
  background: var(--surface);
}
.ai-full[hidden] { display: none; }
.ai-overview {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 10px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--border);
  font-size: 12px;
  color: var(--ink-3);
  flex-wrap: wrap;
}
.ai-overview strong { color: var(--ink); font-weight: 700; }
.ai-stale { color: var(--warn, #b45309); }
.ai-full-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
}
.ai-col h4 { margin: 0 0 7px; font-size: 13px; font-weight: 700; color: var(--ink); }
.ai-col ul { margin: 0; padding-left: 16px; display: flex; flex-direction: column; gap: 5px; font-size: 12.5px; color: var(--ink-2); }
.ai-foot {
  margin-top: 10px;
  padding-top: 8px;
  border-top: 1px solid var(--border);
  font-size: 12px;
  color: var(--ink-3);
  display: flex;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
}

/* 4 KPI Strip — crisp white, tabular figures */
.kpi-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  overflow: visible;
}
.kpi-item {
  padding: 13px 15px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
  display: flex;
  flex-direction: column;
  gap: 5px;
  overflow: visible;
}
.kpi-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 12px;
  color: var(--ink-3);
}
.kpi-note-fail { font-size: 11.5px; font-weight: 600; color: var(--fail); }
.kpi-note-muted { font-size: 11.5px; color: var(--ink-3); }
.kpi-val-row {
  display: flex;
  align-items: baseline;
  gap: 7px;
  flex-wrap: wrap;
}
.kpi-big { font-size: 25px; font-weight: 700; line-height: 1.15; letter-spacing: -0.02em; color: var(--ink); }
.kpi-big.brand { color: var(--brand); }
.kpi-unit { font-size: 12px; color: var(--ink-3); }
.kpi-sub { font-size: 12px; color: var(--ink-3); line-height: 1.45; }

.dist-links {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 2px;
  overflow: visible;
}
.dist-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 9px;
  border-radius: 999px;
  border: 1px solid var(--border-2);
  background: var(--surface);
  font-size: 12px;
  font-weight: 600;
  color: var(--ink-2);
  cursor: pointer;
  white-space: nowrap;
  transform: translateY(0);
  box-shadow: none;
  transition: transform 160ms ease, border-color 140ms ease, box-shadow 160ms ease, background-color 140ms ease;
}
.dist-btn:hover { border-color: var(--ink-3); }
.dist-btn.is-pass { color: #15803d; background: #f0fdf4; border-color: #bbf7d0; }
.dist-btn.is-fail { color: var(--fail); background: var(--fail-soft); border-color: #fecaca; }
.dist-btn.is-unsupported { color: var(--ink-2); background: var(--subtle); border-color: var(--border); }
.dist-btn.is-pass:hover { border-color: #86efac; }
.dist-btn.is-fail:hover { border-color: #fca5a5; }
.dist-btn.is-unsupported:hover { border-color: var(--border-2); }
.dist-btn.is-active,
.dist-btn.is-active:hover {
  border-color: var(--brand);
  box-shadow: inset 0 0 0 1px var(--brand), 0 7px 16px rgba(37, 99, 235, 0.14);
  transform: translateY(-4px);
}
.dist-count { font-weight: 700; }
.dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  display: inline-block;
  flex-shrink: 0;
}
.dot.ok { background: var(--ok); }
.dot.fail { background: var(--fail); }
.dot.warn { background: #d97706; }
.dot.muted { background: #9ca3af; }

.ratio-bar {
  height: 5px;
  border-radius: 999px;
  background: #e5e7eb;
  overflow: hidden;
  display: flex;
  margin-top: 4px;
}
.ratio-bar .seg-pass { background: #374151; }
.ratio-bar .seg-fail { background: var(--fail); }
.ratio-bar .seg-unsup { background: #9ca3af; }

.link-btn {
  border: none;
  background: transparent;
  padding: 0;
  color: var(--brand);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  text-align: left;
}
.link-btn:hover { text-decoration: underline; text-underline-offset: 3px; }

/* Compact anomaly strip */
.anomaly-strip {
  padding: 12px 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.anomaly-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.anomaly-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--ink-2);
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 132px;
  flex-shrink: 0;
}
.anomaly-label.is-fail { color: var(--fail); }
.anomaly-chips {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  flex: 1;
}
.anomaly-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--subtle);
  color: var(--ink-2);
  font-size: 12px;
  cursor: pointer;
  transition: border-color 140ms ease, background-color 140ms ease;
}
.anomaly-chip:hover { border-color: var(--brand); background: var(--brand-soft); color: var(--ink); }
.anomaly-chip strong { font-weight: 700; color: var(--ink); }
.anomaly-chip.is-fail strong { color: var(--fail); }

/* Section Container */
.section {
  padding: 18px 24px 20px;
  overflow: visible;
}
.section-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 13px;
}
.section-head h2 {
  margin: 0;
  font-size: 15.5px;
  font-weight: 700;
  color: var(--ink);
  letter-spacing: -0.01em;
}
.section-hint {
  font-size: 12px;
  color: var(--ink-3);
}

/* 2. 4-Layer Pipeline Health (White cards, dot indicators, single bar accent) */
.pipeline-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  overflow: visible;
}
.layer-card {
  text-align: left;
  width: 100%;
  padding: 13px 15px;
  border-radius: var(--radius);
  border: 1px solid var(--border);
  background: var(--surface);
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 7px;
  transform: translateY(0);
  transition: border-color 140ms ease, box-shadow 160ms ease, transform 160ms ease;
}
.layer-card:hover { border-color: #9ca3af; }
.layer-card.is-active {
  border-color: var(--brand);
  box-shadow: inset 0 0 0 1px var(--brand), 0 8px 18px rgba(37, 99, 235, 0.16);
  transform: translateY(-4px);
}
.layer-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.layer-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--ink);
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.layer-num {
  width: 18px;
  height: 18px;
  border-radius: 5px;
  background: var(--subtle);
  border: 1px solid var(--border);
  color: var(--ink-3);
  font-size: 11px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.layer-status {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--ink-3);
  display: inline-flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
}
.layer-status.is-fail { color: var(--fail); }
.layer-status.is-warn { color: var(--warn); }

.layer-metric {
  display: flex;
  align-items: baseline;
  gap: 6px;
}
.layer-metric strong { font-size: 20px; font-weight: 700; color: var(--ink); line-height: 1.2; }
.layer-metric span { font-size: 12px; color: var(--ink-3); }
.layer-desc { font-size: 12px; color: var(--ink-3); line-height: 1.45; min-height: 34px; }
.layer-bar-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: auto;
}
.layer-bar {
  flex: 1;
  height: 4px;
  border-radius: 999px;
  background: #e5e7eb;
  overflow: hidden;
}
.layer-bar > i { display: block; height: 100%; border-radius: 999px; background: #4b5563; }
.layer-bar.is-fail > i { background: var(--fail); }
.layer-bar.is-ok > i { background: var(--brand); }
.layer-pct { font-size: 11.5px; color: var(--ink-3); font-weight: 500; white-space: nowrap; }

/* 3. Area Action Matrix (3 Clean White Columns: 分区域整改清单) */
.area-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
}
.area-col {
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--subtle);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.area-head {
  padding: 11px 14px;
  background: var(--surface);
  border-bottom: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.area-name { font-size: 13.5px; font-weight: 700; color: var(--ink); }
.area-count { font-size: 12px; color: var(--ink-3); }
.area-list {
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex: 1;
}
.action-item {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.action-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.action-title-wrap {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.prio {
  font-size: 11px;
  font-weight: 700;
  padding: 1px 5px;
  border-radius: 4px;
  border: 1px solid var(--border-2);
  background: var(--subtle);
  color: var(--ink-2);
  flex-shrink: 0;
}
.prio.p0 { border-color: #fca5a5; background: var(--fail-soft); color: var(--fail); }
.action-title { font-size: 13px; font-weight: 600; color: var(--ink); }
.action-hit { font-size: 11.5px; color: var(--ink-3); white-space: nowrap; }
.action-fix { margin: 0; font-size: 12.5px; color: var(--ink-2); line-height: 1.5; }
.seq-row { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; }
.seq-btn {
  padding: 1px 7px;
  border-radius: 5px;
  border: 1px solid var(--border);
  background: var(--subtle);
  color: var(--ink-2);
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  transition: all 120ms ease;
}
.seq-btn:hover { border-color: var(--brand); background: var(--brand-soft); color: var(--brand); }
.seq-btn.is-fail { color: var(--fail); border-color: #fecaca; background: var(--fail-soft); }
.seq-btn.is-fail:hover { background: var(--fail); border-color: var(--fail); color: #ffffff; }
.seq-more { font-size: 11.5px; color: var(--ink-3); }

/* 4. Case Table */
.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}
.tabs { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.tab-btn {
  height: 31px;
  padding: 0 11px;
  border-radius: 7px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--ink-2);
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.tab-btn:hover { border-color: #9ca3af; color: var(--ink); }
.tab-btn.is-active { background: var(--brand); border-color: var(--brand); color: #ffffff; }
.tab-cnt { font-size: 11.5px; opacity: 0.8; }

.toolbar-right { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.select-ctrl {
  height: 31px;
  padding: 0 26px 0 10px;
  border-radius: 7px;
  border: 1px solid var(--border-2);
  background: var(--surface);
  color: var(--ink-2);
  font-size: 12.5px;
  cursor: pointer;
}
.search-wrap { position: relative; display: inline-flex; align-items: center; }
.search-wrap svg { position: absolute; left: 9px; color: var(--ink-3); pointer-events: none; }
.search-input {
  height: 31px;
  width: 210px;
  padding: 0 10px 0 30px;
  border-radius: 7px;
  border: 1px solid var(--border-2);
  background: var(--surface);
  color: var(--ink);
  font-size: 12.5px;
}
.search-input::placeholder { color: #9ca3af; }

.filter-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 12px;
  margin-bottom: 10px;
  border-radius: 7px;
  background: var(--brand-soft);
  color: var(--brand-hover);
  font-size: 12.5px;
}
.filter-bar[hidden] { display: none; }

.table-wrap {
  width: 100%;
  overflow-x: auto;
  border: 1px solid var(--border);
  border-radius: var(--radius);
}
table.cases-table { width: 100%; border-collapse: collapse; min-width: 740px; }
.cases-table th {
  text-align: left;
  padding: 9px 12px;
  font-size: 12px;
  font-weight: 600;
  color: var(--ink-3);
  background: var(--subtle);
  border-bottom: 1px solid var(--border);
  white-space: nowrap;
}
.cases-table td {
  padding: 10px 12px;
  border-bottom: 1px solid #f3f4f6;
  vertical-align: middle;
  font-size: 13px;
}
.cases-table tbody tr { cursor: pointer; transition: background-color 110ms ease; }
.cases-table tbody tr:last-child td { border-bottom: none; }
.cases-table tbody tr:hover { background: #f8fafc; }

.col-seq { width: 62px; font-weight: 600; color: var(--ink-2); }
.col-q { width: 35%; }
.q-title {
  font-weight: 600;
  color: var(--ink);
  line-height: 1.45;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.q-scene { font-size: 11.5px; color: var(--ink-3); margin-top: 2px; display: inline-block; }

.col-verdict { width: 116px; white-space: nowrap; }
.verdict-cell { display: flex; flex-direction: column; gap: 3px; }
.v-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--ink-2);
}
.v-label.is-fail { color: var(--fail); }
.v-sub { font-size: 11px; color: var(--ink-3); padding-left: 13px; }

.col-diag { width: 31%; }
.diag-reason { font-size: 12.5px; color: var(--ink-2); line-height: 1.45; margin-bottom: 4px; }
.diag-tags { display: flex; flex-wrap: wrap; gap: 5px; }
.tag {
  font-size: 11.5px;
  padding: 1px 7px;
  border-radius: 5px;
  border: 1px solid var(--border);
  background: var(--subtle);
  color: var(--ink-2);
}
.tag.is-fail { border-color: #fecaca; background: var(--fail-soft); color: var(--fail); }

.col-metrics { width: 100px; text-align: right; white-space: nowrap; }
.m-time { font-weight: 600; color: var(--ink); font-size: 13px; }
.m-time.is-slow { color: var(--warn); }
.m-chars { font-size: 11.5px; color: var(--ink-3); margin-top: 2px; }

.col-act { width: 102px; text-align: right; white-space: nowrap; }
.shot-icon { color: var(--ink-3); margin-right: 5px; vertical-align: middle; display: inline-flex; }
.open-link {
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--ink-2);
  border-radius: 6px;
  padding: 4px 9px;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.open-link:hover { border-color: var(--brand); color: var(--brand); background: var(--brand-soft); }

.empty-state {
  padding: 32px 16px;
  text-align: center;
  color: var(--ink-3);
  font-size: 13px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}
.empty-state[hidden] { display: none; }
.empty-state p { margin: 0; }
.report-footer { text-align: center; font-size: 12px; color: var(--ink-3); padding: 4px 0 8px; }

/* 5. Centered Detail Modal (Clean monochrome cards, surgical color accents) */
.modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 900;
  background: rgba(17, 24, 39, 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
}
.modal-backdrop[hidden] { display: none; }

.detail-modal {
  width: min(880px, 100%);
  max-height: 86vh;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 12px;
  box-shadow: var(--shadow-modal);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  outline: none;
}
.modal-header {
  flex-shrink: 0;
  padding: 16px 22px 14px;
  border-bottom: 1px solid var(--border);
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
}
.modal-head-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
.modal-title { margin: 0; font-size: 16px; font-weight: 700; color: var(--ink); line-height: 1.4; }
.modal-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font-size: 12.5px; color: var(--ink-3); }
.modal-close-x {
  width: 30px;
  height: 30px;
  border-radius: 7px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--ink-3);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
}
.modal-close-x:hover { background: var(--subtle); color: var(--ink); }

.modal-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 16px 22px 22px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.m-block {
  flex-shrink: 0;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.m-block-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.m-block-head h4 { margin: 0; font-size: 13.5px; font-weight: 700; color: var(--ink); }
.m-block-sub { font-size: 12px; color: var(--ink-3); }

.review-reason { margin: 0; font-size: 13.5px; color: var(--ink); line-height: 1.6; }
.review-quote {
  margin: 0;
  padding: 8px 12px;
  border-radius: 7px;
  background: var(--subtle);
  border: 1px solid var(--border);
  font-size: 12.5px;
  color: var(--ink-2);
}

.m-pipeline {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
}
.mp-node {
  padding: 9px 10px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--surface);
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.mp-name { font-size: 11.5px; color: var(--ink-3); }
.mp-state {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--ink);
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.mp-state.is-fail { color: var(--fail); }
.mp-state.is-warn { color: var(--warn); }
.mp-detail { font-size: 11.5px; color: var(--ink-3); }

.m-issues { display: flex; flex-direction: column; gap: 8px; }
.m-issue {
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--subtle);
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.mi-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.mi-title { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 600; color: var(--ink); }
.mi-area { font-size: 11.5px; color: var(--ink-3); }
.mi-line { margin: 0; font-size: 12.5px; color: var(--ink-2); line-height: 1.55; }
.mi-line strong { color: var(--ink); font-weight: 600; }

/* Answer 6-line clamp (in-place toggle, zero scroll jump) */
.answer-box {
  position: relative;
  font-size: 13px;
  line-height: 1.65;
  color: var(--ink-2);
  overflow-wrap: anywhere;
}
.answer-box.is-clamped { max-height: 146px; overflow: hidden; }
.answer-box.is-clamped::after {
  content: "";
  position: absolute;
  left: 0; right: 0; bottom: 0;
  height: 40px;
  background: linear-gradient(180deg, rgba(255,255,255,0) 0%, #ffffff 92%);
  pointer-events: none;
}
.answer-box h4 { margin: 10px 0 4px; font-size: 13px; font-weight: 700; color: var(--ink); }
.answer-box p { margin: 0 0 8px; }
.answer-box table { width: 100%; border-collapse: collapse; margin: 8px 0; font-size: 12px; }
.answer-box th, .answer-box td { border: 1px solid var(--border); padding: 5px 8px; text-align: left; }
.answer-box th { background: var(--subtle); font-weight: 600; }
.answer-table-wrap { overflow-x: auto; }
.answer-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; }

.shot-card {
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
  cursor: zoom-in;
  max-width: 440px;
}
.shot-card img { display: block; width: 100%; height: auto; max-height: 250px; object-fit: cover; object-position: top; }
.shot-cap {
  padding: 7px 10px;
  font-size: 12px;
  color: var(--ink-3);
  display: flex;
  justify-content: space-between;
  border-top: 1px solid var(--border);
  background: var(--surface);
}

.modal-footer {
  flex-shrink: 0;
  padding: 11px 22px;
  border-top: 1px solid var(--border);
  background: var(--subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.modal-foot-left { display: flex; align-items: center; gap: 10px; font-size: 12px; color: var(--ink-3); }
.modal-foot-right { display: flex; align-items: center; gap: 8px; }

/* Lightbox */
.lightbox {
  position: fixed;
  inset: 0;
  z-index: 1200;
  background: rgba(17, 24, 39, 0.85);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 24px;
  gap: 12px;
}
.lightbox[hidden] { display: none; }
.lightbox img { max-width: min(1100px, 94vw); max-height: 82vh; border-radius: 8px; }
.lightbox-bar { display: flex; align-items: center; gap: 14px; color: #e5e7eb; font-size: 13px; }
.lightbox-close {
  border: 1px solid rgba(255,255,255,0.28);
  background: rgba(255,255,255,0.12);
  color: #ffffff;
  border-radius: 7px;
  padding: 5px 12px;
  cursor: pointer;
  font-size: 12.5px;
}

@media (max-width: 960px) {
  .kpi-grid, .pipeline-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .area-grid, .ai-full-grid { grid-template-columns: 1fr; }
}
@media (max-width: 720px) {
  .page { padding: 12px 12px 32px; }
  .hero-top { flex-wrap: wrap; }
  .hero-top, .hero-body, .section { padding-left: 16px; padding-right: 16px; }
  .exec-box { flex-direction: column; }
  .m-pipeline { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .search-input { width: 100%; }
}

@media print {
  * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
  body { background: #ffffff; font-size: 12px; }
  .page { max-width: none; padding: 0; gap: 12px; }
  .no-print, .modal-backdrop, .lightbox { display: none !important; }
  .card { box-shadow: none; break-inside: avoid; }
  .ai-full[hidden] { display: block !important; }
  .cases-table { min-width: 0; font-size: 11.5px; }
  .col-act { display: none; }
}


/* Color discipline overrides: neutral surfaces, surgical accents only */
.hero-top { flex-wrap: nowrap; }
.hero-meta { flex-wrap: nowrap; white-space: nowrap; overflow: hidden; }
.hero-meta > * { flex: 0 0 auto; }
body { font-variant-numeric: tabular-nums; }
.layer-card.is-active { border-color: var(--brand); box-shadow: inset 0 0 0 1px var(--brand), 0 8px 18px rgba(37, 99, 235, 0.16); transform: translateY(-4px); }
.layer-bar > i, .layer-bar.is-ok > i, .layer-bar.is-fail > i { background: #9ca3af; }
.layer-status.is-fail, .layer-status.is-warn, .mp-state.is-fail, .mp-state.is-warn { color: var(--ink-2); }
.filter-bar { background: var(--subtle); color: var(--ink-2); border: 1px solid var(--border); }
.anomaly-chip:hover { border-color: var(--border-2); background: var(--subtle); color: var(--ink); }
.case-ref { color: var(--brand); border-bottom-color: #bfdbfe; }
.case-ref:hover { color: var(--brand-hover); border-color: var(--brand-hover); }
.txt-fail .case-ref { color: var(--fail); border-bottom-color: #fecaca; }
.detail-modal:focus-visible { outline: none; }
.btn-sm { height: 28px; padding: 0 10px; font-size: 12px; }
.area-empty, .modal-empty, .summary-empty { margin: 0; padding: 6px 0; color: var(--ink-3); font-size: 12px; }
.modal-template { display: none; }
@media (max-width: 720px) {
  .hero-meta { flex-wrap: wrap; white-space: normal; overflow: visible; }
  .anomaly-chips { flex-wrap: nowrap; overflow-x: auto; padding-bottom: 2px; scrollbar-width: none; }
  .anomaly-chips::-webkit-scrollbar { height: 0; }
  .anomaly-chip { flex: 0 0 auto; max-width: 260px; }
  .anomaly-chip span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
}
@media print {
  .hero-meta { flex-wrap: wrap; white-space: normal; overflow: visible; }
  .dist-btn, .dist-btn.is-active, .layer-card, .layer-card.is-active {
    transform: none !important;
    box-shadow: none !important;
  }
}
@media (prefers-reduced-motion: reduce) {
  .dist-btn, .layer-card { transition: none; }
}
`;

const REPORT_SCRIPT = `(function () {
  'use strict';
  var rows = Array.prototype.slice.call(document.querySelectorAll('#cases-tbody tr.case-row'));
  var $tbody = document.getElementById('cases-tbody');
  var $empty = document.getElementById('empty-state');
  var $filterBar = document.getElementById('filter-bar');
  var $filterText = document.getElementById('filter-text');
  var $sceneSelect = document.getElementById('scene-select');
  var $searchInput = document.getElementById('search-input');
  var $pipelineGrid = document.getElementById('pipeline-grid');
  var $backdrop = document.getElementById('modal-backdrop');
  var $modal = document.getElementById('detail-modal');
  var $modalBody = document.getElementById('modal-body');
  var $modalTitle = document.getElementById('modal-title');
  var $modalMeta = document.getElementById('modal-meta');
  var $modalCounter = document.getElementById('modal-counter');
  var $btnPrev = document.getElementById('btn-prev');
  var $btnNext = document.getElementById('btn-next');
  var $lightbox = document.getElementById('lightbox');
  var $lightboxImg = document.getElementById('lightbox-img');
  var $lightboxCaption = document.getElementById('lightbox-caption');
  var state = { verdict: 'all', scene: 'all', layer: null, query: '', modalList: rows, modalIndex: -1 };
  var layerLabels = { prompt: '提示词与输出', rag: '知识库与检索', tool: '工具调度与接口', data: '底层数据与效率' };

  function esc(value) {
    return String(value || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function normalize(value) { return String(value || '').toLowerCase().replace(/\\s+/g, ''); }
  function verdictText(verdict) {
    if (verdict === 'fail') return '未通过';
    if (verdict === 'unsupported' || verdict === 'not_applicable') return '客观不支持';
    if (verdict === 'review') return '待复核';
    if (verdict === 'pass') return '通过';
    return '未判定';
  }
  function dotClass(verdict) {
    if (verdict === 'fail') return 'fail';
    if (verdict === 'pass') return 'ok';
    if (verdict === 'review') return 'warn';
    return 'muted';
  }
  function rowMatches(row) {
    var verdict = row.getAttribute('data-verdict') || '';
    if (state.verdict === 'diff') {
      if (row.getAttribute('data-diff') !== '1') return false;
    } else if (state.verdict === 'unsupported') {
      if (verdict !== 'unsupported' && verdict !== 'not_applicable') return false;
    } else if (state.verdict !== 'all' && verdict !== state.verdict) return false;
    if (state.scene !== 'all' && row.getAttribute('data-scene') !== state.scene) return false;
    if (state.layer) {
      var layers = (row.getAttribute('data-layer') || '').split(/\\s+/).filter(Boolean);
      if (layers.indexOf(state.layer) < 0) return false;
    }
    if (state.query && normalize(row.getAttribute('data-search')).indexOf(normalize(state.query)) < 0) return false;
    return true;
  }
  function applyFilters() {
    var shown = 0;
    rows.forEach(function (row) {
      var ok = rowMatches(row);
      row.hidden = !ok;
      if (ok) shown += 1;
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-verdict]'), function (button) {
      button.classList.toggle('is-active', button.getAttribute('data-verdict') === state.verdict);
    });
    syncDistButtons();
    if ($pipelineGrid) {
      Array.prototype.forEach.call($pipelineGrid.querySelectorAll('.layer-card'), function (card) {
        var active = card.getAttribute('data-layer-filter') === state.layer;
        card.classList.toggle('is-active', active);
        card.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    }
    var parts = [];
    if (state.verdict !== 'all') parts.push('状态：' + (state.verdict === 'diff' ? '规则分歧' : verdictText(state.verdict)));
    if (state.scene !== 'all') parts.push('场景：' + state.scene);
    if (state.layer) parts.push('环节：' + layerLabels[state.layer]);
    if (state.query.trim()) parts.push('搜索：“' + state.query.trim() + '”');
    if ($filterBar) {
      $filterBar.hidden = parts.length === 0;
      if ($filterText) $filterText.textContent = '已筛选 ' + shown + ' / ' + rows.length + ' 条 · ' + parts.join(' · ');
    }
    if ($empty) $empty.hidden = shown !== 0;
  }
  function visibleRows() {
    return rows.filter(function (row) { return !row.hidden; });
  }
  function syncDistButtons() {
    Array.prototype.forEach.call(document.querySelectorAll('.dist-btn[data-jump-filter]'), function (button) {
      var active = button.getAttribute('data-jump-filter') === state.verdict;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }
  function scrollToCases() {
    document.getElementById('cases-section').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function clearFilters() {
    state.verdict = 'all';
    state.scene = 'all';
    state.layer = null;
    state.query = '';
    if ($sceneSelect) $sceneSelect.value = 'all';
    if ($searchInput) $searchInput.value = '';
    applyFilters();
  }
  function modalMeta(row) {
    var verdict = row.getAttribute('data-verdict') || '';
    var label = row.getAttribute('data-verdict-label') || verdictText(verdict);
    var diff = row.getAttribute('data-diff') === '1';
    var meta = '<span class="v-label' + (verdict === 'fail' ? ' is-fail' : '') + '"><span class="dot ' + dotClass(verdict) + '"></span>' + esc(label) + '</span>';
    meta += '<span>·</span><span>' + (diff ? 'AI 与规则分歧' : 'AI 与规则一致') + '</span>';
    meta += '<span>·</span><span>' + esc(row.getAttribute('data-scene')) + '</span>';
    meta += '<span>·</span><span class="num">耗时 ' + esc(row.getAttribute('data-duration')) + '</span>';
    meta += '<span>·</span><span class="num">' + esc(row.getAttribute('data-chars')) + ' 字</span>';
    return meta;
  }
  function bindModal() {
    var toggle = $modalBody.querySelector('.js-answer-toggle');
    if (toggle) {
      toggle.addEventListener('click', function () {
        var box = $modalBody.querySelector('.answer-box');
        if (!box) return;
        var clamped = box.classList.toggle('is-clamped');
        toggle.textContent = clamped ? '展开全文' : '收起全文';
      });
    }
    var shot = $modalBody.querySelector('.js-shot-card');
    if (shot) {
      var openShot = function () {
        var img = shot.querySelector('img');
        if (!img || !img.src) return;
        $lightboxImg.src = img.src;
        $lightboxCaption.textContent = shot.getAttribute('data-caption') || '';
        $lightbox.hidden = false;
      };
      shot.addEventListener('click', openShot);
      shot.addEventListener('keydown', function (event) {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openShot(); }
      });
    }
  }
  function renderModal(row, list, index) {
    var seq = row.getAttribute('data-seq');
    var template = document.getElementById('case-modal-' + seq);
    if (!template) return;
    $modalTitle.textContent = 'Q' + seq + ' · ' + (row.getAttribute('data-title') || '');
    $modalMeta.innerHTML = modalMeta(row);
    $modalBody.innerHTML = '';
    $modalBody.appendChild(template.content.cloneNode(true));
    $modalCounter.textContent = '第 ' + (index + 1) + ' / ' + list.length + ' 条';
    $btnPrev.disabled = index <= 0;
    $btnNext.disabled = index >= list.length - 1;
    state.modalList = list;
    state.modalIndex = index;
    bindModal();
    $modalBody.scrollTop = 0;
  }
  function openModalBySeq(seq) {
    var row = rows.filter(function (item) { return item.getAttribute('data-seq') === String(seq); })[0];
    if (!row) return;
    var list = visibleRows();
    if (list.indexOf(row) < 0) list = rows.slice();
    renderModal(row, list, list.indexOf(row));
    $backdrop.hidden = false;
    document.body.style.overflow = 'hidden';
    $modal.focus({ preventScroll: true });
  }
  function closeModal() {
    $backdrop.hidden = true;
    document.body.style.overflow = '';
    state.modalIndex = -1;
  }
  function stepModal(delta) {
    if ($backdrop.hidden || !state.modalList) return;
    var next = state.modalIndex + delta;
    if (next < 0 || next >= state.modalList.length) return;
    renderModal(state.modalList[next], state.modalList, next);
  }
  function closeLightbox() {
    $lightbox.hidden = true;
    $lightboxImg.removeAttribute('src');
  }

  document.getElementById('btn-print').addEventListener('click', function () { window.print(); });
  var $aiToggle = document.getElementById('btn-ai-toggle');
  var $aiFull = document.getElementById('ai-full');
  $aiToggle.addEventListener('click', function () {
    var expanded = $aiToggle.getAttribute('aria-expanded') === 'true';
    $aiToggle.setAttribute('aria-expanded', String(!expanded));
    $aiFull.hidden = expanded;
  });

  document.getElementById('verdict-tabs').addEventListener('click', function (event) {
    var button = event.target.closest('.tab-btn');
    if (!button) return;
    state.verdict = button.getAttribute('data-verdict') || 'all';
    applyFilters();
    scrollToCases();
  });
  Array.prototype.forEach.call(document.querySelectorAll('[data-jump-filter]'), function (button) {
    button.addEventListener('click', function () {
      var next = button.getAttribute('data-jump-filter') || 'all';
      if (state.verdict === next) {
        state.verdict = 'all';
        applyFilters();
        return;
      }
      state.verdict = next;
      applyFilters();
      scrollToCases();
    });
  });
  if ($pipelineGrid) {
    $pipelineGrid.addEventListener('click', function (event) {
      var card = event.target.closest('.layer-card');
      if (!card) return;
      state.layer = state.layer === card.getAttribute('data-layer-filter') ? null : card.getAttribute('data-layer-filter');
      applyFilters();
      if (state.layer) scrollToCases();
    });
  }
  if ($sceneSelect) $sceneSelect.addEventListener('change', function () { state.scene = $sceneSelect.value; applyFilters(); });
  if ($searchInput) $searchInput.addEventListener('input', function () { state.query = $searchInput.value; applyFilters(); });
  document.getElementById('btn-clear-filters').addEventListener('click', clearFilters);
  var $emptyClear = document.getElementById('btn-clear-empty');
  if ($emptyClear) $emptyClear.addEventListener('click', clearFilters);

  document.addEventListener('click', function (event) {
    var open = event.target.closest ? event.target.closest('[data-open-seq]') : null;
    if (open) { event.preventDefault(); openModalBySeq(open.getAttribute('data-open-seq')); return; }
    var ref = event.target.closest ? event.target.closest('.case-ref') : null;
    if (ref) { event.preventDefault(); openModalBySeq(ref.getAttribute('data-seq')); return; }
    var row = event.target.closest ? event.target.closest('#cases-tbody tr.case-row') : null;
    if (row && !event.target.closest('button,a')) openModalBySeq(row.getAttribute('data-seq'));
  });
  $tbody.addEventListener('keydown', function (event) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    var row = event.target.closest('tr.case-row');
    if (!row) return;
    event.preventDefault();
    openModalBySeq(row.getAttribute('data-seq'));
  });
  document.getElementById('modal-close-x').addEventListener('click', closeModal);
  document.getElementById('btn-close-foot').addEventListener('click', closeModal);
  $btnPrev.addEventListener('click', function () { stepModal(-1); });
  $btnNext.addEventListener('click', function () { stepModal(1); });
  $backdrop.addEventListener('click', function (event) { if (event.target === $backdrop) closeModal(); });
  document.getElementById('lightbox-close').addEventListener('click', closeLightbox);
  $lightbox.addEventListener('click', function (event) { if (event.target === $lightbox) closeLightbox(); });
  document.addEventListener('keydown', function (event) {
    if (!$lightbox.hidden) {
      if (event.key === 'Escape') { event.preventDefault(); closeLightbox(); }
      return;
    }
    if ($backdrop.hidden) return;
    if (event.key === 'Escape') { event.preventDefault(); closeModal(); }
    else if (event.key === 'ArrowLeft') { event.preventDefault(); stepModal(-1); }
    else if (event.key === 'ArrowRight') { event.preventDefault(); stepModal(1); }
  });

  applyFilters();
})();`;

const redactRow = (row: ReportRowView): ReportRowView => ({
  ...row,
  content: redactSensitiveNumbers(row.content),
  answer: redactSensitiveNumbers(row.answer),
  manualReason: redactSensitiveNumbers(row.manualReason),
  autoReason: redactSensitiveNumbers(row.autoReason),
  factReason: redactSensitiveNumbers(row.factReason),
  searchText: redactSensitiveNumbers(row.searchText),
  aiReview: row.aiReview
    ? {
        ...row.aiReview,
        reason: redactSensitiveNumbers(row.aiReview.reason),
        quote: redactSensitiveNumbers(row.aiReview.quote),
      }
    : null,
  screenshots: row.screenshots.map((shot) => ({
    ...shot,
    label: redactSensitiveNumbers(shot.label),
  })),
  actions: row.actions?.map((action) => ({
    ...action,
    title: redactSensitiveNumbers(action.title),
    layerLabel: redactSensitiveNumbers(action.layerLabel),
    evidence: redactSensitiveNumbers(action.evidence),
    suggestion: redactSensitiveNumbers(action.suggestion),
  })),
  pipelineLayers: row.pipelineLayers?.map((layer) => ({
    ...layer,
    label: redactSensitiveNumbers(layer.label),
    status: redactSensitiveNumbers(layer.status),
    metric: redactSensitiveNumbers(layer.metric),
  })),
});

const redactInput = (input: ReportTemplateInput): ReportTemplateInput => ({
  ...input,
  batchLabel: redactSensitiveNumbers(input.batchLabel),
  modelBadge: redactSensitiveNumbers(input.modelBadge),
  rows: input.rows.map(redactRow),
  aiSummary: {
    ...input.aiSummary,
    summary: redactSensitiveNumbers(input.aiSummary.summary),
    highlights: input.aiSummary.highlights.map(redactSensitiveNumbers),
    topIssues: input.aiSummary.topIssues.map(redactSensitiveNumbers),
    suggestions: input.aiSummary.suggestions.map(redactSensitiveNumbers),
  },
  pipelineHealth: input.pipelineHealth
    ? {
        ...input.pipelineHealth,
        layers: input.pipelineHealth.layers.map((layer) => ({
          ...layer,
          label: redactSensitiveNumbers(layer.label),
          status: redactSensitiveNumbers(layer.status),
          bigNumber: redactSensitiveNumbers(layer.bigNumber),
          unit: redactSensitiveNumbers(layer.unit),
          secondary: redactSensitiveNumbers(layer.secondary),
        })),
        actions: input.pipelineHealth.actions.map((action) => ({
          ...action,
          title: redactSensitiveNumbers(action.title),
          suggestion: redactSensitiveNumbers(action.suggestion),
          teamLabel: redactSensitiveNumbers(action.teamLabel),
          teamActionLabel: redactSensitiveNumbers(action.teamActionLabel),
        })),
      }
    : null,
});

export const buildReportHtml = (input: ReportTemplateInput): string => {
  const safeInput = redactInput(input);
  const rows = safeInput.rows
    .slice()
    .sort((left, right) => left.priority - right.priority || left.seq - right.seq);
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(input.batchLabel)} · 智能体实测报告</title>
<style>${REPORT_CSS}</style></head><body><div class="page">
${renderHeader(safeInput)}
${renderHealthSection(safeInput)}
${renderAreasSection(safeInput)}
${renderDetailsSection(safeInput)}
<footer class="report-footer">本报告基于当次测试全链路采证与落库结果自动生成，不含任何登录凭据。结论仅反映本次测试执行情况，不替代现场运维确认。</footer>
</div>
${renderModalTemplates(rows)}
${renderModalSkeleton()}
<script>${REPORT_SCRIPT}</script></body></html>`;
};
