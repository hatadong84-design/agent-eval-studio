export const EFFICIENCY_TIERS = ['simple', 'complex'] as const;
export type EfficiencyTier = (typeof EFFICIENCY_TIERS)[number];

export const EFFICIENCY_TIER_LABELS: Record<EfficiencyTier, string> = {
  simple: '简单查询',
  complex: '复杂场景',
};

export const EFFICIENCY_LIMITS: Record<
  EfficiencyTier,
  { durationMs: number; charCount: number }
> = {
  simple: { durationMs: 5000, charCount: 120 },
  complex: { durationMs: 12000, charCount: 300 },
};

export const EFFICIENCY_BLOAT_FLAGS = [
  'numbered_menu',
  'context_repeat',
  'simple_table_bloat',
] as const;
export type EfficiencyBloatFlag = (typeof EFFICIENCY_BLOAT_FLAGS)[number];

export const EFFICIENCY_BLOAT_FLAG_LABELS: Record<
  EfficiencyBloatFlag,
  string
> = {
  numbered_menu: '编号菜单',
  context_repeat: '重复唠叨',
  simple_table_bloat: '简单查询塞表格',
};

export interface EfficiencyCaseMeta {
  module?: string;
  accessMode?: string;
}

export interface EfficiencyRunInput {
  seq?: number;
  durationMs?: number;
  answer?: string;
  question?: string;
  caseMeta?: EfficiencyCaseMeta;
  trace?: unknown;
}

export interface TestRunEfficiency {
  tier: EfficiencyTier;
  durationMs: number;
  speedOk: boolean;
  charCount: number;
  conciseOk: boolean;
  toolCallCount: number;
  bloatFlags: EfficiencyBloatFlag[];
  hasTrace: boolean;
  seq?: number;
}

export const EFFICIENCY_ISSUE_SUBCAUSES = [
  'answer_too_long',
  'redundant_template',
  'slow_excessive_tools',
  'slow_response',
] as const;
export type EfficiencyIssueSubCause =
  (typeof EFFICIENCY_ISSUE_SUBCAUSES)[number];

export const EFFICIENCY_ISSUE_LABELS: Record<
  EfficiencyIssueSubCause,
  string
> = {
  answer_too_long: '提示词与输出策略 · 回答偏长',
  redundant_template: '提示词与输出策略 · 冗余话术/菜单',
  slow_excessive_tools: '工具编排 · 单轮工具调用过多',
  slow_response: '模型与推理强度 · 响应偏慢',
};

export interface EfficiencyIssue {
  subCause: EfficiencyIssueSubCause;
  label: string;
  evidence: string;
  suggestion: string;
}

export interface EfficiencyIssueGroup {
  subCause: EfficiencyIssueSubCause;
  label: string;
  count: number;
  seqs: number[];
}

export interface TestEfficiencySummary {
  reviewed: number;
  medianDurationMs: number;
  p90DurationMs: number;
  speedPassCount: number;
  speedPassRate: number;
  avgCharCount: number;
  medianCharCount: number;
  concisePassCount: number;
  concisePassRate: number;
  bloatCount: number;
  bloatSeqs: number[];
  traceRunCount: number;
  avgToolCalls: number | null;
}

export interface TestEfficiencyComparison {
  baseline: TestEfficiencySummary;
  current: TestEfficiencySummary;
  medianDurationPct: number | null;
  p90DurationPct: number | null;
  avgCharPct: number | null;
  speedPassRateDelta: number;
  concisePassRateDelta: number;
  bloatCountDelta: number;
}

const COMPLEX_MODULES = new Set(['knowledge', 'overview', 'energy']);
const COMPLEX_QUESTION_PATTERN =
  /趋势|曲线|对比|排查|原因|分析|方案|总结|巡检|策略|过去|本周|本月|上周|历史|异常|隐患|所有|全部|整条路/u;
const NUMBERED_MENU_PATTERN =
  /回个数字|给我个编号|要推进的话|请回编号|回复编号|选一个.*编号|你点头/u;
const CONTEXT_REPEAT_PATTERN =
  /第\s*[三四五六七八九十\d]+\s*次|不再重复|连着问/u;
const MARKDOWN_TABLE_PATTERN = /\|.+\|\s*\n\s*\|[-:\s|]+\|/u;
const TABULAR_LINE_PATTERN = /\S\t+\S/u;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

