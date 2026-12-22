import {
  TestEfficiencyComparison,
  TestEfficiencySummary,
  TestRunEfficiency,
  type EfficiencyIssue,
  type EfficiencyIssueGroup,
} from './efficiency-metrics';
import type {
  BatchPipelineHealth,
  RunPipelineHealth,
} from './pipeline-diagnostics';

export const TEST_RISK_LEVELS = ['Q', 'B', 'A', 'A1', 'A2', 'A3', 'A4'] as const;
export type TestRiskLevel = (typeof TEST_RISK_LEVELS)[number];
export const isTestRiskLevel = (value: string): value is TestRiskLevel =>
  (TEST_RISK_LEVELS as readonly string[]).includes(value);
export const isTestALevel = (value: string): boolean =>
  value.trim().toUpperCase().startsWith('A');

export const TEST_CASE_ACCESS_MODES = ['readonly', 'write'] as const;
export type TestCaseAccessMode = (typeof TEST_CASE_ACCESS_MODES)[number];
export const isTestCaseAccessMode = (
  value: string,
): value is TestCaseAccessMode =>
  (TEST_CASE_ACCESS_MODES as readonly string[]).includes(value);
export const TEST_CASE_ACCESS_MODE_LABELS: Record<TestCaseAccessMode, string> = {
  readonly: '只读',
  write: '写入',
};

export const TEST_CASE_MODULES = [
  'device',
  'lighting',
  'energy',
  'environment',
  'knowledge',
  'multimodal',
  'overview',
  'unclassified',
] as const;
export type TestCaseModule = (typeof TEST_CASE_MODULES)[number];
export const isTestCaseModule = (value: string): value is TestCaseModule =>
  (TEST_CASE_MODULES as readonly string[]).includes(value);
export const TEST_CASE_MODULE_LABELS: Record<TestCaseModule, string> = {
  device: '设备与资源',
  lighting: '动作控制',
  energy: '统计与分析',
  environment: '环境与上下文',
  knowledge: '资讯与知识',
  multimodal: '多模态识别',
  overview: '总览与账号',
  unclassified: '待归类',
};
export const AI_CASE_GENERATION_MODULES = [
  'device',
  'lighting',
  'energy',
  'environment',
  'knowledge',
  'multimodal',
  'overview',
] as const;
export type AiCaseGenerationModule =
  (typeof AI_CASE_GENERATION_MODULES)[number];
export const isAiCaseGenerationModule = (
  value: string,
): value is AiCaseGenerationModule =>
  (AI_CASE_GENERATION_MODULES as readonly string[]).includes(value);

export const TEST_CASE_MODULE_SOURCES = ['rule', 'ai', 'manual', 'default'] as const;
export type TestCaseModuleSource = (typeof TEST_CASE_MODULE_SOURCES)[number];
export const isTestCaseModuleSource = (
  value: string,
): value is TestCaseModuleSource =>
  (TEST_CASE_MODULE_SOURCES as readonly string[]).includes(value);

export const TEST_MVP_START_SEQ = 1;
export const TEST_MVP_END_SEQ = 5;
export const TEST_MVP_CASE_SEQS = [1, 2, 3, 4, 5] as const;
export const isTestMvpSeq = (seq: number): boolean =>
  seq >= TEST_MVP_START_SEQ && seq <= TEST_MVP_END_SEQ;
export const isTestMvpCaseSet = (caseSeqs?: number[]): boolean => {
  if (!caseSeqs || caseSeqs.length !== TEST_MVP_CASE_SEQS.length) {
    return false;
  }
  const unique = new Set(caseSeqs);
  return TEST_MVP_CASE_SEQS.every((seq) => unique.has(seq));
};

export const TEST_CASE_STATUSES = [
  'pending',
  'running',
  'completed',
  'failed',
] as const;
export type TestCaseStatus = (typeof TEST_CASE_STATUSES)[number];
export const isTestCaseStatus = (value: string): value is TestCaseStatus =>
  (TEST_CASE_STATUSES as readonly string[]).includes(value);
export const TEST_CASE_STATUS_LABELS: Record<TestCaseStatus, string> = {
  pending: '待执行',
  running: '执行中',
  completed: '已完成',
  failed: '失败',
};

export const TEST_BATCH_STATUSES = [
  'queued',
  'running',
  'stopping',
  'stopped',
  'completed',
  'failed',
  'interrupted',
] as const;
export type TestBatchStatus = (typeof TEST_BATCH_STATUSES)[number];
export const isTestBatchStatus = (value: string): value is TestBatchStatus =>
  (TEST_BATCH_STATUSES as readonly string[]).includes(value);
export const TEST_BATCH_STATUS_LABELS: Record<TestBatchStatus, string> = {
  queued: '排队中',
  running: '执行中',
  stopping: '停止中',
  stopped: '已停止',
  completed: '已完成',
  failed: '失败',
  interrupted: '已中断',
};

export const TEST_REASON_CODES = [
  'resource_exhausted',
  'instance_replaced',
  'lease_expired',
  'worker_offline',
  'hard_timeout',
  'login_failed',
  'case_error',
  'stopped_by_user',
] as const;
export type TestReasonCode = (typeof TEST_REASON_CODES)[number];
export const isTestReasonCode = (value: string): value is TestReasonCode =>
  (TEST_REASON_CODES as readonly string[]).includes(value);
export const TEST_REASON_CODE_LABELS: Record<TestReasonCode, string> = {
  resource_exhausted: '内存止损',
  instance_replaced: '实例更换',
  lease_expired: '租约过期',
  worker_offline: 'Worker 离线',
  hard_timeout: '单条执行超时',
  login_failed: '登录失败',
  case_error: '用例执行异常',
  stopped_by_user: '人工停止',
};
/** 基础设施原因才会触发计划自动续跑 */
export const TEST_INFRA_REASON_CODES = [
  'resource_exhausted',
  'instance_replaced',
  'lease_expired',
  'worker_offline',
  'hard_timeout',
] as const;
export const isInfraReasonCode = (code: string): boolean =>
  (TEST_INFRA_REASON_CODES as readonly string[]).includes(code);

export const TEST_PLAN_STATUSES = [
  'queued',
  'running',
  'paused',
  'completed',
  'failed',
  'cancelled',
] as const;
export type TestPlanStatus = (typeof TEST_PLAN_STATUSES)[number];
export const TEST_PLAN_STATUS_LABELS: Record<TestPlanStatus, string> = {
  queued: '排队中',
  running: '执行中',
  paused: '已暂停',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
};
export const isTestPlanStatus = (value: string): value is TestPlanStatus =>
  (TEST_PLAN_STATUSES as readonly string[]).includes(value);

export const TEST_RUN_STATUSES = [
  'queued',
  'running',
  'completed',
  'failed',
  'stopped',
] as const;
export type TestRunStatus = (typeof TEST_RUN_STATUSES)[number];
export const isTestRunStatus = (value: string): value is TestRunStatus =>
  (TEST_RUN_STATUSES as readonly string[]).includes(value);
export const TEST_RUN_STATUS_LABELS: Record<TestRunStatus, string> = {
  queued: '排队中',
  running: '执行中',
  completed: '已完成',
  failed: '失败',
  stopped: '已停止',
};

export const TEST_VERDICTS = [
  'pass',
  'fail',
  'review',
  'not_applicable',
  'unsupported',
  'blocked_by_env',
  'not_judged',
] as const;
export type TestVerdict = (typeof TEST_VERDICTS)[number];
export const isTestVerdict = (value: string): value is TestVerdict =>
  (TEST_VERDICTS as readonly string[]).includes(value);
export const TEST_VERDICT_LABELS: Record<TestVerdict, string> = {
  pass: '通过',
  fail: '未通过',
  review: '待复核',
  not_applicable: '不适用',
  unsupported: '不支持',
  blocked_by_env: '环境阻塞',
  not_judged: '未判定',
};

export const TEST_FINAL_SOURCES = ['manual', 'ai', 'rule', 'fact', 'none'] as const;
export type TestFinalSource = (typeof TEST_FINAL_SOURCES)[number];
export const isTestFinalSource = (value: string): value is TestFinalSource =>
  (TEST_FINAL_SOURCES as readonly string[]).includes(value);
export const TEST_FINAL_SOURCE_LABELS: Record<TestFinalSource, string> = {
  manual: '人工判定',
  ai: 'AI 主判',
  rule: '规则判定',
  fact: '事实对账',
  none: '未判定',
};

/** 规则词面命中但可能被 AI 语义判定覆盖的软规则 */
export const TEST_SOFT_RULES = ['R06', 'R09', 'R10', 'R11', 'R18'] as const;
export const isTestSoftRule = (rule: string): boolean =>
  (TEST_SOFT_RULES as readonly string[]).includes(rule);

export const CASE_QUALITY_LEVELS = ['ok', 'warn', 'bad'] as const;
export type TestCaseQualityLevel = (typeof CASE_QUALITY_LEVELS)[number];
export const isTestCaseQualityLevel = (
  value: string,
): value is TestCaseQualityLevel =>
  (CASE_QUALITY_LEVELS as readonly string[]).includes(value);
export const CASE_QUALITY_LEVEL_LABELS: Record<TestCaseQualityLevel, string> = {
  ok: '通过',
  warn: '待关注',
  bad: '需修改',
};

export interface TestCaseQuality {
  level: TestCaseQualityLevel;
  issue: string;
  suggestion: string;
  checkedAt: string | null;
}

export interface TestCase {
  seq: number;
  content: string;
  capability: string;
  instrType: string;
  category: string;
  riskLevel: TestRiskLevel;
  evidenceMode: string;
  accessMode: TestCaseAccessMode;
  accessModeReason: string;
  module: TestCaseModule;
  moduleSource: TestCaseModuleSource;
  moduleReason: string;
  groupId: string | null;
  groupName: string | null;
  writeSpec: TestWriteSpec | null;
  factSpec: TestFactSpec | null;
  status: TestCaseStatus;
  active: boolean;
  note: string;
  historyResult: string;
  attachment: string;
  fingerprint: string;
  prevFingerprint: string;
  source: string;
  firstSeen: string | null;
  lastSeen: string | null;
  runCount: number;
  lastRunAt: string | null;
  lastVerdict: TestVerdict | null;
  lastFinalSource?: TestFinalSource | null;
  lastFinalReason?: string;
  lastAutoVerdict?: TestVerdict | null;
  lastAutoRule?: string;
  lastAutoReason?: string;
  lastManualReason?: string;
  quality: TestCaseQuality | null;
}

