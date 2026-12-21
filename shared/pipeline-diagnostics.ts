import {
  AI_REVIEW_SUB_CAUSE_LABELS,
  isAiReviewDimensionsAllPass,
  isLegacyIncompleteDiagnosis,
  resolveAiReviewCause,
  type AiReviewDiagnostics,
  type TestRunTrace,
  type TestTraceEvidence,
  type TestTraceToolCall,
} from './test-bench.interface';
import {
  EFFICIENCY_LIMITS,
  deriveEfficiencyIssues,
  evaluateEfficiency,
  formatEfficiencySeconds,
  type EfficiencyCaseMeta,
  type EfficiencyIssue,
  type TestRunEfficiency,
} from './efficiency-metrics';

export const PIPELINE_LAYER_KEYS = [
  'prompt_output',
  'knowledge_rag',
  'tool_api',
  'data_efficiency',
] as const;
export type PipelineLayerKey = (typeof PIPELINE_LAYER_KEYS)[number];

export const PIPELINE_LAYER_LABELS: Record<PipelineLayerKey, string> = {
  prompt_output: '提示词与输出',
  knowledge_rag: '知识库与检索',
  tool_api: '工具调度与接口',
  data_efficiency: '底层数据与效率',
};

export const PIPELINE_TEAMS = [
  'prompt_orchestration',
  'tool_backend',
  'data_model',
  'knowledge_ops',
] as const;
export type PipelineTeam = (typeof PIPELINE_TEAMS)[number];

export const PIPELINE_TEAM_LABELS: Record<PipelineTeam, string> = {
  prompt_orchestration: '提示词与编排',
  tool_backend: '后端与工具接口',
  data_model: '平台数据与模型',
  knowledge_ops: '知识库与检索',
};

export const PIPELINE_TEAM_ACTION_LABELS: Record<PipelineTeam, string> = {
  prompt_orchestration: '提示词与编排优化',
  tool_backend: '后端与工具接口研发',
  data_model: '平台数据与模型调优',
  knowledge_ops: '知识库与检索运营',
};

export const resolvePipelineTeamDisplay = (
  teamLabel: string,
  teamActionLabel: string,
): string => {
  const team = (teamLabel || '').trim();
  const action = (teamActionLabel || '').trim();
  if (!team) return action;
  if (!action) return team;
  if (team === action || action.includes(team)) return action;
  if (team.includes(action)) return team;
  return action;
};

export const PIPELINE_TEAM_BY_LAYER: Record<PipelineLayerKey, PipelineTeam> = {
  prompt_output: 'prompt_orchestration',
  knowledge_rag: 'knowledge_ops',
  tool_api: 'tool_backend',
  data_efficiency: 'data_model',
};

export type PipelineTone = 'pass' | 'warn' | 'risk' | 'info' | 'muted';
export type PipelinePriority = 'P0' | 'P1' | 'P2';

export interface PipelineLayerNode {
  key: PipelineLayerKey;
  index: number;
  label: string;
  team: PipelineTeam;
  teamLabel: string;
  status: string;
  tone: PipelineTone;
  metric: string;
  issue: boolean;
  healthy: boolean;
}

export interface PipelineAction {
  key: string;
  layer: PipelineLayerKey;
  layerLabel: string;
  title: string;
  team: PipelineTeam;
  teamLabel: string;
  teamActionLabel: string;
  teamDisplayLabel: string;
  evidence: string;
  suggestion: string;
  priority: PipelinePriority;
}

export interface RunPipelineHealth {
  layers: PipelineLayerNode[];
  actions: PipelineAction[];
  legacyUpgradeRequired: boolean;
  overallStatus: 'healthy' | 'legacy' | 'issue';
  headline: string;
  evidence: TestTraceEvidence;
}

export interface PipelineDiagnosticsInput {
  seq?: number;
  answer?: string;
  durationMs?: number;
  question?: string;
  caseMeta?: EfficiencyCaseMeta;
  efficiency?: TestRunEfficiency | null;
  trace?: TestRunTrace | null;
  diagnostics?: AiReviewDiagnostics | null;
}

export interface BatchPipelineLayerSummary {
  key: PipelineLayerKey;
  index: number;
  label: string;
  team: PipelineTeam;
  teamLabel: string;
  status: string;
  tone: PipelineTone;
  bigNumber: string;
  unit: string;
  secondary: string;
  issueCount: number;
  issueSeqs: number[];
  total: number;
  healthyRatio: number;
}