export const detectEfficiencyTier = (
  question: string,
  caseMeta?: EfficiencyCaseMeta,
): EfficiencyTier => {
  const module = (caseMeta?.module ?? '').trim().toLowerCase();
  if (COMPLEX_MODULES.has(module)) return 'complex';
  if ((caseMeta?.accessMode ?? '').trim().toLowerCase() === 'write') {
    return 'complex';
  }
  return COMPLEX_QUESTION_PATTERN.test(question) ? 'complex' : 'simple';
};

export const countEffectiveChars = (answer: string): number =>
  answer.replace(/\s+/gu, '').length;

const readTrace = (
  trace: unknown,
): { hasTrace: boolean; toolCallCount: number } => {
  if (!isRecord(trace)) return { hasTrace: false, toolCallCount: 0 };
  const toolCalls = Array.isArray(trace.toolCalls) ? trace.toolCalls : [];
  return { hasTrace: true, toolCallCount: toolCalls.length };
};

export const deriveEfficiencyIssues = (
  efficiency: TestRunEfficiency,
): EfficiencyIssue[] => {
  const issues: EfficiencyIssue[] = [];
  const limits = EFFICIENCY_LIMITS[efficiency.tier];
  const tierLabel = efficiency.tier === 'simple' ? '简单问题' : '复杂场景';
  if (!efficiency.conciseOk) {
    const ratio =
      limits.charCount > 0
        ? (efficiency.charCount / limits.charCount).toFixed(1)
        : '—';
    issues.push({
      subCause: 'answer_too_long',
      label: EFFICIENCY_ISSUE_LABELS.answer_too_long,
      evidence: `${tierLabel}回复 ${efficiency.charCount} 字（超过 ${limits.charCount} 字上限 ${ratio} 倍）`,
      suggestion: '收紧系统提示词回复字数上限，改为先给结论再按需补充',
    });
  }
  if (efficiency.bloatFlags.length > 0) {
    const flags = efficiency.bloatFlags
      .map((flag) => `「${EFFICIENCY_BLOAT_FLAG_LABELS[flag]}」`)
      .join('');
    issues.push({
      subCause: 'redundant_template',
      label: EFFICIENCY_ISSUE_LABELS.redundant_template,
      evidence: `命中${flags}`,
      suggestion: '在提示词中禁止末尾自动附带编号选项菜单，删除重复提问与内部上下文复述',
    });
  }
  if (!efficiency.speedOk) {
    const duration = formatEfficiencySeconds(efficiency.durationMs);
    const toolText = efficiency.hasTrace
      ? `单轮调用 ${efficiency.toolCallCount} 次工具`
      : '无调用过程记录';
    if (efficiency.hasTrace && efficiency.toolCallCount >= 4) {
      issues.push({
        subCause: 'slow_excessive_tools',
        label: EFFICIENCY_ISSUE_LABELS.slow_excessive_tools,
        evidence: `耗时 ${duration}，${toolText}（${tierLabel}上限 ${formatEfficiencySeconds(limits.durationMs)}）`,
        suggestion: '减少同类工具重复查询，合并可并行的读取，或尝试更低推理强度/更轻量模型',
      });
    } else {
      issues.push({
        subCause: 'slow_response',
        label: EFFICIENCY_ISSUE_LABELS.slow_response,
        evidence: `耗时 ${duration}，${toolText}（${tierLabel}上限 ${formatEfficiencySeconds(limits.durationMs)}）`,
        suggestion: '尝试更低推理强度或更轻量模型，并压缩首轮思考与工具选择耗时',
      });
    }
  }
  return issues;
};

const EFFICIENCY_ISSUE_ORDER = new Map(
  EFFICIENCY_ISSUE_SUBCAUSES.map((item, index) => [item, index] as const),
);

export const aggregateEfficiencyIssues = (
  items: TestRunEfficiency[],
): EfficiencyIssueGroup[] => {
  const groups = new Map<EfficiencyIssueSubCause, EfficiencyIssueGroup>();
  for (const item of items) {
    const seq = Number(item.seq);
    if (!Number.isFinite(seq)) continue;
    for (const issue of deriveEfficiencyIssues(item)) {
      const group = groups.get(issue.subCause) ?? {
        subCause: issue.subCause,
        label: issue.label,
        count: 0,
        seqs: [],
      };
      if (!group.seqs.includes(seq)) {
        group.seqs.push(seq);
        group.count += 1;
      }
      groups.set(issue.subCause, group);
    }
  }
  return Array.from(groups.values())
    .map((group) => ({
      ...group,
      seqs: [...group.seqs].sort((left, right) => left - right),
    }))
    .sort(
      (left, right) =>
        right.count - left.count ||
        (EFFICIENCY_ISSUE_ORDER.get(left.subCause) ?? 0) -
          (EFFICIENCY_ISSUE_ORDER.get(right.subCause) ?? 0),
    );
};