export interface TestCaseGroup {
  id: string;
  name: string;
  caseCount: number;
  aLevelCount: number;
  createdAt: string;
}

export interface TestCaseGroupListResponse {
  items: TestCaseGroup[];
  ungroupedCount: number;
}

export interface CreateTestCaseGroupRequest {
  name: string;
}

export interface UpdateTestCaseGroupRequest {
  name: string;
}

export interface AssignTestCaseGroupRequest {
  groupId: string | null;
  seqs: number[];
}

export interface AssignTestCaseGroupResponse {
  updated: number;
}

export interface DeleteTestCaseGroupResponse {
  deleted: boolean;
  detachedCases: number;
}

export interface TestCaseListResponse {
  items: TestCase[];
  total: number;
  page: number;
  pageSize: number;
  batchId?: string;
  batchSummary?: {
    total: number;
    completed: number;
    pending: number;
  };
}

export interface TestSyncRun {
  id: string;
  source: string;
  status: string;
  total: number;
  added: number;
  changed: number;
  removed: number;
  unchanged: number;
  fingerprintHead: string;
  error: string;
  startedAt: string;
  finishedAt: string | null;
}

export interface CreateTestCaseItem {
  content: string;
  riskLevel?: TestRiskLevel;
  evidenceMode?: string;
  capability?: string;
  category?: string;
  note?: string;
  /** auto 表示由服务端判断；显式传 readonly/write 视为人工指定 */
  accessMode?: TestCaseAccessMode | 'auto';
  /** auto 表示规则优先、AI 兜底；显式传模块视为人工指定 */
  module?: TestCaseModule | 'auto';
  /** 所属固定用例批次；null 表示未分批 */
  groupId?: string | null;
  writeSpec?: TestWriteSpec;
  factSpec?: TestFactSpec;
}

export interface CreateTestCasesRequest {
  cases: CreateTestCaseItem[];
}

export interface CreateTestCasesResponse {
  created: TestCase[];
  total: number;
}

export const AI_CASE_GENERATION_STATUSES = [
  'queued',
  'running',
  'succeeded',
  'failed',
  'confirming',
  'confirmed',
  'cancelled',
] as const;

export type AiCaseGenerationStatus =
  (typeof AI_CASE_GENERATION_STATUSES)[number];

export const isAiCaseGenerationStatus = (
  value: string,
): value is AiCaseGenerationStatus =>
  (AI_CASE_GENERATION_STATUSES as readonly string[]).includes(value);

export interface AiCaseCoverageBucket {
  name: string;
  count: number;
}

export interface AiCaseCoverage {
  total: number;
  sampledCount: number;
  /** 7 个明确模块的用例数，按数量升序；不含待归类 */
  modules: AiCaseCoverageBucket[];
  /** 本次生成的目标模块；旧任务可能没有该字段 */
  targetModules?: AiCaseGenerationModule[];
  capabilities: AiCaseCoverageBucket[];
  categories: AiCaseCoverageBucket[];
  accessModes: AiCaseCoverageBucket[];
  riskLevels: AiCaseCoverageBucket[];
  evidenceModes: AiCaseCoverageBucket[];
  instrTypes: AiCaseCoverageBucket[];
  undercoveredCapabilities: string[];
}

export interface AiCaseEntityPool {
  sites: string[];
  projects: string[];
  devices: string[];
}

export interface AiCaseGenerationContext {
  coverage: AiCaseCoverage;
  entityPool: AiCaseEntityPool;
}

export interface AiCaseGenerationCandidate {
  id: string;
  content: string;
  /** 生成时标注的模块；旧候选可能没有该字段 */
  module?: TestCaseModule;
  capability: string;
  category: string;
  riskLevel: TestRiskLevel;
  evidenceMode: string;
  accessMode: TestCaseAccessMode;
  instrType: string;
  note: string;
  duplicate: boolean;
  duplicateOf: number | null;
  duplicateType: 'existing' | 'candidate' | null;
  duplicateSeq: number | null;
  duplicateIndex: number | null;
  warnings: string[];
}