export interface BatchPipelineActionGroup {
  key: string;
  team: PipelineTeam;
  teamLabel: string;
  teamActionLabel: string;
  teamDisplayLabel: string;
  layer: PipelineLayerKey;
  layerLabel: string;
  title: string;
  count: number;
  seqs: number[];
  suggestion: string;
  priority: PipelinePriority;
}

export interface BatchPipelineHealth {
  reviewed: number;
  layers: BatchPipelineLayerSummary[];
  actions: BatchPipelineActionGroup[];
  legacyUpgradeCount: number;
}

interface NormalizedRun {
  input: PipelineDiagnosticsInput;
  efficiency: TestRunEfficiency;
  trace: TestRunTrace | null;
  health: RunPipelineHealth;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const textOf = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : '';

const uniqText = (values: Array<string | undefined | null>): string => {
  const seen = new Set<string>();
  for (const value of values) {
    const text = textOf(value);
    if (text) seen.add(text);
  }
  return Array.from(seen).join('；');
};

const decimal = (value: number, digits = 1): string =>
  Number.isFinite(value) ? value.toFixed(digits) : '—';

const percent = (value: number): string =>
  Number.isFinite(value) ? `${Math.round(value * 100)}%` : '—';

const median = (values: number[]): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
};

const p90 = (values: number[]): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.max(0, Math.ceil(sorted.length * 0.9) - 1)];
};

const toolCallsOf = (trace: TestRunTrace | null): TestTraceToolCall[] =>
  Array.isArray(trace?.toolCalls) ? trace.toolCalls : [];

const retrievalContextsOf = (trace: TestRunTrace | null) =>
  Array.isArray(trace?.retrievalContexts) ? trace.retrievalContexts : [];

const toolFailed = (call: TestTraceToolCall): boolean =>
  /error|fail|timeout|denied|reject|abort/i.test(textOf(call.status)) ||
  /失败|超时|异常|拒绝/.test(textOf(call.status));

const toolSuccess = (call: TestTraceToolCall): boolean =>
  /success|succeed|ok|completed|pass|done/i.test(textOf(call.status)) ||
  /成功|完成|通过/.test(textOf(call.status));

const maxRetrievalScore = (trace: TestRunTrace | null): number | null => {
  const scores = retrievalContextsOf(trace)
    .map((item) => item.score)
    .filter((score): score is number => typeof score === 'number' && Number.isFinite(score));
  return scores.length > 0 ? Math.max(...scores) : null;
};

const efficiencyOf = (input: PipelineDiagnosticsInput): TestRunEfficiency =>
  input.efficiency ??
  evaluateEfficiency({
    seq: input.seq,
    durationMs: input.durationMs,
    answer: input.answer,
    question: input.question,
    caseMeta: input.caseMeta,
    trace: input.trace,
  });

const findEfficiencyIssue = (
  issues: EfficiencyIssue[],
  subCause: EfficiencyIssue['subCause'],
): EfficiencyIssue | undefined => issues.find((issue) => issue.subCause === subCause);

const subCauseLabel = (
  cause: ReturnType<typeof resolveAiReviewCause> | null,
  fallback: string,
): string =>
  cause?.subCause && cause.subCause !== 'none'
    ? AI_REVIEW_SUB_CAUSE_LABELS[cause.subCause]
    : fallback;

const evidenceOf = (
  diagnostics: AiReviewDiagnostics | null,
  trace: TestRunTrace | null,
): TestTraceEvidence =>
  diagnostics?.evidence ?? trace?.evidence ?? 'blackbox';

const layerTeam = (key: PipelineLayerKey): PipelineTeam =>
  PIPELINE_TEAM_BY_LAYER[key];

const issueAction = (
  layer: PipelineLayerKey,
  title: string,
  evidence: string,
  suggestion: string,
  priority: PipelinePriority,
): PipelineAction => {
  const team = layerTeam(layer);
  const teamLabel = PIPELINE_TEAM_LABELS[team];
  const teamActionLabel = PIPELINE_TEAM_ACTION_LABELS[team];
  return {
    key: `${layer}:${title}`,
    layer,
    layerLabel: PIPELINE_LAYER_LABELS[layer],
    title,
    team,
    teamLabel,
    teamActionLabel,
    teamDisplayLabel: resolvePipelineTeamDisplay(teamLabel, teamActionLabel),
    evidence,
    suggestion,
    priority,
  };
};