export const evaluateEfficiency = (
  input: EfficiencyRunInput,
): TestRunEfficiency => {
  const answer = input.answer ?? '';
  const durationMs = Math.max(0, Number(input.durationMs) || 0);
  const tier = detectEfficiencyTier(input.question ?? '', input.caseMeta);
  const limits = EFFICIENCY_LIMITS[tier];
  const charCount = countEffectiveChars(answer);
  const bloatFlags: EfficiencyBloatFlag[] = [];
  if (NUMBERED_MENU_PATTERN.test(answer)) bloatFlags.push('numbered_menu');
  if (CONTEXT_REPEAT_PATTERN.test(answer)) bloatFlags.push('context_repeat');
  if (
    tier === 'simple' &&
    (MARKDOWN_TABLE_PATTERN.test(answer) || TABULAR_LINE_PATTERN.test(answer))
  ) {
    bloatFlags.push('simple_table_bloat');
  }
  const trace = readTrace(input.trace);
  return {
    tier,
    durationMs,
    speedOk: durationMs <= limits.durationMs,
    charCount,
    conciseOk: charCount <= limits.charCount,
    toolCallCount: trace.toolCallCount,
    bloatFlags,
    hasTrace: trace.hasTrace,
    ...(Number.isFinite(input.seq) ? { seq: Number(input.seq) } : {}),
  };
};

const median = (values: number[]): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
};

export const percentile = (values: number[], ratio: number): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const clamped = Math.min(1, Math.max(0, ratio));
  const rank = Math.ceil(clamped * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))];
};

export const summarizeEfficiency = (
  items: TestRunEfficiency[],
): TestEfficiencySummary | null => {
  if (items.length === 0) return null;
  const total = items.length;
  const durations = items.map((item) => Math.max(0, item.durationMs));
  const charCounts = items.map((item) => Math.max(0, item.charCount));
  const speedPassCount = items.filter((item) => item.speedOk).length;
  const concisePassCount = items.filter((item) => item.conciseOk).length;
  const traceItems = items.filter((item) => item.hasTrace);
  const bloatSeqs = Array.from(
    new Set(
      items
        .filter((item) => item.bloatFlags.length > 0)
        .map((item) => item.seq)
        .filter((seq): seq is number => Number.isFinite(seq)),
    ),
  ).sort((left, right) => left - right);
  const totalChars = charCounts.reduce((sum, value) => sum + value, 0);
  const totalToolCalls = traceItems.reduce(
    (sum, item) => sum + item.toolCallCount,
    0,
  );
  return {
    reviewed: total,
    medianDurationMs: Math.round(median(durations)),
    p90DurationMs: Math.round(percentile(durations, 0.9)),
    speedPassCount,
    speedPassRate: speedPassCount / total,
    avgCharCount: Math.round(totalChars / total),
    medianCharCount: Math.round(median(charCounts)),
    concisePassCount,
    concisePassRate: concisePassCount / total,
    bloatCount: items.filter((item) => item.bloatFlags.length > 0).length,
    bloatSeqs,
    traceRunCount: traceItems.length,
    avgToolCalls:
      traceItems.length > 0
        ? Math.round((totalToolCalls / traceItems.length) * 10) / 10
        : null,
  };
};

export const calculateChangeRate = (
  before: number,
  after: number,
): number | null => {
  if (before === 0) return after === 0 ? 0 : null;
  return (after - before) / before;
};

export const buildEfficiencyComparison = (
  baseline: TestEfficiencySummary | null,
  current: TestEfficiencySummary | null,
): TestEfficiencyComparison | null => {
  if (!baseline || !current) return null;
  return {
    baseline,
    current,
    medianDurationPct: calculateChangeRate(
      baseline.medianDurationMs,
      current.medianDurationMs,
    ),
    p90DurationPct: calculateChangeRate(
      baseline.p90DurationMs,
      current.p90DurationMs,
    ),
    avgCharPct: calculateChangeRate(
      baseline.avgCharCount,
      current.avgCharCount,
    ),
    speedPassRateDelta: current.speedPassRate - baseline.speedPassRate,
    concisePassRateDelta:
      current.concisePassRate - baseline.concisePassRate,
    bloatCountDelta: current.bloatCount - baseline.bloatCount,
  };
};

export const formatEfficiencySeconds = (durationMs: number): string =>
  `${(Math.max(0, durationMs) / 1000).toFixed(1)}s`;