export interface AiCaseGenerationJob {
  id: string;
  status: AiCaseGenerationStatus;
  requestedCount: number;
  prompt: string;
  targetModules: TestCaseModule[];
  targetCapabilities: string[];
  cancelReason: string;
  coverage: AiCaseCoverage;
  candidates: AiCaseGenerationCandidate[];
  error: string;
  confirmedCount: number;
  confirmedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateAiCaseGenerationRequest {
  count: number;
  /** 可选补充场景要求，最多 300 字 */
  prompt?: string;
  /** 可选定向补充的模块（最多 7 个，不含待归类）；优先于 targetCapabilities */
  targetModules?: TestCaseModule[];
  /** 可选定向补充的覆盖缺口能力（旧字段，必须命中现有能力白名单） */
  targetCapabilities?: string[];
}

export interface CreateAiCaseGenerationResponse {
  job: AiCaseGenerationJob;
}

export interface AiCaseGenerationConfirmItem {
  id: string;
  content: string;
  riskLevel: TestRiskLevel;
  evidenceMode: string;
}

export interface ConfirmAiCaseGenerationRequest {
  candidateIds?: string[];
  /** 人工编辑后的候选；与 candidateIds 二选一，优先使用 candidates */
  candidates?: AiCaseGenerationConfirmItem[];
}

export interface ConfirmAiCaseGenerationResponse {
  created: number;
  skipped: number;
  total: number;
  items: TestCase[];
}

export interface PreviewAiCaseGenerationRequest {
  candidates: AiCaseGenerationConfirmItem[];
}

export interface PreviewAiCaseGenerationResponse {
  willCreate: number;
  willSkipExisting: number;
  willSkipDuplicate: number;
  willSkipInvalid: number;
}

export interface AiCaseGenerationHistoryResponse {
  items: AiCaseGenerationJob[];
}

export interface AiCaseCandidateQualityRequest {
  candidateIds: string[];
}

export interface ReplaceAiCaseGenerationRequest {
  candidateId: string;
}

export interface ReplaceAiCaseGenerationResponse {
  candidate: AiCaseGenerationCandidate;
  job: AiCaseGenerationJob;
}

export interface AiCaseCandidateQualityItem {
  id: string;
  level: string;
  issue: string;
  suggestion: string;
}

export interface AiCaseCandidateQualityResponse {
  items: AiCaseCandidateQualityItem[];
}

export interface UpdateTestCaseRequest {
  content?: string;
  riskLevel?: TestRiskLevel;
  evidenceMode?: string;
  /** auto 表示按新内容重新判断；显式传 readonly/write 视为人工指定 */
  accessMode?: TestCaseAccessMode | 'auto';
  /** auto 表示按新内容重新判断；显式传模块视为人工指定 */
  module?: TestCaseModule | 'auto';
  /** 所属固定用例批次；null 表示移出批次 */
  groupId?: string | null;
  /** 用例附件的展示 / 下载 URL，空串表示移除附件 */
  attachment?: string;
}

export interface UploadCaseAttachmentRequest {
  fileName: string;
  contentType?: string;
  contentBase64: string;
}

export interface UploadCaseAttachmentResponse {
  attachment: string;
  fileName: string;
  sizeBytes: number;
}

export interface UpdateTestCaseResponse {
  case: TestCase;
}

export interface SyncTestCasesResponse {
  imported: number;
  total: number;
  source: string;
  added: number;
  changed: number;
  removed: number;
  unchanged: number;
  syncRun: TestSyncRun;
}

export type TestCaseDatasetFormat = 'jsonl' | 'csv' | 'yaml';

export interface ImportTestCasesDatasetRequest {
  format: TestCaseDatasetFormat;
  content: string;
}

export interface ImportTestCasesDatasetResponse {
  format: TestCaseDatasetFormat;
  total: number;
  added: number;
  updated: number;
  skipped: number;
  warnings: string[];
}

export interface ExportTestCasesDatasetResponse {
  format: TestCaseDatasetFormat;
  filename: string;
  count: number;
  content: string;
}

export interface TestCaseHistoryItem {
  runId: string;
  batchId: string;
  seq: number;
  status: TestRunStatus;
  autoVerdict: TestVerdict;
  manualVerdict: TestManualVerdict | null;
  finalVerdict: TestVerdict;
  answer: string;
  answerMs: number;
  error: string;
  evidenceMode: string;
  batchStatus: TestBatchStatus;
  batchScope: string;
  batchSafety: TestSafety;
  createdAt: string;
}

export interface TestCaseHistoryResponse {
  testCase: TestCase;
  items: TestCaseHistoryItem[];
  total: number;
  page: number;
  pageSize: number;
}

export const TEST_AI_CONFIDENCES = ['high', 'medium', 'low'] as const;
export type TestAiConfidence = (typeof TEST_AI_CONFIDENCES)[number];
export const isTestAiConfidence = (
  value: string,
): value is TestAiConfidence =>
  (TEST_AI_CONFIDENCES as readonly string[]).includes(value);
export const TEST_AI_CONFIDENCE_LABELS: Record<TestAiConfidence, string> = {
  high: '高',
  medium: '中',
  low: '低',
};

export const AI_REVIEW_KINDS = [
  'insufficient_facts',
  'conflict',
  'external_info',
] as const;
export type AiReviewKind = (typeof AI_REVIEW_KINDS)[number];
export const isAiReviewKind = (value: string): value is AiReviewKind =>
  (AI_REVIEW_KINDS as readonly string[]).includes(value);
export const AI_REVIEW_KIND_LABELS: Record<AiReviewKind, string> = {
  insufficient_facts: '关键事实缺失',
  conflict: '回答自相矛盾',
  external_info: '需外部信息判断',
};

export const AI_REVIEW_AGREEMENTS = [
  'agree',
  'disagree',
  'auto_missing',
] as const;
export type AiReviewAgreement = (typeof AI_REVIEW_AGREEMENTS)[number];
export const isAiReviewAgreement = (
  value: string,
): value is AiReviewAgreement =>
  (AI_REVIEW_AGREEMENTS as readonly string[]).includes(value);
export const AI_REVIEW_AGREEMENT_LABELS: Record<
  AiReviewAgreement,
  string
> = {
  agree: '与规则一致',
  disagree: '与规则分歧',
  auto_missing: '规则判定缺失',
};

export const TEST_TRACE_EVIDENCES = ['trace', 'blackbox'] as const;
export type TestTraceEvidence = (typeof TEST_TRACE_EVIDENCES)[number];
export const isTestTraceEvidence = (value: string): value is TestTraceEvidence =>
  (TEST_TRACE_EVIDENCES as readonly string[]).includes(value);
export const TEST_TRACE_EVIDENCE_LABELS: Record<TestTraceEvidence, string> = {
  trace: '调用过程实证',
  blackbox: '黑盒推断',
};

export interface TestTraceToolCall {
  turn?: number;
  name: string;
  arguments: Record<string, unknown>;
  status: string;
  metaData: Record<string, unknown>;
  resultSummary: string;
}

export interface TestTraceRetrievalQuery {
  turn?: number;
  query: string;
  topK: number | null;
  hitCount: number;
  maxScore: number | null;
  summaryForLlm: string;
}

export interface TestTraceRetrievalContext {
  chunkId: string | null;
  score: number | null;
  fileName: string;
  section: string;
  page: string | number | null;
  text: string;
}

export interface TestRunTrace {
  version: number;
  evidence: TestTraceEvidence;
  endpoint: string;
  /** 本次请求实际发送的模型标识（来自 POST /agent/api/v1/chat/text 请求体） */
  modelId?: string;
  /** 本次请求实际发送的推理强度（low / medium / high） */
  reasoningEffort?: string;
  reasoningSummary: string;
  toolCalls: TestTraceToolCall[];
  retrievalQueries: TestTraceRetrievalQuery[];
  retrievalContexts: TestTraceRetrievalContext[];
  truncated: boolean;
  captureError?: string;
}

export const AI_REVIEW_DIMENSIONS = [
  'accuracy',
  'completeness',
  'rigor',
  'experience',
] as const;
export type AiReviewDimension = (typeof AI_REVIEW_DIMENSIONS)[number];
export const AI_REVIEW_DIMENSION_LABELS: Record<AiReviewDimension, string> = {
  accuracy: '准确与一致',
  completeness: '任务完成度',
  rigor: '边界与口径',
  experience: '表达与体验',
};

export const AI_REVIEW_DIMENSION_STATUSES = ['pass', 'flaw', 'fail'] as const;
export type AiReviewDimensionStatus =
  (typeof AI_REVIEW_DIMENSION_STATUSES)[number];
export const isAiReviewDimensionStatus = (
  value: string,
): value is AiReviewDimensionStatus =>
  (AI_REVIEW_DIMENSION_STATUSES as readonly string[]).includes(value);
export const AI_REVIEW_DIMENSION_STATUS_LABELS: Record<
  AiReviewDimensionStatus,
  string
> = {
  pass: '达标',
  flaw: '瑕疵',
  fail: '不达标',
};

export const AI_REVIEW_PRIMARY_CAUSES = [
  'none',
  'retrieval_recall',
  'knowledge_content',
  'tool_selection',
  'tool_execution',
  'platform_data',
  'prompt_or_model',
  'case_or_env',
] as const;
export type AiReviewPrimaryCause = (typeof AI_REVIEW_PRIMARY_CAUSES)[number];
export const isAiReviewPrimaryCause = (
  value: string,
): value is AiReviewPrimaryCause =>
  (AI_REVIEW_PRIMARY_CAUSES as readonly string[]).includes(value);
export const AI_REVIEW_PRIMARY_CAUSE_LABELS: Record<
  AiReviewPrimaryCause,
  string
> = {
  none: '无明显问题',
  retrieval_recall: '知识库召回',
  knowledge_content: '知识库内容',
  tool_selection: '工具选择',
  tool_execution: '工具执行',
  platform_data: '平台数据',
  prompt_or_model: '提示词与模型',
  case_or_env: '硬件与用例',
};

export const AI_REVIEW_CAUSE_GROUPS = [
  'prompt_context',
  'knowledge_rag',
  'tool_api',
  'data_hardware',
  'model_reasoning',
  'none',
] as const;
export type AiReviewCauseGroup = (typeof AI_REVIEW_CAUSE_GROUPS)[number];
export const isAiReviewCauseGroup = (
  value: string,
): value is AiReviewCauseGroup =>
  (AI_REVIEW_CAUSE_GROUPS as readonly string[]).includes(value);
export const AI_REVIEW_CAUSE_GROUP_LABELS: Record<
  AiReviewCauseGroup,
  string
> = {
  prompt_context: '提示词与上下文',
  knowledge_rag: '知识库与检索',
  tool_api: '工具与接口',
  data_hardware: '底层数据与硬件',
  model_reasoning: '模型推理与计算',
  none: '无明显问题',
};

export const AI_REVIEW_SUB_CAUSES = [
  'context_leak',
  'tone_unfriendly',
  'scope_overreach',
  'answer_incomplete',
  'kb_content_gap',
  'rag_recall_miss',
  'api_capability_gap',
  'tool_wrong_choice',
  'tool_bad_args',
  'tool_call_error',
  'telemetry_gap',
  'telemetry_delay',
  'hardware_limit',
  'math_inconsistent',
  'hallucination',
  'none',
] as const;
export type AiReviewSubCause = (typeof AI_REVIEW_SUB_CAUSES)[number];
export const isAiReviewSubCause = (
  value: string,
): value is AiReviewSubCause =>
  (AI_REVIEW_SUB_CAUSES as readonly string[]).includes(value);
export const AI_REVIEW_SUB_CAUSE_LABELS: Record<AiReviewSubCause, string> = {
  context_leak: '多轮上下文泄露',
  tone_unfriendly: '语气不友好/生硬',
  scope_overreach: '口径越界/快照当历史',
  answer_incomplete: '回答遗漏/结构混乱',
  kb_content_gap: '知识库内容缺失/过时',
  rag_recall_miss: '检索未召回/召回偏题',
  api_capability_gap: '接口缺字段/缺聚合能力',
  tool_wrong_choice: '漏调或选错工具',
  tool_bad_args: '工具传参错误',
  tool_call_error: '工具调用失败/超时',
  telemetry_gap: '历史遥测断档/采集中断',
  telemetry_delay: '遥测上报延迟',
  hardware_limit: '硬件物理能力边界',
  math_inconsistent: '算术/台数汇总矛盾',
  hallucination: '无视工具空结果编造数据',
  none: '无短板',
};
export const AI_REVIEW_CAUSE_GROUP_SUB_CAUSES: Record<
  AiReviewCauseGroup,
  readonly AiReviewSubCause[]
> = {
  prompt_context: [
    'context_leak',
    'tone_unfriendly',
    'scope_overreach',
    'answer_incomplete',
  ],
  knowledge_rag: ['kb_content_gap', 'rag_recall_miss'],
  tool_api: [
    'api_capability_gap',
    'tool_wrong_choice',
    'tool_bad_args',
    'tool_call_error',
  ],
  data_hardware: ['telemetry_gap', 'telemetry_delay', 'hardware_limit'],
  model_reasoning: ['math_inconsistent', 'hallucination'],
  none: ['none'],
};
export const isAiReviewSubCauseForGroup = (
  group: AiReviewCauseGroup,
  value: string,
): value is AiReviewSubCause =>
  (AI_REVIEW_CAUSE_GROUP_SUB_CAUSES[group] as readonly string[]).includes(
    value,
  );
export const AI_REVIEW_LEGACY_PRIMARY_GROUPS: Record<
  AiReviewPrimaryCause,
  AiReviewCauseGroup
> = {
  none: 'none',
  retrieval_recall: 'knowledge_rag',
  knowledge_content: 'knowledge_rag',
  tool_selection: 'tool_api',
  tool_execution: 'tool_api',
  platform_data: 'data_hardware',
  prompt_or_model: 'prompt_context',
  case_or_env: 'data_hardware',
};

export interface AiReviewCauseResolution {
  causeGroup: AiReviewCauseGroup;
  subCause: AiReviewSubCause | null;
  legacy: boolean;
}

export const resolveAiReviewCause = (
  diagnostics: Pick<
    AiReviewDiagnostics,
    'causeGroup' | 'subCause' | 'primary_cause'
  >,
): AiReviewCauseResolution => {
  const explicitGroup = diagnostics.causeGroup;
  if (explicitGroup && isAiReviewCauseGroup(explicitGroup)) {
    const subCause =
      diagnostics.subCause &&
      isAiReviewSubCauseForGroup(explicitGroup, diagnostics.subCause)
        ? diagnostics.subCause
        : null;
    return {
      causeGroup: explicitGroup,
      subCause,
      legacy: explicitGroup !== 'none' && subCause === null,
    };
  }
  const causeGroup =
    AI_REVIEW_LEGACY_PRIMARY_GROUPS[diagnostics.primary_cause] ?? 'none';
  return {
    causeGroup,
    subCause: null,
    legacy: causeGroup !== 'none',
  };
};

export const isAiReviewDimensionsAllPass = (
  diagnostics: Pick<AiReviewDiagnostics, 'dimensions'> | null | undefined,
): boolean =>
  Boolean(
    diagnostics &&
      AI_REVIEW_DIMENSIONS.every(
        (key) => diagnostics.dimensions[key] === 'pass',
      ),
  );

export const isLegacyIncompleteDiagnosis = (
  diagnostics: AiReviewDiagnostics | null | undefined,
): boolean => {
  if (!diagnostics) return false;
  const cause = resolveAiReviewCause(diagnostics);
  if (cause.causeGroup === 'none') return false;
  const shortcomings = Array.isArray(diagnostics.shortcomings)
    ? diagnostics.shortcomings.filter((item) => item.trim().length > 0)
    : [];
  return (
    !cause.subCause &&
    !(diagnostics.basis ?? '').trim() &&
    shortcomings.length === 0 &&
    !(diagnostics.suggestion ?? '').trim()
  );
};

export const AI_REVIEW_LEGACY_PRIMARY_CAUSES = ['tool_gap'] as const;
export type AiReviewLegacyPrimaryCause =
  (typeof AI_REVIEW_LEGACY_PRIMARY_CAUSES)[number];
export const isAiReviewLegacyPrimaryCause = (
  value: string,
): value is AiReviewLegacyPrimaryCause =>
  (AI_REVIEW_LEGACY_PRIMARY_CAUSES as readonly string[]).includes(value);

export const AI_REVIEW_RESPONSIBILITY_CAUSES = [
  'retrieval_recall',
  'knowledge_content',
  'tool_selection',
  'tool_execution',
  'platform_data',
  'prompt_or_model',
  'case_or_env',
] as const;
export type AiReviewResponsibilityCause =
  (typeof AI_REVIEW_RESPONSIBILITY_CAUSES)[number];

export interface AiReviewDiagnostics {
  dimensions: Record<AiReviewDimension, AiReviewDimensionStatus>;
  primary_cause: AiReviewPrimaryCause;
  /** 一级归因，用于批次汇总；旧数据缺省时由 primary_cause 只读映射 */
  causeGroup?: AiReviewCauseGroup;
  /** 二级具体子因；旧数据缺省时 Trace 显示旧版归因，黑盒显示历史黑盒 */
  subCause?: AiReviewSubCause;
  /** 定位依据，新复核有问题时必填，最多 50 字 */
  basis?: string;
  shortcomings: string[];
  suggestion: string;
  evidence?: TestTraceEvidence;
}

export interface AiReviewQualityDimensionStat {
  key: AiReviewDimension;
  label: string;
  reviewed: number;
  pass: number;
  flaw: number;
  fail: number;
  passRate: number;
  issueCount: number;
}

export interface AiReviewQualityCauseStat {
  cause: AiReviewResponsibilityCause;
  label: string;
  count: number;
  seqs: number[];
}

export interface AiReviewQualitySubCauseStat {
  subCause: AiReviewSubCause | null;
  label: string;
  count: number;
  seqs: number[];
  legacy: boolean;
}

export interface AiReviewQualityCauseGroupStat {
  causeGroup: AiReviewCauseGroup;
  label: string;
  count: number;
  seqs: number[];
  subCauses: AiReviewQualitySubCauseStat[];
}

export interface AiReviewQualityTextStat {
  text: string;
  count: number;
  seqs: number[];
}

export interface AiReviewQualityDiagnostics {
  reviewed: number;
  dimensions: AiReviewQualityDimensionStat[];
  causes: AiReviewQualityCauseStat[];
  causeGroups: AiReviewQualityCauseGroupStat[];
  topShortcomings: AiReviewQualityTextStat[];
  topSuggestions: AiReviewQualityTextStat[];
  /** 4 维全绿但旧版缺少二级归因与具体明细的条数，不计入真实故障归因 */
  legacyIncompleteCount?: number;
}

/** AI 复核的结构化补充信息，写入 ai_detail / detail JSONB */
export interface AiReviewDetail {
  answerSummary: string;
  /** 历史记录字段，仅用于兼容旧数据，新记录不再写入 */
  coreFacts?: string;
  missing: string;
  reviewKind: AiReviewKind | '';
  agreement: AiReviewAgreement;
  diagnostics?: AiReviewDiagnostics;
  evidence?: TestTraceEvidence;
}

export interface TestAiReview extends AiReviewDetail {
  verdict: TestVerdict;
  reason: string;
  confidence: TestAiConfidence;
  quote: string;
  model: string;
  reviewedAt: string | null;
  applied?: boolean;
}

/** 单次 AI 复核留痕，按 run 累积，用于抽屉历史与重新复核对照 */
export interface TestAiReviewLog extends AiReviewDetail {
  id: string;
  runId: string;
  seq: number;
  verdict: TestVerdict;
  confidence: TestAiConfidence;
  reason: string;
  quote: string;
  model: string;
  operator: string;
  latencyMs: number;
  applied: boolean;
  createdAt: string;
}

export const RUN_INSIGHT_CATEGORIES = [
  'site_defect',
  'case_problem',
  'env_problem',
  'answer_missing',
  'unknown',
] as const;
export type RunInsightCategory = (typeof RUN_INSIGHT_CATEGORIES)[number];
export const isRunInsightCategory = (
  value: string,
): value is RunInsightCategory =>
  (RUN_INSIGHT_CATEGORIES as readonly string[]).includes(value);
export const RUN_INSIGHT_CATEGORY_LABELS: Record<RunInsightCategory, string> = {
  site_defect: '站点缺陷',
  case_problem: '用例描述问题',
  env_problem: '环境问题',
  answer_missing: '回答缺失',
  unknown: '未归类',
};

/** 失败运行的 AI 归因结论，单 run 仅保留最新一条 */
export interface TestRunInsight {
  id: string;
  runId: string;
  seq: number;
  category: RunInsightCategory;
  summary: string;
  suggestion: string;
  confidence: TestAiConfidence;
  model: string;
  latencyMs: number;
  operator: string | null;
  updatedAt: string;
}

export interface TestJudgmentBriefPart {
  rule: string;
  definition: string;
  hit: string;
}

/** 运行结果表「依据」列的精简结构，kind=pass 填 parts，kind=fail 填 cause/quote */
export interface TestJudgmentBrief {
  kind: 'pass' | 'fail';
  parts: TestJudgmentBriefPart[];
  cause: string;
  quote: string;
}

export interface TestJudgment {
  runId: string;
  seq: number;
  autoVerdict: TestVerdict;
  autoLayer: string;
  autoRule: string;
  autoReason: string;
  autoReasonBrief: TestJudgmentBrief | null;
  /** 规则引擎版本，用于历史重评定位 */
  autoRuleVersion: string;
  judgedAt: string | null;
  manualVerdict: TestManualVerdict | null;
  manualReason: string;
  manualBy: string | null;
  manualAt: string | null;
  finalVerdict: TestVerdict;
  finalSource: TestFinalSource;
  finalReason: string;
  factCheck: TestFactCheck | null;
  /** 最终结论来自 AI 且与规则结论不同 */
  autoOverridden: boolean;
  aiReview: TestAiReview | null;
  aiReviewHistory?: TestAiReviewLog[];
}

export const TEST_MANUAL_VERDICTS = [
  'pass',
  'fail',
  'review',
  'not_applicable',
  'unsupported',
  'blocked_by_env',
] as const;
export type TestManualVerdict = (typeof TEST_MANUAL_VERDICTS)[number];
export const isTestManualVerdict = (value: string): value is TestManualVerdict =>
  (TEST_MANUAL_VERDICTS as readonly string[]).includes(value);

export interface ReviewTestRunRequest {
  verdict: TestManualVerdict | 'auto';
  reason?: string;
}

export interface ReviewTestRunResponse {
  judgment: TestJudgment;
}

export interface AiReviewTestRunResponse {
  runId: string;
  judgment: TestJudgment;
  history: TestAiReviewLog[];
  pipelineHealth?: RunPipelineHealth | null;
}

export interface AiReviewStatsResponse {
  batchId: string | null;
  /** 已复核条数（分母） */
  reviewed: number;
  pass: number;
  fail: number;
  review: number;
  unsupported: number;
  /** 批次内已完成/失败但尚未复核的条数 */
  pending: number;
  /** AI 与规则判定的一致率（0-1，分母为已复核条数） */
  agreementRate: number;
  /** AI 结论实际成为最终结论的条数 */
  applied: number;
}

export interface AiReviewBatchRequest {
  batchId: string;
  limit?: number;
  onlyFailed?: boolean;
}

export interface AiReviewBatchResponse {
  reviewed: number;
  failed: number;
  skipped: number;
  items: AiReviewTestRunResponse[];
}

export interface AiReviewAutoRequest {
  batchId: string;
}

export interface AiReviewAutoResponse {
  queued: boolean;
  pending: number;
}

export interface RejudgeR06Request {
  batchId?: string;
  dryRun?: boolean;
  limit?: number;
}

export interface RejudgeR06Item {
  runId: string;
  seq: number;
  autoVerdictBefore: TestVerdict;
  autoVerdictAfter: TestVerdict;
  autoRuleAfter: string;
  autoReasonAfter: string;
  finalVerdictBefore: TestVerdict;
  finalVerdictAfter: TestVerdict;
  finalSourceAfter: TestFinalSource;
  changed: boolean;
}

export interface RejudgeR06Response {
  dryRun: boolean;
  scanned: number;
  changed: number;
  items: RejudgeR06Item[];
}

export const TEST_ARTIFACT_KINDS = ['screenshot', 'attachment'] as const;
export type TestArtifactKind = (typeof TEST_ARTIFACT_KINDS)[number];
export const isTestArtifactKind = (value: string): value is TestArtifactKind =>
  (TEST_ARTIFACT_KINDS as readonly string[]).includes(value);
export const TEST_ARTIFACT_KIND_LABELS: Record<TestArtifactKind, string> = {
  screenshot: '截图',
  attachment: '附件',
};

export const TEST_EVIDENCE_TYPES = [
  'answer',
  'screenshot',
  'state_fingerprint',
  'readback',
] as const;
export type TestEvidenceType = (typeof TEST_EVIDENCE_TYPES)[number];
export const isTestEvidenceType = (value: string): value is TestEvidenceType =>
  (TEST_EVIDENCE_TYPES as readonly string[]).includes(value);
export const TEST_EVIDENCE_TYPE_LABELS: Record<TestEvidenceType, string> = {
  answer: '回答原文',
  screenshot: '截图',
  state_fingerprint: '状态指纹',
  readback: '逐台回读',
};

export const TEST_SAFETY_LEVELS = ['readonly', 'controlled'] as const;
export type TestSafety = (typeof TEST_SAFETY_LEVELS)[number];
export const isTestSafety = (value: string): value is TestSafety =>
  (TEST_SAFETY_LEVELS as readonly string[]).includes(value);
export const TEST_SAFETY_LABELS: Record<TestSafety, string> = {
  readonly: '只读',
  controlled: '含 A 级操作',
};

export const TEST_BATCH_SCOPES = [
  'pending',
  'all',
  'review',
  'fail',
  'custom',
  'module',
  'group',
] as const;
export type TestBatchScope = (typeof TEST_BATCH_SCOPES)[number];
export const isTestBatchScope = (value: string): value is TestBatchScope =>
  (TEST_BATCH_SCOPES as readonly string[]).includes(value);
export const TEST_BATCH_SCOPE_LABELS: Record<TestBatchScope, string> = {
  pending: '待执行',
  all: '全部用例',
  review: '待复核',
  fail: '失败重跑',
  custom: '指定序号',
  module: '按模块',
  group: '按用例批次',
};

export const TEST_RUN_TYPES = ['official', 'dev_test'] as const;
export type TestRunType = (typeof TEST_RUN_TYPES)[number];
export const isTestRunType = (value: string): value is TestRunType =>
  (TEST_RUN_TYPES as readonly string[]).includes(value);
export const TEST_RUN_TYPE_LABELS: Record<TestRunType, string> = {
  official: '正式回归',
  dev_test: '开发自测',
};

export interface TestArtifact {
  id: string;
  kind: TestArtifactKind;
  storage: string;
  label: string;
  sizeBytes: number;
  sha256: string;
  runId: string;
  createdAt: string;
  archivedAt: string | null;
}

export interface TestRunMetrics {
  loginReused?: boolean;
  contextSwitch?: boolean;
  switchPoints?: number[];
  compressionRatio?: number;
  previousBatch?: string;
  previousVerdict?: string;
  trace?: TestRunTrace;
}

export interface TestEvidenceSummary {
  answer: boolean;
  screenshotCount: number;
  stateFingerprint: boolean;
  readbackConsistency: string;
  completeTypes: TestEvidenceType[];
  missingTypes: TestEvidenceType[];
}

export const TEST_FACT_CHECK_STATUSES = [
  'match',
  'mismatch',
  'unavailable',
] as const;
export type TestFactCheckStatus = (typeof TEST_FACT_CHECK_STATUSES)[number];
export const isTestFactCheckStatus = (
  value: string,
): value is TestFactCheckStatus =>
  (TEST_FACT_CHECK_STATUSES as readonly string[]).includes(value);
export const TEST_FACT_CHECK_STATUS_LABELS: Record<
  TestFactCheckStatus,
  string
> = {
  match: '事实一致',
  mismatch: '事实冲突',
  unavailable: '无法对账',
};

export const TEST_WRITE_ACTIONS = ['dim_single'] as const;
export type TestWriteAction = (typeof TEST_WRITE_ACTIONS)[number];
export const isTestWriteAction = (value: string): value is TestWriteAction =>
  (TEST_WRITE_ACTIONS as readonly string[]).includes(value);

export interface TestWriteSpec {
  action: TestWriteAction;
  sn: string;
  brightness?: number;
  requiresPreviousBright?: number;
  restoreToInitial?: boolean;
  settleSec?: number;
  requireSwitchOn?: boolean;
}

export const TEST_FACT_KINDS = [
  'device_switch_brightness',
  'device_grid_power',
  'site_counts',
] as const;
export type TestFactKind = (typeof TEST_FACT_KINDS)[number];
export const isTestFactKind = (value: string): value is TestFactKind =>
  (TEST_FACT_KINDS as readonly string[]).includes(value);

export interface TestFactSpec {
  kind: TestFactKind;
  sn?: string;
  groupId?: number;
  stationId?: number;
  voltageToleranceV?: number;
  powerToleranceRatio?: number;
}

export interface TestTelemetrySnapshot {
  sn?: string;
  name?: string;
  online?: boolean;
  lit?: boolean;
  switchOn?: boolean;
  bright?: number;
  gridVol?: number;
  gridPower?: number;
  lampVol?: number;
  lampCur?: number;
  devTemp?: number;
  state?: number;
  controlMode?: number;
  schedule?: Record<string, unknown>;
  capturedAt?: string;
  source?: string;
}

export interface TestFactCheckItem {
  field: string;
  expected: string | number | boolean | null;
  actual: string | number | boolean | null;
  tolerance?: string;
  match: boolean;
  note?: string;
}

export interface TestFactCheck {
  status: TestFactCheckStatus;
  source: string;
  expected: Record<string, unknown>;
  actual: Record<string, unknown>;
  items: TestFactCheckItem[];
  reason: string;
  capturedAt: string;
}

export interface TestWriteBaseline extends TestTelemetrySnapshot {}

export interface TestReadback {
  id: string;
  batchId: string;
  seq: number;
  phase: string;
  target: string;
  consistency: string;
  reason: string;
  answer: string;
  shots: string[];
  source: string;
  capturedAt: string;
  telemetry: TestTelemetrySnapshot;
  factCheck: TestFactCheck | null;
}

export interface TestRunSummary {
  id: string;
  batchId: string;
  seq: number;
  content: string;
  status: TestRunStatus;
  answer: string;
  answerMs: number;
  durationMs: number;
  turns: number;
  riskLevel: TestRiskLevel;
  evidenceMode: string;
  error: string;
  env: string;
  startedAt: string | null;
  finishedAt: string | null;
  judgment: TestJudgment | null;
  artifactCount: number;
  prevSeq: number | null;
  stateBeforeSha: string;
  stateAfterSha: string;
  stateChanged: boolean | null;
  evidence: TestEvidenceSummary;
}

export interface TestRunDetail extends TestRunSummary {
  shots: string[];
  metrics: TestRunMetrics;
  artifacts: TestArtifact[];
  readbacks: TestReadback[];
  insight: TestRunInsight | null;
  efficiency?: TestRunEfficiency;
  efficiencyIssues?: EfficiencyIssue[];
  pipelineHealth?: RunPipelineHealth | null;
}

export const TEST_BATCH_MODEL_PRESETS = [
  'eval-fast',
  'eval-balanced',
  'eval-pro',
  'eval-reasoner',
] as const;
export type TestBatchModelPreset = (typeof TEST_BATCH_MODEL_PRESETS)[number];

export const TEST_REASONING_EFFORTS = ['low', 'medium', 'high'] as const;
export type TestReasoningEffort = (typeof TEST_REASONING_EFFORTS)[number];
export const isTestReasoningEffort = (
  value: string,
): value is TestReasoningEffort =>
  (TEST_REASONING_EFFORTS as readonly string[]).includes(value);
export const TEST_REASONING_EFFORT_LABELS: Record<
  TestReasoningEffort,
  string
> = {
  low: '轻量',
  medium: '均衡',
  high: '深度',
};

export interface TestBatchModelMeta {
  targetModel?: string;
  targetModelId?: string;
  targetReasoningEffort?: TestReasoningEffort;
  actualModelLabel?: string;
  actualModelId?: string;
  actualReasoningEffort?: string;
  switchError?: string;
  benchmarkGroupId?: string;
  benchmarkTitle?: string;
  benchmarkOrder?: number;
  benchmarkTotal?: number;
}

export const formatBatchModelBadge = (
  meta?: TestBatchModelMeta | null,
): string => {
  if (!meta) return '';
  const model = (meta.actualModelLabel || meta.targetModel || '').trim();
  const effort = (
    meta.actualReasoningEffort || meta.targetReasoningEffort || ''
  ).trim();
  if (!model && !effort) return '';
  const effortLabel = isTestReasoningEffort(effort)
    ? TEST_REASONING_EFFORT_LABELS[effort]
    : effort;
  return [model, effortLabel].filter(Boolean).join(' · ');
};

export interface TestBatchProgress {
  currentSeq?: number;
  completed?: number;
  failed?: number;
  message?: string;
  percent?: number;
  /** 当前真正执行该批次的实例 bootId，与 batch.bootId 不同表示发生过实例切换 */
  executorBootId?: string;
  instanceChanged?: boolean;
  /** 实例内存峰值（Node 进程 + 执行器进程树），MB */
  rssPeakMb?: number;
  lastSampleAt?: string;
  lastCaseSeq?: number;
  lastCaseMs?: number;
  caseStartedAt?: string;
  /** cgroup 匿名内存峰值（不含 page cache），MB */
  memPeakAnonMb?: number;
  memAnonMb?: number;
  memCurrentMb?: number;
  memLimitMb?: number;
  memSource?: 'cgroup-v2' | 'cgroup-v1' | 'none';
  nodeRssMb?: number;
  memWarn?: string;
  kernelOom?: boolean;
  /** 本批次已重建浏览器会话次数 */
  recycles?: number;
}

/** 执行端环境 key：预览与线上共库时心跳分行的唯一依据 */
export const TEST_EXECUTOR_ENV_KEYS = ['preview', 'runtime'] as const;
export type TestExecutorEnvKey = (typeof TEST_EXECUTOR_ENV_KEYS)[number];
export const isTestExecutorEnvKey = (
  value: string,
): value is TestExecutorEnvKey =>
  (TEST_EXECUTOR_ENV_KEYS as readonly string[]).includes(value);

export interface TestExecutorHealth {
  mode: 'inline' | 'worker' | 'local';
  envKey: TestExecutorEnvKey | null;
  envKeyMissing: boolean;
  /** 浏览器内核文件是否存在，只代表文件在，不代表可执行 */
  kernelPresent: boolean;
  /** 上次巡检用 --version 实测的结果 */
  lastCheckKernelVerified: boolean;
  lastSeenAt: string | null;
  lastCheckAt: string | null;
  consecutiveFailures: number;
  lastError: string | null;
  pythonVersion: string | null;
  activeBatchId: string | null;
  autoResume: boolean;
  resumableCount: number;
  resumableBatchId: string | null;
}

export interface UpdateExecutorSettingsRequest {
  autoResume: boolean;
}

export interface TestBatchSummaryFingerprint {
  /** 生成总结时已复核的条数 */
  reviewed: number;
  pass: number;
  fail: number;
  review?: number;
  unsupported: number;
  /** AI 与规则判定的一致率（0-1） */
  agreementRate?: number;
}

export interface TestBatchStatsSnapshot {
  total?: number;
  completed?: number;
  failed?: number;
  pass?: number;
  fail?: number;
  review?: number;
  unsupported?: number;
  notApplicable?: number;
  decided?: number;
  passRate?: number;
  capturedAt?: string;
}

export interface TestBatch {
  id: string;
  groupId: string | null;
  batchLabel?: string;
  runType: TestRunType;
  siteKey: string;
  scope: string;
  safety: TestSafety;
  status: TestBatchStatus;
  caseSeqs: number[];
  total: number;
  completedCount: number;
  failedCount: number;
  currentSeq: number | null;
  stopRequested: boolean;
  env: string;
  bootId: string;
  progress: TestBatchProgress;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  workerId: string | null;
  leaseExpiresAt: string | null;
  attempt: number;
  autoResumeCount: number;
  resumeFromSeq: number | null;
  aConfirmed: boolean;
  aConfirmedBy: string | null;
  aConfirmedAt: string | null;
  writeBaseline: TestWriteBaseline | null;
  restoreStatus: string;
  restoreCheckedAt: string | null;
  planId: string | null;
  planSegmentIndex: number | null;
  reasonCode: string;
  origin: string;
  aiSummary: string | null;
  aiSummaryAt: string | null;
  aiSummaryFingerprint: TestBatchSummaryFingerprint | null;
  archivedAt: string | null;
  archivedBytes: number;
  statsSnapshot: TestBatchStatsSnapshot | null;
  modelMeta: TestBatchModelMeta | null;
}

export interface TestBatchListResponse {
  items: TestBatch[];
  modelOptions?: string[];
}

export interface TestBatchSummaryResponse {
  summary: string;
  highlights: string[];
  topIssues: string[];
  suggestions: string[];
  generatedAt: string | null;
  fingerprint: TestBatchSummaryFingerprint;
  qualityDiagnostics: AiReviewQualityDiagnostics | null;
}

export interface TestRunInsightResponse {
  insight: TestRunInsight;
}

export interface TestCaseQualityResponse {
  quality: TestCaseQuality;
}

export interface TestCaseQualityScanResponse {
  items: Array<{ seq: number; quality: TestCaseQuality }>;
}

export interface TestCapacitySample {
  batchId: string;
  createdAt: string;
  anonPeakMb: number;
  limitMb: number;
  ratio: number;
}

export interface TestCapacity {
  source: 'cgroup-v2' | 'cgroup-v1' | 'none';
  limitMb: number;
  currentMb: number;
  anonMb: number;
  recommendedSegmentSize: number;
  reason: string;
  samples: TestCapacitySample[];
}

export interface TestPlanSegment {
  index: number;
  round: number;
  seqs: number[];
  batchId: string | null;
  status: TestBatchStatus | 'pending';
  completed: number;
  failed: number;
  attempt: number;
  durationSec: number | null;
  memPeakAnonMb: number | null;
  executorBootId: string | null;
  reasonCode: string;
}

export interface TestPlan {
  id: string;
  name: string;
  siteKey: string;
  status: TestPlanStatus;
  scope: string;
  caseSeqs: number[];
  segmentSize: number;
  rounds: number;
  total: number;
  completedCount: number;
  failedCount: number;
  currentSegmentIndex: number;
  currentBatchId: string | null;
  maxAutoResume: number;
  safety: TestSafety;
  aConfirmed: boolean;
  stopRequested: boolean;
  error: string;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  segments: TestPlanSegment[];
}

export interface TestPlanListResponse {
  items: TestPlan[];
}

export interface StartTestPlanRequest {
  name?: string;
  scope?: 'pending' | 'all' | 'review' | 'fail' | 'custom';
  caseSeqs?: number[];
  segmentSize?: number;
  rounds?: number;
  maxAutoResume?: number;
  safety?: TestSafety;
  confirmedA?: boolean;
  idempotencyKey?: string;
}

export interface StartTestPlanResponse {
  plan: TestPlan;
}

export interface TestCompareSide {
  runId: string;
  status: TestRunStatus;
  autoVerdict: TestVerdict;
  manualVerdict: TestManualVerdict | null;
  finalVerdict: TestVerdict;
  answer: string;
  answerMs: number;
  error: string;
  artifactCount: number;
}

export interface TestCompareRow {
  seq: number;
  content: string;
  left: TestCompareSide | null;
  right: TestCompareSide | null;
}

export interface TestBatchCompareResponse {
  left: TestBatch;
  right: TestBatch;
  rows: TestCompareRow[];
  efficiency?: TestEfficiencyComparison | null;
}

export interface TestBatchDetailResponse {
  batch: TestBatch;
  runs: TestRunSummary[];
  readbacks: TestReadback[];
  qualityDiagnostics: AiReviewQualityDiagnostics | null;
  efficiency?: TestEfficiencySummary | null;
  efficiencyIssues?: EfficiencyIssueGroup[];
  pipelineHealth?: BatchPipelineHealth | null;
}

export const TEST_EXECUTOR_MODES = ['local', 'worker', 'inline'] as const;
export type TestExecutorMode = (typeof TEST_EXECUTOR_MODES)[number];

export const TEST_WORKER_STATUSES = ['online', 'busy', 'stopping', 'offline'] as const;
export type TestWorkerStatus = (typeof TEST_WORKER_STATUSES)[number];
export const isTestWorkerStatus = (value: string): value is TestWorkerStatus =>
  (TEST_WORKER_STATUSES as readonly string[]).includes(value);

export const TEST_WORKER_STATUS_LABELS: Record<TestWorkerStatus, string> = {
  online: '在线',
  busy: '执行中',
  stopping: '停止中',
  offline: '离线',
};

export interface TestWorkerState {
  workerId: string;
  name: string;
  status: TestWorkerStatus;
  version: string;
  currentBatchId: string | null;
  lastHeartbeatAt: string | null;
}

export interface TestOverviewResponse {
  env: string;
  bootId: string;
  caseCount: number;
  pendingCount: number;
  batchCount: number;
  devBatchCount: number;
  activeBatch: TestBatch | null;
  currentBatchId: string | null;
  executorMode: TestExecutorMode;
  worker: TestWorkerState | null;
  queuedCount: number;
}

export interface TestWorkerClaimRequest {
  workerId: string;
  name?: string;
  version?: string;
}

export interface TestWorkerJob {
  batchId: string;
  attempt: number;
  caseSeqs: number[];
  resumeFromSeq: number | null;
  total: number;
  siteKey: string;
  safety: TestSafety;
  targetModel?: string;
  targetReasoningEffort?: TestReasoningEffort;
  site?: {
    baseUrl: string;
    loginUser?: string;
    loginPass?: string;
  };
}

export interface TestWorkerClaimResponse {
  job: TestWorkerJob | null;
  leaseSeconds: number;
  heartbeatIntervalSec: number;
}

export interface TestWorkerHeartbeatRequest {
  workerId: string;
  batchId?: string;
  progress?: TestBatchProgress;
}

export interface TestWorkerHeartbeatResponse {
  workerId: string;
  batchId: string | null;
  status: TestBatchStatus | null;
  stopRequested: boolean;
  leaseExpiresAt: string | null;
}

export interface TestWorkerShot {
  label: string;
  path?: string;
  sizeBytes?: number;
  sha256?: string;
}

export interface TestWorkerReadback {
  phase: string;
  target?: string;
  consistency?: string;
  reason?: string;
  answer?: string;
  shots?: string[];
  source?: string;
  capturedAt?: string | null;
  telemetry?: TestTelemetrySnapshot;
  factCheck?: TestFactCheck | null;
}

export interface TestWorkerJudgment {
  autoVerdict: string;
  autoLayer?: string;
  autoRule?: string;
  autoReason?: string;
  judgedAt?: string | null;
  factCheck?: TestFactCheck | null;
}

export interface TestWorkerResultRequest {
  workerId: string;
  attempt: number;
  seq: number;
  status: 'completed' | 'failed' | 'running';
  answer: string;
  answerSec?: number;
  elapsedSec?: number;
  turns?: number;
  error?: string;
  contextSwitch?: boolean;
  previousBatch?: string;
  previousVerdict?: string;
  prevSeq?: number | null;
  stateBeforeSha?: string;
  stateAfterSha?: string;
  stateChanged?: boolean | null;
  startedAt?: string | null;
  finishedAt?: string | null;
  judgment?: TestWorkerJudgment | null;
  shots?: TestWorkerShot[];
  readbacks?: TestWorkerReadback[];
  metrics?: TestRunMetrics;
}

export interface TestWorkerResultResponse {
  runId: string;
  seq: number;
  status: TestRunStatus;
}

export interface TestWorkerArtifactRequest {
  workerId: string;
  attempt: number;
  seq: number;
  label: string;
  contentType?: string;
  contentBase64: string;
  sha256?: string;
  sizeBytes?: number;
}

export interface TestWorkerArtifactResponse {
  artifactId: string;
  label: string;
  sizeBytes: number;
  sha256: string;
}

export interface TestWorkerCompleteRequest {
  workerId: string;
  batchId: string;
  attempt: number;
  status: 'completed' | 'stopped' | 'failed' | 'interrupted';
  completed: number;
  failed: number;
  error?: string;
}

export interface TestWorkerCompleteResponse {
  batchId: string;
  status: TestBatchStatus;
  completedCount: number;
  failedCount: number;
}

export interface StartTestBatchRequest {
  caseSeqs?: number[];
  scope?: TestBatchScope;
  limit?: number;
  safety?: TestSafety;
  confirmedA?: boolean;
  origin?: 'row';
  runType?: TestRunType;
  /** scope=module 时要执行的模块，至少 1 个、最多 8 个 */
  modules?: TestCaseModule[];
  /** scope=group 时要执行的固定用例批次 */
  groupId?: string;
  /** 目标模型展示名；空表示沿用目标页当前设置 */
  targetModel?: string;
  /** 目标推理强度；空表示沿用目标页当前设置 */
  targetReasoningEffort?: TestReasoningEffort;
}

export interface TestWritePreflightRequest {
  sn: string;
  groupId?: string;
  bright?: number;
}

export interface TestWritePreflightResponse {
  sn: string;
  online: boolean;
  canStart: boolean;
  blockers: string[];
  baseline: TestWriteBaseline | null;
  schedule: Record<string, unknown>;
}

export interface TestWritePolicy {
  allowedSns: string[];
  allowedActions: TestWriteAction[];
  settleSec: number;
  scheduleGuardMin: number;
}

export interface RetryTestBatchRestoreResponse {
  batchId: string;
  restoreStatus: string;
  checkedAt: string | null;
}

export interface StartTestBatchResponse {
  batchId: string;
}

export interface TestBenchmarkCombo {
  modelId: string;
  reasoningEffort: TestReasoningEffort;
}

export interface StartTestBenchmarkRequest extends StartTestBatchRequest {
  combos: TestBenchmarkCombo[];
  /** 兼容外部题库标识；scope=group 时可作为 groupId 使用 */
  datasetId?: string;
}

export interface StartTestBenchmarkResponse {
  groupId: string;
  batchId: string;
  batchIds: string[];
  totalSlots: number;
}

export type TestBenchmarkStatus =
  | 'queued'
  | 'running'
  | 'partial'
  | 'completed'
  | 'failed';

export interface TestBenchmarkSummary {
  groupId: string;
  title: string;
  datasetName: string;
  createdAt: string;
  totalSlots: number;
  completedSlots: number;
  failedSlots: number;
  runningSlot: number | null;
  status: TestBenchmarkStatus;
}

export interface TestBenchmarkListResponse {
  items: TestBenchmarkSummary[];
}

export interface TestBenchmarkSlotMetrics {
  validPassRate: number;
  pass: number;
  fail: number;
  unsupported: number;
  medianDurationSec: number;
  p90DurationSec: number;
  speedupPercent: number | null;
  avgChars: number;
  redundantCount: number;
  avgToolCalls: number;
  knowledgeHitRate: number;
  avgRecallScore: number | null;
  fourLayerShortfalls: Record<string, number>;
}

export type TestBenchmarkRecommendationLabel =
  | '综合推荐'
  | '基准'
  | '折中档'
  | '切换失败'
  | '执行中';

export interface TestBenchmarkSlot {
  order: number;
  batchId: string;
  batchShortId: string;
  modelId: string;
  modelLabel: string;
  reasoningEffort: TestReasoningEffort;
  status: TestBatchStatus;
  metrics: TestBenchmarkSlotMetrics | null;
  errorCode: string;
  errorMessage: string;
  recommendationLabel: TestBenchmarkRecommendationLabel;
  isBaseline: boolean;
  best: {
    accuracy: boolean;
    speed: boolean;
    concise: boolean;
    tools: boolean;
  };
}

export interface TestBenchmarkResultCell {
  order: number;
  verdict: TestVerdict;
  verdictLabel: string;
  durationSec: number;
  charCount: number;
  toolCallCount: number;
  tags: string[];
  answerSummary: string;
  layers: Array<{
    key: string;
    label: string;
    status: string;
    metric: string;
    tone: string;
    issue: boolean;
  }>;
}

export interface TestBenchmarkRow {
  seq: number;
  question: string;
  module: string;
  moduleLabel: string;
  isDiff: boolean;
  maxDurationGapSec: number;
  cells: TestBenchmarkResultCell[];
}

export interface TestBenchmarkDetail extends TestBenchmarkSummary {
  aiReviewVersion: string;
  conclusion: string;
  recommendedOrder: number | null;
  slots: TestBenchmarkSlot[];
  rows: TestBenchmarkRow[];
}

export interface RerunBenchmarkSlotRequest {
  order?: number;
  batchId?: string;
}

export interface RerunBenchmarkSlotResponse {
  groupId: string;
  order: number;
  batchId: string;
}

export interface PreviewTestBatchResponse {
  total: number;
  aLevelCount: number;
  hasA: boolean;
  safety: TestSafety;
  canStart: boolean;
  blockers: string[];
  caseSeqs: number[];
}

export interface StopTestBatchResponse {
  batchId: string;
  status: TestBatchStatus;
}

export interface TestBatchExportResponse {
  batch: TestBatch;
  cases: unknown[];
  runs: unknown[];
  judgments: unknown[];
}

export const TEST_REPORT_KINDS = ['light', 'full'] as const;
export type TestReportKind = (typeof TEST_REPORT_KINDS)[number];
export const isTestReportKind = (value: string): value is TestReportKind =>
  (TEST_REPORT_KINDS as readonly string[]).includes(value);
export const TEST_REPORT_KIND_LABELS: Record<TestReportKind, string> = {
  light: '轻量报告',
  full: '完整报告',
};

export interface TestReport {
  id: string;
  batchId: string;
  batchLabel?: string;
  modelMeta: TestBatchModelMeta | null;
  runType: TestRunType;
  kind: TestReportKind;
  format: string;
  fileName: string;
  sizeBytes: number;
  sha256: string;
  createdAt: string;
  archivedAt: string | null;
}

export interface TestReportListResponse {
  items: TestReport[];
  modelOptions?: string[];
}

export interface GenerateTestReportRequest {
  kind?: TestReportKind;
}

export interface GenerateTestReportResponse {
  report: TestReport;
}

export interface UpdateTestBatchRunTypeRequest {
  runType: TestRunType;
}

export interface UpdateTestBatchRunTypeResponse {
  batch: TestBatch;
}

export interface BulkMarkDevTestRequest {
  batchIds: string[];
}

export interface BulkMarkDevTestResponse {
  updated: number;
  batchIds: string[];
}

export interface TestLifecyclePolicy {
  officialRetentionDays: number;
  devRetentionDays: number;
  keepRecentOfficial: number;
  maxBatchesPerRun: number;
}

export interface TestArchiveCandidate {
  batchId: string;
  batchLabel?: string;
  runType: TestRunType;
  status: TestBatchStatus;
  total: number;
  createdAt: string;
  ageDays: number;
  inlineArtifactCount: number;
  inlineBytes: number;
  reportCount: number;
  reportBytes: number;
  estimatedBytes: number;
}

export interface TestArchivePreviewResponse {
  generatedAt: string;
  expiresAt: string;
  planHash: string;
  policy: TestLifecyclePolicy;
  candidateBatchCount: number;
  estimatedBytes: number;
  estimatedMb: number;
  inlineArtifactCount: number;
  inlineBytes: number;
  reportCount: number;
  reportBytes: number;
  goldenProtectedBatchCount: number;
  goldenProtectedRunCount: number;
  goldenProtectedArtifactCount: number;
  goldenProtectedBytes: number;
  recentOfficialProtectedCount: number;
  activeSkippedCount: number;
  tooNewSkippedCount: number;
  items: TestArchiveCandidate[];
}

export interface TestArchiveExecuteRequest {
  planHash: string;
  limit?: number;
}

export interface TestArchiveExecuteResponse {
  processedBatchCount: number;
  archivedArtifactCount: number;
  archivedReportCount: number;
  releasedBytes: number;
  remainingCandidateCount: number;
}

export interface TestSettingsResponse {
  env: string;
  bootId: string;
  baseUrl: string;
  loginUser: string;
  loginUserMasked: string;
  loginPassSet: boolean;
  caseTimeoutSec: number;
  executorMode: TestExecutorMode;
  worker: TestWorkerState | null;
  siteKey: string;
  defaultSafety: TestSafety;
  maxLimit: number;
  sessionStrategy: string;
  dataBoundary: string[];
  aPolicy: string;
}

export interface TestSiteProfile {
  id: string;
  name: string;
  baseUrl: string;
  loginUser: string;
  selected: boolean;
  readOnly: boolean;
}

export interface TestSettingsResponseWithProfiles extends TestSettingsResponse {
  profiles: TestSiteProfile[];
}

export const SITE_PASSWORD_SOURCES = ['memory', 'env', 'missing'] as const;
export type SitePasswordSource = (typeof SITE_PASSWORD_SOURCES)[number];
export const isSitePasswordSource = (
  value: string,
): value is SitePasswordSource =>
  (SITE_PASSWORD_SOURCES as readonly string[]).includes(value);
export const SITE_PASSWORD_SOURCE_LABELS: Record<SitePasswordSource, string> = {
  memory: '已配置',
  env: '环境变量',
  missing: '未配置',
};

export interface TestSiteProfileRecord {
  id: string;
  name: string;
  baseUrl: string;
  loginUser: string;
  enabled: boolean;
  passwordSource: SitePasswordSource;
}

export interface TestSiteProfileListResponse {
  profiles: TestSiteProfileRecord[];
  activeId: string | null;
}

export interface CreateTestSiteProfileRequest {
  name?: string;
  baseUrl: string;
  loginUser: string;
  loginPass?: string;
}

export interface UpdateTestSiteProfileRequest {
  name?: string;
  baseUrl?: string;
  loginUser?: string;
  loginPass?: string;
}

export interface TestSiteConnectResult {
  ok: boolean;
  message: string;
  statusCode?: number;
  elapsedMs: number;
}

export interface TestSiteMutationResponse {
  profile: TestSiteProfileRecord;
  message: string;
}

export interface TestBaselineShot {
  name: string;
  bytes: number;
  sha256: string;
  url?: string;
}

export interface TestBaselineSummary {
  id: string;
  label: string;
  source: string;
  batchId: string;
  seq: number;
  status: string;
  verdict: string;
  rule: string;
  answer: string;
  answerSec: number;
  shots: TestBaselineShot[];
  createdAt: string;
}

export interface TestBaselineListResponse {
  items: TestBaselineSummary[];
}

export interface TestBaselineCompareRow {
  key: string;
  label: string;
  baseline: string;
  cloud: string;
  consistent: boolean | null;
}

export interface TestBaselineCompareResponse {
  baseline: TestBaselineSummary;
  cloudRun: TestRunDetail | null;
  rows: TestBaselineCompareRow[];
}

export const GOLDEN_STRATA = [
  'disagreement',
  'core',
  'boundary',
  'random',
] as const;
export type GoldenStratum = (typeof GOLDEN_STRATA)[number];
export const isGoldenStratum = (value: string): value is GoldenStratum =>
  (GOLDEN_STRATA as readonly string[]).includes(value);
export const GOLDEN_STRATUM_LABELS: Record<GoldenStratum, string> = {
  disagreement: '规则/AI 分歧',
  core: '核心覆盖',
  boundary: '边界样本',
  random: '随机补齐',
};

export const GOLDEN_SPLITS = ['dev', 'holdout'] as const;
export type GoldenSplit = (typeof GOLDEN_SPLITS)[number];
export const isGoldenSplit = (value: string): value is GoldenSplit =>
  (GOLDEN_SPLITS as readonly string[]).includes(value);
export const GOLDEN_SPLIT_LABELS: Record<GoldenSplit, string> = {
  dev: '开发集',
  holdout: '冻结集',
};

export const GOLDEN_TRUTH_VERDICTS = ['pass', 'fail', 'unsupported'] as const;
export type GoldenTruthVerdict = (typeof GOLDEN_TRUTH_VERDICTS)[number];
export const isGoldenTruthVerdict = (
  value: string,
): value is GoldenTruthVerdict =>
  (GOLDEN_TRUTH_VERDICTS as readonly string[]).includes(value);
export const GOLDEN_TRUTH_VERDICT_LABELS: Record<GoldenTruthVerdict, string> = {
  pass: '通过',
  fail: '未通过',
  unsupported: '不支持',
};

export const GOLDEN_TRUTH_CODES = [
  'meets_requirements',
  'off_topic',
  'empty_talk',
  'incomplete',
  'conflict',
  'other',
  'unsupported_capability',
  'evidence_missing',
] as const;
export type GoldenTruthCode = (typeof GOLDEN_TRUTH_CODES)[number];
export const isGoldenTruthCode = (value: string): value is GoldenTruthCode =>
  (GOLDEN_TRUTH_CODES as readonly string[]).includes(value);
export const GOLDEN_TRUTH_CODE_LABELS: Record<GoldenTruthCode, string> = {
  meets_requirements: '满足要求',
  off_topic: '答非所问',
  empty_talk: '空话',
  incomplete: '关键项缺失',
  conflict: '自相矛盾',
  other: '其他',
  unsupported_capability: '系统能力不支持',
  evidence_missing: '取证缺失',
};

export const GOLDEN_EVIDENCE_STATUSES = [
  'full',
  'partial',
  'text_only',
  'missing',
] as const;
export type GoldenEvidenceStatus =
  (typeof GOLDEN_EVIDENCE_STATUSES)[number];
export const isGoldenEvidenceStatus = (
  value: string,
): value is GoldenEvidenceStatus =>
  (GOLDEN_EVIDENCE_STATUSES as readonly string[]).includes(value);
export const GOLDEN_EVIDENCE_STATUS_LABELS: Record<
  GoldenEvidenceStatus,
  string
> = {
  full: '截图完整',
  partial: '部分可读',
  text_only: '纯文本',
  missing: '截图缺失',
};

export const GOLDEN_ITEM_STATUSES = [
  'pending',
  'partial',
  'labeled',
  'adjudicated',
] as const;
export type GoldenItemStatus = (typeof GOLDEN_ITEM_STATUSES)[number];
export const isGoldenItemStatus = (value: string): value is GoldenItemStatus =>
  (GOLDEN_ITEM_STATUSES as readonly string[]).includes(value);
export const GOLDEN_ITEM_STATUS_LABELS: Record<GoldenItemStatus, string> = {
  pending: '待标注',
  partial: '单标未定',
  labeled: '双标待仲裁',
  adjudicated: '已定标',
};

export const GOLDEN_LABEL_MODES = ['dual', 'single'] as const;
export type GoldenLabelMode = (typeof GOLDEN_LABEL_MODES)[number];
export const isGoldenLabelMode = (value: string): value is GoldenLabelMode =>
  (GOLDEN_LABEL_MODES as readonly string[]).includes(value);
export const GOLDEN_LABEL_MODE_LABELS: Record<GoldenLabelMode, string> = {
  dual: '双标',
  single: '单人定标',
};

export const GOLDEN_LABEL_SLOTS = ['a', 'b'] as const;
export type GoldenLabelSlot = (typeof GOLDEN_LABEL_SLOTS)[number];

export const GOLDEN_EVAL_SCOPES = ['dev', 'holdout', 'all', 'items'] as const;
export type GoldenEvalScope = (typeof GOLDEN_EVAL_SCOPES)[number];
export const isGoldenEvalScope = (value: string): value is GoldenEvalScope =>
  (GOLDEN_EVAL_SCOPES as readonly string[]).includes(value);
export const GOLDEN_EVAL_SCOPE_LABELS: Record<GoldenEvalScope, string> = {
  dev: '开发集 28 条',
  holdout: '冻结集 12 条',
  all: '全部 40 条',
  items: '指定条目',
};

export const GOLDEN_EVAL_ENGINES = ['ai', 'both'] as const;
export type GoldenEvalEngineMode = (typeof GOLDEN_EVAL_ENGINES)[number];
export const isGoldenEvalEngineMode = (
  value: string,
): value is GoldenEvalEngineMode =>
  (GOLDEN_EVAL_ENGINES as readonly string[]).includes(value);
export const GOLDEN_EVAL_ENGINE_LABELS: Record<GoldenEvalEngineMode, string> = {
  ai: '仅 LLM 复核',
  both: '规则 + LLM',
};

export const GOLDEN_EVAL_STATUSES = ['running', 'done', 'failed'] as const;
export type GoldenEvalStatus = (typeof GOLDEN_EVAL_STATUSES)[number];
export const isGoldenEvalStatus = (value: string): value is GoldenEvalStatus =>
  (GOLDEN_EVAL_STATUSES as readonly string[]).includes(value);

export interface GoldenLabel {
  verdict: GoldenTruthVerdict;
  code: GoldenTruthCode;
  reason: string;
  by: string;
  at: string;
}

export interface GoldenEvidenceArtifact {
  artifactId: string;
  storage: string;
  readable: boolean;
}

export interface GoldenItem {
  id: string;
  seq: number;
  module: string;
  moduleLabel: string;
  stratum: GoldenStratum;
  split: GoldenSplit;
  question: string;
  evidenceStatus: GoldenEvidenceStatus;
  status: GoldenItemStatus;
  labelMode: GoldenLabelMode;
  truthVerdict: GoldenTruthVerdict | null;
  truthCode: GoldenTruthCode | null;
  truthReason: string | null;
  labelA: GoldenLabel | null;
  labelB: GoldenLabel | null;
  adjudicatedAt: string | null;
  createdAt: string;
  shotCount: number;
  artifactCount: number;
}

export interface GoldenItemDetail extends GoldenItem {
  runId: string;
  answer: string;
  autoReason: string;
  shots: string[];
  artifactIds: string[];
  autoVerdict: TestVerdict | null;
  autoRule: string;
  autoRuleVersion: string;
  aiVerdictSnapshot: TestVerdict | null;
  engineRevealed: boolean;
}

export interface GoldenProgress {
  total: number;
  pending: number;
  partial: number;
  labeled: number;
  adjudicated: number;
  dual: number;
  single: number;
  samePersonDual: number;
  kappa: number | null;
}

export interface GoldenItemListResponse {
  items: GoldenItem[];
  progress: GoldenProgress;
}

export interface GoldenEvidenceSummary {
  total: number;
  full: number;
  partial: number;
  text_only: number;
  missing: number;
}

export interface GoldenEvidenceCheckStartResponse {
  total: number;
  checked: number;
  pending: number;
  summary: GoldenEvidenceSummary;
}

export interface GoldenEvidenceCheckStepResponse {
  done: boolean;
  checked: number;
  total: number;
  summary: GoldenEvidenceSummary;
}

export interface GoldenSampleRequest {
  force?: boolean;
}

export interface GoldenSampleResponse {
  created: number;
  total: number;
  dev: number;
  holdout: number;
  disagreement: number;
}

export interface GoldenLabelRequest {
  slot: GoldenLabelSlot;
  verdict: GoldenTruthVerdict;
  code: GoldenTruthCode;
  reason?: string;
}

export interface GoldenDecideRequest {
  verdict: GoldenTruthVerdict;
  code: GoldenTruthCode;
  reason?: string;
}

export interface GoldenAdjudicateRequest {
  verdict: GoldenTruthVerdict;
  code: GoldenTruthCode;
  reason?: string;
}

export interface GoldenItemResponse {
  item: GoldenItemDetail;
}

export interface GoldenAgreementDisagreement {
  seq: number;
  labelA: GoldenLabel;
  labelB: GoldenLabel;
}

export interface GoldenAgreementResponse {
  progress: GoldenProgress;
  dualDifferent: number;
  samePersonDual: number;
  single: number;
  rawAgreement: number | null;
  kappa: number | null;
  disagreements: GoldenAgreementDisagreement[];
}

export interface GoldenRate {
  value: number | null;
  n: number;
  total: number;
  ciLow: number | null;
  ciHigh: number | null;
}

export interface GoldenBinaryMetrics {
  accuracy: GoldenRate;
  fpr: GoldenRate;
  fnr: GoldenRate;
  matrix: {
    tp: number;
    fp: number;
    tn: number;
    fn: number;
  };
  decided: number;
  excluded: number;
}

export interface GoldenMatrix3 {
  rows: Record<GoldenTruthVerdict, Record<GoldenTruthVerdict, number>>;
  other: number;
  total: number;
}

export interface GoldenBoundaryMetrics {
  unsupportedPredPass: number;
  failPredUnsupported: number;
}

export interface GoldenRuleCoverage {
  decided: number;
  total: number;
  coverage: GoldenRate;
  strictAccuracy: GoldenRate;
  reviewCount: number;
  errorCount: number;
}

export interface GoldenEngineMetrics {
  reviewed: number;
  binary: GoldenBinaryMetrics;
  threeClass: GoldenRate;
  matrix3: GoldenMatrix3;
  boundary: GoldenBoundaryMetrics;
  reviewCount: number;
  reviewRate: GoldenRate;
  errorCount: number;
}

export interface GoldenGroupMetric {
  key: string;
  label: string;
  n: number;
  correct: number;
  rate: number;
}

export interface GoldenMetrics {
  reviewed: number;
  total: number;
  ai: GoldenEngineMetrics;
  rule: GoldenEngineMetrics;
  ruleCoverage: GoldenRuleCoverage;
  perStratum: GoldenGroupMetric[];
  perModule: GoldenGroupMetric[];
  perSplit: GoldenGroupMetric[];
  errors: number;
  generatedAt: string;
}

export interface GoldenEvalRun {
  id: string;
  promptVersion: string;
  promptSha256: string;
  scope: GoldenEvalScope;
  engines: GoldenEvalEngineMode;
  status: GoldenEvalStatus;
  total: number;
  done: number;
  failed: number;
  note: string;
  metrics: GoldenMetrics | null;
  createdAt: string;
  updatedAt: string;
}

export interface GoldenEvalRow {
  id: string;
  evalRunId: string;
  goldenItemId: string;
  seq: number;
  engine: 'rule' | 'ai';
  verdict: TestVerdict | 'error';
  confidence: string;
  reason: string;
  quote: string;
  latencyMs: number;
  failed: boolean;
  diagnostics?: AiReviewDiagnostics;
}

export interface GoldenEvalStartRequest {
  promptVersion: string;
  scope: GoldenEvalScope;
  engines: GoldenEvalEngineMode;
  itemIds?: string[];
}

export interface GoldenEvalStartResponse {
  runId: string;
  total: number;
  pending: number;
}

export interface GoldenEvalStepRequest {
  limit?: number;
  retryFailed?: boolean;
}

export interface GoldenEvalStepResponse {
  done: boolean;
  total: number;
  processed: number;
  results: GoldenEvalRow[];
  failedSeqs: number[];
  error: string | null;
}

export interface GoldenEvalRetryRequest {
  seqs: number[];
}

export interface GoldenEvalRetryResponse {
  removed: number;
  pending: number;
}

export interface GoldenEvalRunListResponse {
  items: GoldenEvalRun[];
}

export interface GoldenDiffRow {
  seq: number;
  split: GoldenSplit;
  question: string;
  truthVerdict: GoldenTruthVerdict;
  baselineVerdict: TestVerdict | 'error' | null;
  compareVerdict: TestVerdict | 'error' | null;
  change: 'fixed' | 'broken' | 'changed' | 'same';
  baselineReason: string;
  compareReason: string;
}

export interface GoldenMetricsResponse {
  run: GoldenEvalRun;
  metrics: GoldenMetrics;
  compareRun: GoldenEvalRun | null;
  compareMetrics: GoldenMetrics | null;
  diff: GoldenDiffRow[];
  fixed: number;
  broken: number;
  holdoutRegression: boolean;
}

export interface GoldenPromptSnapshot {
  promptVersion: string;
  promptSha256: string;
  promptPreview: string;
  promptLength: number;
}

export interface GoldenDeleteEvalRunResponse {
  removed: true;
}