const resolvePromptLayer = (
  input: PipelineDiagnosticsInput,
  diagnostics: AiReviewDiagnostics | null,
  efficiency: TestRunEfficiency,
  efficiencyIssues: EfficiencyIssue[],
  legacyAllPass: boolean,
): { layer: PipelineLayerNode; action: PipelineAction | null } => {
  const cause = diagnostics ? resolveAiReviewCause(diagnostics) : null;
  const promptCause =
    !legacyAllPass &&
    cause !== null &&
    (cause.causeGroup === 'prompt_context' || cause.causeGroup === 'model_reasoning');
  const tooLong = findEfficiencyIssue(efficiencyIssues, 'answer_too_long');
  const redundant = findEfficiencyIssue(efficiencyIssues, 'redundant_template');
  const limits = EFFICIENCY_LIMITS[efficiency.tier];
  const tiers = efficiency.tier === 'simple' ? '简单问题' : '复杂场景';
  const ratio = decimal(efficiency.charCount / limits.charCount);
  const flags = efficiency.bloatFlags.map((flag) => {
    if (flag === 'numbered_menu') return '编号菜单';
    if (flag === 'context_repeat') return '重复唠叨';
    return '简单查询塞表格';
  });
  const subLabel = subCauseLabel(
    cause,
    cause?.causeGroup === 'model_reasoning' ? '模型推理异常' : '上下文异常',
  );
  const status = promptCause
    ? cause?.causeGroup === 'model_reasoning'
      ? '模型异常'
      : '上下文异常'
    : tooLong && redundant
      ? '偏长·冗余'
      : tooLong
        ? '偏长'
        : redundant
          ? '冗余模板'
          : '精简达标';
  const metricParts = [
    efficiency.charCount > 0
      ? tooLong
        ? `${efficiency.charCount} 字（超 ${ratio} 倍）`
        : `${efficiency.charCount} 字（≤${limits.charCount}）`
      : '字数待采集',
  ];
  if (flags.length > 0) metricParts.push(flags.join('/'));
  if (promptCause) metricParts.push(subLabel);
  const issue = Boolean(promptCause || tooLong || redundant);
  const tone: PipelineTone = !issue
    ? 'pass'
    : tooLong && redundant
      ? 'risk'
      : 'warn';
  const title = promptCause
    ? subLabel
    : tooLong && redundant
      ? '回答偏长且冗余'
      : tooLong
        ? '回答偏长'
        : '冗余话术';
  const action = issue
    ? issueAction(
        'prompt_output',
        title,
        uniqText([
          promptCause ? diagnostics?.basis : '',
          ...(promptCause ? diagnostics?.shortcomings ?? [] : []),
          tooLong?.evidence,
          redundant?.evidence,
        ]) || `${tiers}回答 ${efficiency.charCount} 字，命中${flags.join('、') || subLabel}`,
        uniqText([
          promptCause ? diagnostics?.suggestion : '',
          tooLong?.suggestion,
          redundant?.suggestion,
        ]) ||
          '收紧系统提示词，先给结论再按需补充，并移除末尾编号菜单与重复话术',
        'P1',
      )
    : null;
  return {
    layer: {
      key: 'prompt_output',
      index: 1,
      label: PIPELINE_LAYER_LABELS.prompt_output,
      team: layerTeam('prompt_output'),
      teamLabel: PIPELINE_TEAM_LABELS[layerTeam('prompt_output')],
      status,
      tone,
      metric: metricParts.join(' · '),
      issue,
      healthy: !issue,
    },
    action,
  };
};

const resolveKnowledgeLayer = (
  diagnostics: AiReviewDiagnostics | null,
  trace: TestRunTrace | null,
  legacyAllPass: boolean,
): { layer: PipelineLayerNode; action: PipelineAction | null } => {
  const cause = diagnostics ? resolveAiReviewCause(diagnostics) : null;
  const knowledgeCause =
    !legacyAllPass && cause !== null && cause.causeGroup === 'knowledge_rag';
  const contexts = retrievalContextsOf(trace);
  const hasProcess = trace?.evidence === 'trace';
  const highest = maxRetrievalScore(trace);
  const retrievalMetric =
    contexts.length > 0
      ? `召回 ${contexts.length} 条 · 最高 ${highest === null ? '—' : highest.toFixed(3)}`
      : '召回未命中';
  const isContentGap = cause?.subCause === 'kb_content_gap';
  const status = knowledgeCause
    ? isContentGap
      ? '知识库缺漏'
      : '检索召回不足'
    : !hasProcess
      ? '未采集过程'
      : contexts.length > 0
        ? '已命中'
        : '无需检索';
  const metric = knowledgeCause
    ? isContentGap
      ? '文档内容缺失'
      : retrievalMetric
    : !hasProcess
      ? '历史黑盒记录'
      : contexts.length > 0
        ? retrievalMetric
        : '实时设备直查';
  const issue = knowledgeCause;
  const tone: PipelineTone = issue
    ? 'warn'
    : status === '已命中'
      ? 'info'
      : 'muted';
  const action = issue
    ? issueAction(
        'knowledge_rag',
        status,
        uniqText([diagnostics?.basis, ...(diagnostics?.shortcomings ?? []), metric]) ||
          '知识库检索未命中或文档内容不足',
        diagnostics?.suggestion ||
          (isContentGap
            ? '补充缺失知识文档并更新过期内容'
            : '优化检索词、召回阈值与知识切片，补充同义表达'),
        'P1',
      )
    : null;
  return {
    layer: {
      key: 'knowledge_rag',
      index: 2,
      label: PIPELINE_LAYER_LABELS.knowledge_rag,
      team: layerTeam('knowledge_rag'),
      teamLabel: PIPELINE_TEAM_LABELS[layerTeam('knowledge_rag')],
      status,
      tone,
      metric,
      issue,
      healthy: !issue && status === '已命中',
    },
    action,
  };
};

const resolveToolLayer = (
  diagnostics: AiReviewDiagnostics | null,
  trace: TestRunTrace | null,
  efficiencyIssues: EfficiencyIssue[],
  legacyAllPass: boolean,
): { layer: PipelineLayerNode; action: PipelineAction | null } => {
  const cause = diagnostics ? resolveAiReviewCause(diagnostics) : null;
  const toolCause =
    !legacyAllPass && cause !== null && cause.causeGroup === 'tool_api';
  const toolCalls = toolCallsOf(trace);
  const count = toolCalls.length;
  const failed = toolCalls.some(toolFailed);
  const allSuccess = count > 0 && toolCalls.every(toolSuccess);
  const tooMany = findEfficiencyIssue(efficiencyIssues, 'slow_excessive_tools');
  const subLabel = subCauseLabel(cause, '接口异常');
  const capabilityGap = cause?.subCause === 'api_capability_gap';
  const subMetric = capabilityGap
    ? '缺累计/聚合字段'
    : cause?.subCause === 'tool_call_error'
      ? '调用失败'
      : cause?.subCause === 'tool_wrong_choice'
        ? '选错工具'
        : cause?.subCause === 'tool_bad_args'
          ? '传参错误'
          : subLabel;
  const status = toolCause
    ? capabilityGap
      ? '缺字段'
      : '接口异常'
    : failed
      ? '接口异常'
      : tooMany
        ? '调用偏多'
        : count > 0
          ? '正常'
          : '未调用';
  const metric = toolCause
    ? `调用 ${count} 次 · ${subMetric}`
    : failed
      ? `调用 ${count} 次 · 有失败`
      : tooMany
        ? `单轮调用 ${count} 次`
        : count > 0
          ? `调用 ${count} 次 · ${allSuccess ? '成功' : '无异常'}`
          : '纯问答直出';
  const issue = Boolean(toolCause || failed || tooMany);
  const tone: PipelineTone = !issue
    ? count > 0
      ? 'pass'
      : 'muted'
    : tooMany
      ? 'risk'
      : 'warn';
  const title = toolCause
    ? capabilityGap
      ? '接口缺字段'
      : subLabel
    : failed
      ? '工具调用失败'
      : '工具调用偏多';
  const suggestion = capabilityGap
    ? '补充缺失字段或聚合接口，避免让模型用实时读数拼累计值'
    : failed
      ? '修复失败工具调用，增加超时重试与降级返回'
      : tooMany
        ? '减少同类工具重复查询，合并可并行的读取'
        : '检查工具选择与参数，减少无效调用';
  const action = issue
    ? issueAction(
        'tool_api',
        title,
        uniqText([
          toolCause ? diagnostics?.basis : '',
          ...(toolCause ? diagnostics?.shortcomings ?? [] : []),
          tooMany?.evidence,
          failed ? `工具调用失败 ${count} 次` : '',
        ]) || metric,
        (toolCause ? diagnostics?.suggestion : '') ||
          tooMany?.suggestion ||
          suggestion,
        'P1',
      )
    : null;
  return {
    layer: {
      key: 'tool_api',
      index: 3,
      label: PIPELINE_LAYER_LABELS.tool_api,
      team: layerTeam('tool_api'),
      teamLabel: PIPELINE_TEAM_LABELS[layerTeam('tool_api')],
      status,
      tone,
      metric,
      issue,
      healthy: !issue && count > 0,
    },
    action,
  };
};

const resolveDataLayer = (
  diagnostics: AiReviewDiagnostics | null,
  efficiency: TestRunEfficiency,
  efficiencyIssues: EfficiencyIssue[],
  legacyAllPass: boolean,
): { layer: PipelineLayerNode; action: PipelineAction | null } => {
  const cause = diagnostics ? resolveAiReviewCause(diagnostics) : null;
  const dataCause =
    !legacyAllPass &&
    cause !== null &&
    cause.causeGroup === 'data_hardware' &&
    (diagnostics?.primary_cause === 'platform_data' ||
      cause.subCause === 'telemetry_gap' ||
      cause.subCause === 'telemetry_delay' ||
      cause.subCause === 'hardware_limit');
  const slow = findEfficiencyIssue(efficiencyIssues, 'slow_response');
  const toolSlow = findEfficiencyIssue(
    efficiencyIssues,
    'slow_excessive_tools',
  );
  const limits = EFFICIENCY_LIMITS[efficiency.tier];
  const duration = formatEfficiencySeconds(efficiency.durationMs);
  const overLimit = efficiency.durationMs > limits.durationMs;
  const hardware = cause?.subCause === 'hardware_limit';
  const status = dataCause
    ? hardware
      ? '硬件边界'
      : '数据异常'
    : slow
      ? '响应偏慢'
      : overLimit && toolSlow
        ? '多轮调用拖慢'
        : efficiency.durationMs <= limits.durationMs / 2
          ? '高效达标'
          : '正常';
  const metric = dataCause
    ? hardware
      ? '硬件物理能力边界'
      : subCauseLabel(cause, '遥测延迟/断档')
    : overLimit
      ? `耗时 ${duration}（>${limits.durationMs / 1000}s）${
          toolSlow && !slow ? ' · 受多轮调用拖慢' : ''
        }`
      : `耗时 ${duration}（≤${limits.durationMs / 1000}s）`;
  const issue = Boolean(dataCause || slow);
  const tone: PipelineTone = !issue
    ? overLimit && toolSlow
      ? 'warn'
      : 'pass'
    : slow
      ? 'risk'
      : 'warn';
  const title = dataCause
    ? hardware
      ? '硬件能力边界'
      : '底层数据异常'
    : '响应偏慢';
  const action = issue
    ? issueAction(
        'data_efficiency',
        title,
        uniqText([
          dataCause ? diagnostics?.basis : '',
          ...(dataCause ? diagnostics?.shortcomings ?? [] : []),
          slow?.evidence,
        ]) || metric,
        (dataCause ? diagnostics?.suggestion : '') ||
          slow?.suggestion ||
          '补齐遥测采集与缓存，明确数据延迟/断档口径，并在回答中说明数据时间',
        'P1',
      )
    : null;
  return {
    layer: {
      key: 'data_efficiency',
      index: 4,
      label: PIPELINE_LAYER_LABELS.data_efficiency,
      team: layerTeam('data_efficiency'),
      teamLabel: PIPELINE_TEAM_LABELS[layerTeam('data_efficiency')],
      status,
      tone,
      metric,
      issue,
      healthy: !issue,
    },
    action,
  };
};

export const deriveRunPipelineHealth = (
  input: PipelineDiagnosticsInput,
): RunPipelineHealth => {
  const diagnostics = input.diagnostics ?? null;
  const trace = input.trace ?? null;
  const efficiency = efficiencyOf(input);
  const efficiencyIssues = deriveEfficiencyIssues(efficiency);
  const legacyAllPass =
    isLegacyIncompleteDiagnosis(diagnostics) &&
    isAiReviewDimensionsAllPass(diagnostics);
  const prompt = resolvePromptLayer(
    input,
    diagnostics,
    efficiency,
    efficiencyIssues,
    legacyAllPass,
  );
  const knowledge = resolveKnowledgeLayer(diagnostics, trace, legacyAllPass);
  const tool = resolveToolLayer(
    diagnostics,
    trace,
    efficiencyIssues,
    legacyAllPass,
  );
  const data = resolveDataLayer(
    diagnostics,
    efficiency,
    efficiencyIssues,
    legacyAllPass,
  );
  const actions = [prompt.action, knowledge.action, tool.action, data.action].filter(
    (action): action is PipelineAction => action !== null,
  );
  const overallStatus = legacyAllPass
    ? 'legacy'
    : actions.length > 0
      ? 'issue'
      : 'healthy';
  return {
    layers: [prompt.layer, knowledge.layer, tool.layer, data.layer],
    actions,
    legacyUpgradeRequired: legacyAllPass,
    overallStatus,
    headline: legacyAllPass
      ? '旧版复核 · 缺具体明细'
      : actions[0]?.title ?? '全链路正常',
    evidence: evidenceOf(diagnostics, trace),
  };
};

export const aggregateBatchPipelineHealth = (
  inputs: PipelineDiagnosticsInput[],
): BatchPipelineHealth | null => {
  if (inputs.length === 0) return null;
  const normalized: NormalizedRun[] = inputs.map((input) => ({
    input,
    efficiency: efficiencyOf(input),
    trace: input.trace ?? null,
    health: deriveRunPipelineHealth(input),
  }));
  const total = normalized.length;
  const legacyUpgradeCount = normalized.filter(
    (item) => item.health.legacyUpgradeRequired,
  ).length;
  const actions = new Map<string, BatchPipelineActionGroup>();
  for (const item of normalized) {
    const seq = Number(item.input.seq) || 0;
    for (const action of item.health.actions) {
      const key = `${action.team}:${action.layer}:${action.title}`;
      const teamLabel = PIPELINE_TEAM_LABELS[action.team];
      const teamActionLabel = PIPELINE_TEAM_ACTION_LABELS[action.team];
      const group = actions.get(key) ?? {
        key,
        team: action.team,
        teamLabel,
        teamActionLabel,
        teamDisplayLabel: resolvePipelineTeamDisplay(teamLabel, teamActionLabel),
        layer: action.layer,
        layerLabel: action.layerLabel,
        title: action.title,
        count: 0,
        seqs: [],
        suggestion: action.suggestion,
        priority: 'P2',
      };
      if (seq > 0 && !group.seqs.includes(seq)) {
        group.seqs.push(seq);
        group.count = group.seqs.length;
      }
      if (!group.suggestion) group.suggestion = action.suggestion;
      actions.set(key, group);
    }
  }
  const actionList = Array.from(actions.values())
    .map((group): BatchPipelineActionGroup => ({
      ...group,
      seqs: [...group.seqs].sort((left, right) => left - right),
      priority:
        group.count >= 10 ? 'P0' : group.count >= 4 ? 'P1' : 'P2',
    }))
    .sort(
      (left, right) =>
        PIPELINE_TEAMS.indexOf(left.team) - PIPELINE_TEAMS.indexOf(right.team) ||
        right.count - left.count,
    );

  const layers = PIPELINE_LAYER_KEYS.map(
    (key, index): BatchPipelineLayerSummary => {
    const nodes = normalized.map((item) => item.health.layers[index]);
    const issueSeqs = normalized
      .filter((item) => item.health.layers[index].issue)
      .map((item) => Number(item.input.seq) || 0)
      .filter((seq) => seq > 0)
      .sort((left, right) => left - right);
    const issueCount = issueSeqs.length;
    const ratio = total > 0 ? (total - issueCount) / total : 1;
    const base = {
      key,
      index: index + 1,
      label: PIPELINE_LAYER_LABELS[key],
      team: PIPELINE_TEAM_BY_LAYER[key],
      teamLabel: PIPELINE_TEAM_LABELS[PIPELINE_TEAM_BY_LAYER[key]],
      issueCount,
      issueSeqs,
      total,
      healthyRatio: ratio,
    };
    if (key === 'prompt_output') {
      const avgChars = Math.round(
        normalized.reduce((sum, item) => sum + item.efficiency.charCount, 0) /
          total,
      );
      const bloatCount = normalized.filter(
        (item) => item.efficiency.bloatFlags.length > 0,
      ).length;
      return {
        ...base,
        status: issueCount > 0 ? `${issueCount} 题需优化` : '全部精简',
        tone: issueCount > 0 ? 'warn' : 'pass',
        bigNumber: `${issueCount}/${total}`,
        unit: '偏长或冗余',
        secondary: `平均 ${avgChars} 字 · 冗余 ${bloatCount} 条`,
      };
    }
    if (key === 'knowledge_rag') {
      const retrievalRuns = normalized.filter(
        (item) =>
          item.trace?.evidence === 'trace' &&
          retrievalContextsOf(item.trace).length > 0,
      );
      const scores = retrievalRuns
        .map((item) => maxRetrievalScore(item.trace))
        .filter((score): score is number => score !== null);
      const avgScore =
        scores.length > 0
          ? scores.reduce((sum, score) => sum + score, 0) / scores.length
          : null;
      return {
        ...base,
        status:
          issueCount > 0
            ? `缺漏 ${issueCount} 题`
            : retrievalRuns.length > 0
              ? '已命中'
              : '设备直查',
        tone: issueCount > 0 ? 'warn' : retrievalRuns.length > 0 ? 'info' : 'muted',
        bigNumber:
          retrievalRuns.length > 0 ? String(retrievalRuns.length) : '设备直查',
        unit: retrievalRuns.length > 0 ? '条命中检索' : '批次',
        secondary:
          retrievalRuns.length > 0
            ? `召回均分 ${avgScore === null ? '—' : avgScore.toFixed(3)} · 缺漏 ${issueCount} 题`
            : `实时设备查询 · 缺漏 ${issueCount} 题`,
      };
    }
    if (key === 'tool_api') {
      const traceRuns = normalized.filter((item) => item.efficiency.hasTrace);
      const avgToolCalls =
        traceRuns.length > 0
          ? traceRuns.reduce(
              (sum, item) => sum + item.efficiency.toolCallCount,
              0,
            ) / traceRuns.length
          : null;
      const apiGapCount = normalized.filter((item) =>
        item.health.actions.some(
          (action) => action.layer === 'tool_api' && action.title === '接口缺字段',
        ),
      ).length;
      const tooManyCount = nodes.filter((node) => node.status === '调用偏多').length;
      return {
        ...base,
        status: issueCount > 0 ? `${issueCount} 题异常` : '调用正常',
        tone: issueCount > 0 ? 'warn' : 'pass',
        bigNumber: avgToolCalls === null ? '—' : decimal(avgToolCalls, 1),
        unit: '次/题',
        secondary: `缺能力 ${apiGapCount} 题 · 调用偏多 ${tooManyCount} 题`,
      };
    }
    const durations = normalized.map((item) => item.efficiency.durationMs);
    const med = median(durations);
    const p90Value = p90(durations);
    const speedPass = normalized.filter(
      (item) => item.efficiency.speedOk,
    ).length;
    const dataIssueCount = nodes.filter((node) =>
      ['数据异常', '硬件边界'].includes(node.status),
    ).length;
    return {
      ...base,
      status: issueCount > 0 ? `${issueCount} 题异常` : '整体达标',
      tone: issueCount > 0 ? 'warn' : 'pass',
      bigNumber: (med / 1000).toFixed(1),
      unit: 's 中位',
        secondary: `P90 ${(p90Value / 1000).toFixed(1)}s · 达标 ${speedPass}/${total} · 数据异常 ${dataIssueCount} 题`,
      };
    },
  );

  return {
    reviewed: total,
    layers,
    actions: actionList,
    legacyUpgradeCount,
  };
};

export const pipelineStatusSummary = (
  health: RunPipelineHealth | null,
): string => {
  if (!health) return '暂无体检数据';
  if (health.overallStatus === 'healthy') return '全链路正常';
  if (health.overallStatus === 'legacy') return '旧版复核 · 缺具体明细';
  return health.headline;
};

export const pipelineHealthyText = (ratio: number): string =>
  `非异常占比 ${percent(ratio)}`;
