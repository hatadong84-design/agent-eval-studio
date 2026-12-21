import {
  isAiReviewAgreement,
  isAiReviewKind,
  isTestAiConfidence,
  isTestArtifactKind,
  isTestFactCheckStatus,
  isTestFactKind,
  isTestFinalSource,
  isTestBatchStatus,
  isRunInsightCategory,
  isTestCaseAccessMode,
  isTestCaseModule,
  isTestCaseModuleSource,
  isTestCaseQualityLevel,
  isTestCaseStatus,
  isTestRiskLevel,
  isTestRunStatus,
  isTestRunType,
  isTestReasoningEffort,
  isTestManualVerdict,
  isTestSafety,
  isTestVerdict,
  isTestWriteAction,
  isTestWorkerStatus,
  isTestTraceEvidence,
  type AiReviewDetail,
  type TestArtifact,
  type TestAiReviewLog,
  type TestBatch,
  type TestBatchModelMeta,
  type TestBatchProgress,
  type TestBatchStatsSnapshot,
  type TestBatchSummaryFingerprint,
  type TestCase,
  type TestEvidenceSummary,
  type TestEvidenceType,
  type TestFactCheck,
  type TestFactCheckItem,
  type TestFactSpec,
  type TestFinalSource,
  type TestJudgment,
  type TestTelemetrySnapshot,
  type TestWriteBaseline,
  type TestWriteSpec,
  type TestReadback,
  type TestRiskLevel,
  type TestRunInsight,
  type TestRunSummary,
  type TestVerdict,
  type TestWorkerState,
} from '@shared/api.interface';
import {
  testAiReviewLog,
  testArtifact,
  testBatch,
  testCase,
  testJudgment,
  testRun,
  testRunInsight,
  testWorker,
} from '../../database/schema';
import { formatJudgmentReason, formatJudgmentReasonBrief } from './test-bench-judgment-reason';
import { resolveFinalVerdict } from './test-bench-final-verdict';
import { parseAiReviewDiagnostics } from './test-bench-ai-review-diagnostics';

type TestBatchRow = typeof testBatch.$inferSelect;

const readSnapshotNumber = (
  record: Record<string, unknown>,
  key: string,
): number | undefined => (typeof record[key] === 'number' ? record[key] : undefined);

export const parseBatchModelMeta = (
  value: unknown,
): TestBatchModelMeta | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const text = (key: string): string | undefined =>
    typeof record[key] === 'string' && String(record[key]).trim()
      ? String(record[key]).trim()
      : undefined;
  const reasoning = text('targetReasoningEffort');
  const benchmarkOrder =
    typeof record.benchmarkOrder === 'number' &&
    Number.isFinite(record.benchmarkOrder)
      ? record.benchmarkOrder
      : undefined;
  const benchmarkTotal =
    typeof record.benchmarkTotal === 'number' &&
    Number.isFinite(record.benchmarkTotal)
      ? record.benchmarkTotal
      : undefined;
  return {
    targetModel: text('targetModel'),
    targetModelId: text('targetModelId'),
    targetReasoningEffort:
      reasoning && isTestReasoningEffort(reasoning) ? reasoning : undefined,
    actualModelLabel: text('actualModelLabel'),
    actualModelId: text('actualModelId'),
    actualReasoningEffort: text('actualReasoningEffort'),
    switchError: text('switchError'),
    benchmarkGroupId: text('benchmarkGroupId'),
    benchmarkTitle: text('benchmarkTitle'),
    benchmarkOrder,
    benchmarkTotal,
  };
};

const mapTestBatchStatsSnapshot = (
  value: unknown,
): TestBatchStatsSnapshot | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const snapshot: TestBatchStatsSnapshot = {
    total: readSnapshotNumber(record, 'total'),
    completed: readSnapshotNumber(record, 'completed'),
    failed: readSnapshotNumber(record, 'failed'),
    pass: readSnapshotNumber(record, 'pass'),
    fail: readSnapshotNumber(record, 'fail'),
    review: readSnapshotNumber(record, 'review'),
    unsupported: readSnapshotNumber(record, 'unsupported'),
    notApplicable: readSnapshotNumber(record, 'notApplicable'),
    decided: readSnapshotNumber(record, 'decided'),
    passRate: readSnapshotNumber(record, 'passRate'),
    capturedAt:
      typeof record.capturedAt === 'string' ? record.capturedAt : undefined,
  };
  return Object.values(snapshot).some((item) => item !== undefined)
    ? snapshot
    : null;
};
type TestCaseRow = typeof testCase.$inferSelect;
type TestRunRow = typeof testRun.$inferSelect;
type TestJudgmentRow = typeof testJudgment.$inferSelect;
type TestAiReviewLogRow = typeof testAiReviewLog.$inferSelect;
type TestRunInsightRow = typeof testRunInsight.$inferSelect;
type TestArtifactRow = typeof testArtifact.$inferSelect;
type TestWorkerRow = typeof testWorker.$inferSelect;

const iso = (value: Date | null): string | null =>
  value ? value.toISOString() : null;

const objectValue = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const textValue = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

const numberValueOf = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

const booleanValue = (value: unknown): boolean | undefined =>
  typeof value === 'boolean' ? value : undefined;

export const parseTelemetrySnapshot = (
  value: unknown,
): TestTelemetrySnapshot => {
  const row = objectValue(value);
  const result: TestTelemetrySnapshot = {};
  const sn = textValue(row.sn);
  if (sn) result.sn = sn;
  const name = textValue(row.name);
  if (name) result.name = name;
  const online = booleanValue(row.online);
  if (online !== undefined) result.online = online;
  const lit = booleanValue(row.lit);
  if (lit !== undefined) result.lit = lit;
  const switchOn = booleanValue(row.switchOn);
  if (switchOn !== undefined) result.switchOn = switchOn;
  const bright = numberValueOf(row.bright);
  if (bright !== undefined) result.bright = bright;
  const gridVol = numberValueOf(row.gridVol);
  if (gridVol !== undefined) result.gridVol = gridVol;
  const gridPower = numberValueOf(row.gridPower);
  if (gridPower !== undefined) result.gridPower = gridPower;
  const lampVol = numberValueOf(row.lampVol);
  if (lampVol !== undefined) result.lampVol = lampVol;
  const lampCur = numberValueOf(row.lampCur);
  if (lampCur !== undefined) result.lampCur = lampCur;
  const devTemp = numberValueOf(row.devTemp);
  if (devTemp !== undefined) result.devTemp = devTemp;
  const state = numberValueOf(row.state);
  if (state !== undefined) result.state = state;
  const controlMode = numberValueOf(row.controlMode);
  if (controlMode !== undefined) result.controlMode = controlMode;
  if (row.schedule !== undefined) result.schedule = objectValue(row.schedule);
  const capturedAt = textValue(row.capturedAt);
  if (capturedAt) result.capturedAt = capturedAt;
  const source = textValue(row.source);
  if (source) result.source = source;
  return result;
};

export const parseWriteSpec = (value: unknown): TestWriteSpec | null => {
  const row = objectValue(value);
  const action = textValue(row.action) ?? '';
  const sn = textValue(row.sn) ?? '';
  if (!isTestWriteAction(action) || !sn) return null;
  const spec: TestWriteSpec = { action, sn };
  const brightness = numberValueOf(row.brightness);
  if (brightness !== undefined) spec.brightness = brightness;
  const requiresPreviousBright = numberValueOf(row.requiresPreviousBright);
  if (requiresPreviousBright !== undefined) {
    spec.requiresPreviousBright = requiresPreviousBright;
  }
  const restoreToInitial = booleanValue(row.restoreToInitial);
  if (restoreToInitial !== undefined) spec.restoreToInitial = restoreToInitial;
  const settleSec = numberValueOf(row.settleSec);
  if (settleSec !== undefined) spec.settleSec = settleSec;
  const requireSwitchOn = booleanValue(row.requireSwitchOn);
  if (requireSwitchOn !== undefined) spec.requireSwitchOn = requireSwitchOn;
  return spec;
};

export const parseFactSpec = (value: unknown): TestFactSpec | null => {
  const row = objectValue(value);
  const kind = textValue(row.kind) ?? '';
  if (!isTestFactKind(kind)) return null;
  const spec: TestFactSpec = { kind };
  const sn = textValue(row.sn);
  if (sn) spec.sn = sn;
  const groupId = numberValueOf(row.groupId);
  if (groupId !== undefined) spec.groupId = groupId;
  const stationId = numberValueOf(row.stationId);
  if (stationId !== undefined) spec.stationId = stationId;
  const voltageToleranceV = numberValueOf(row.voltageToleranceV);
  if (voltageToleranceV !== undefined) spec.voltageToleranceV = voltageToleranceV;
  const powerToleranceRatio = numberValueOf(row.powerToleranceRatio);
  if (powerToleranceRatio !== undefined) {
    spec.powerToleranceRatio = powerToleranceRatio;
  }
  return spec;
};

const parseFactCheckItem = (value: unknown): TestFactCheckItem | null => {
  const row = objectValue(value);
  const field = textValue(row.field) ?? '';
  if (!field || typeof row.match !== 'boolean') return null;
  const expected =
    typeof row.expected === 'string' ||
    typeof row.expected === 'number' ||
    typeof row.expected === 'boolean'
      ? row.expected
      : null;
  const actual =
    typeof row.actual === 'string' ||
    typeof row.actual === 'number' ||
    typeof row.actual === 'boolean'
      ? row.actual
      : null;
  const item: TestFactCheckItem = {
    field,
    expected,
    actual,
    match: row.match,
  };
  const tolerance = textValue(row.tolerance);
  if (tolerance) item.tolerance = tolerance;
  const note = textValue(row.note);
  if (note) item.note = note;
  return item;
};

export const parseFactCheck = (value: unknown): TestFactCheck | null => {
  const row = objectValue(value);
  const status = textValue(row.status) ?? '';
  if (!isTestFactCheckStatus(status)) return null;
  const items = Array.isArray(row.items)
    ? row.items
        .map((item: unknown) => parseFactCheckItem(item))
        .filter((item): item is TestFactCheckItem => item !== null)
    : [];
  return {
    status,
    source: textValue(row.source) ?? '',
    expected: objectValue(row.expected),
    actual: objectValue(row.actual),
    items,
    reason: textValue(row.reason) ?? '',
    capturedAt: textValue(row.capturedAt) ?? '',
  };
};

export const parseWriteBaseline = (value: unknown): TestWriteBaseline | null => {
  const snapshot = parseTelemetrySnapshot(value);
  return Object.keys(snapshot).length > 0 ? snapshot : null;
};

const numberValue = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0;

const mapSummaryFingerprint = (
  value: unknown,
): TestBatchSummaryFingerprint | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const data: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    data[key] = item;
  }
  if (typeof data.reviewed !== 'number') return null;
  return {
    reviewed: numberValue(data.reviewed),
    pass: numberValue(data.pass),
    fail: numberValue(data.fail),
    review: numberValue(data.review),
    unsupported: numberValue(data.unsupported),
    agreementRate: numberValue(data.agreementRate),
  };
};

const parseAiDetail = (value: unknown, verdict?: string): AiReviewDetail => {
  const record: Record<string, unknown> =
    typeof value === 'object' && value !== null
      ? (value as Record<string, unknown>)
      : {};
  const answerSummary =
    typeof record.answerSummary === 'string' ? record.answerSummary : '';
  const legacyFacts =
    typeof record.coreFacts === 'string' ? record.coreFacts : '';
  const diagnostics = parseAiReviewDiagnostics(
    record.diagnostics,
    (text: string) => text,
    verdict,
  );
  const evidence =
    typeof record.evidence === 'string' && isTestTraceEvidence(record.evidence)
      ? record.evidence
      : undefined;
  return {
    answerSummary: answerSummary || legacyFacts,
    coreFacts: legacyFacts || undefined,
    missing: typeof record.missing === 'string' ? record.missing : '',
    reviewKind:
      typeof record.reviewKind === 'string' && isAiReviewKind(record.reviewKind)
        ? record.reviewKind
        : '',
    agreement:
      typeof record.agreement === 'string' && isAiReviewAgreement(record.agreement)
        ? record.agreement
        : 'auto_missing',
    ...(diagnostics ? { diagnostics } : {}),
    ...(evidence ? { evidence } : {}),
  };
};

const riskLevel = (value: string): TestRiskLevel =>
  isTestRiskLevel(value) ? value : 'Q';

const caseStatus = (value: string) => {
  if (value === 'tested' || value === 'completed') return 'completed' as const;
  if (value === 'failed') return 'failed' as const;
  if (value === 'running') return 'running' as const;
  return 'pending' as const;
};

export const mapBatchProgress = (value: unknown): TestBatchProgress => {
  if (typeof value !== 'object' || value === null) return {};
  const record = value as Record<string, unknown>;
  return {
    currentSeq:
      typeof record.currentSeq === 'number' ? record.currentSeq : undefined,
    completed:
      typeof record.completed === 'number' ? record.completed : undefined,
    failed: typeof record.failed === 'number' ? record.failed : undefined,
    message: typeof record.message === 'string' ? record.message : undefined,
    percent: typeof record.percent === 'number' ? record.percent : undefined,
    executorBootId:
      typeof record.executorBootId === 'string'
        ? record.executorBootId
        : undefined,
    instanceChanged:
      typeof record.instanceChanged === 'boolean'
        ? record.instanceChanged
        : undefined,
    rssPeakMb:
      typeof record.rssPeakMb === 'number' ? record.rssPeakMb : undefined,
    lastSampleAt:
      typeof record.lastSampleAt === 'string' ? record.lastSampleAt : undefined,
    lastCaseSeq:
      typeof record.lastCaseSeq === 'number' ? record.lastCaseSeq : undefined,
    lastCaseMs:
      typeof record.lastCaseMs === 'number' ? record.lastCaseMs : undefined,
    caseStartedAt:
      typeof record.caseStartedAt === 'string'
        ? record.caseStartedAt
        : undefined,
    memPeakAnonMb:
      typeof record.memPeakAnonMb === 'number'
        ? record.memPeakAnonMb
        : undefined,
    memAnonMb:
      typeof record.memAnonMb === 'number' ? record.memAnonMb : undefined,
    memCurrentMb:
      typeof record.memCurrentMb === 'number'
        ? record.memCurrentMb
        : undefined,
    memLimitMb:
      typeof record.memLimitMb === 'number' ? record.memLimitMb : undefined,
    memSource:
      record.memSource === 'cgroup-v2' ||
      record.memSource === 'cgroup-v1' ||
      record.memSource === 'none'
        ? record.memSource
        : undefined,
    nodeRssMb:
      typeof record.nodeRssMb === 'number' ? record.nodeRssMb : undefined,
    memWarn: typeof record.memWarn === 'string' ? record.memWarn : undefined,
    kernelOom:
      typeof record.kernelOom === 'boolean' ? record.kernelOom : undefined,
    recycles:
      typeof record.recycles === 'number' ? record.recycles : undefined,
  };
};

const numberArray = (value: unknown): number[] =>
  Array.isArray(value)
    ? value.filter((item): item is number => typeof item === 'number')
    : [];

export interface TestCaseRunStats {
  runCount: number;
  lastRunAt: Date | null;
  lastVerdict: TestVerdict | null;
  lastFinalSource?: TestFinalSource | null;
  lastFinalReason?: string;
  lastAutoVerdict?: TestVerdict | null;
  lastAutoRule?: string;
  lastAutoReason?: string;
  lastManualReason?: string;
}

const EMPTY_CASE_STATS: TestCaseRunStats = {
  runCount: 0,
  lastRunAt: null,
  lastVerdict: null,
};

export const mapTestRunInsight = (row: TestRunInsightRow): TestRunInsight => ({
  id: row.id,
  runId: row.runId,
  seq: row.seq,
  category: isRunInsightCategory(row.category) ? row.category : 'unknown',
  summary: row.summary,
  suggestion: row.suggestion,
  confidence: isTestAiConfidence(row.confidence) ? row.confidence : 'low',
  model: row.model,
  latencyMs: row.latencyMs,
  operator: row.operator ?? null,
  updatedAt: row.updatedAt.toISOString(),
});

const mapCaseQuality = (row: TestCaseRow): TestCase['quality'] => {
  if (!row.qualityLevel || !isTestCaseQualityLevel(row.qualityLevel)) {
    return null;
  }
  return {
    level: row.qualityLevel,
    issue: row.qualityIssue ?? '',
    suggestion: row.qualitySuggestion ?? '',
    checkedAt: iso(row.qualityCheckedAt ?? null),
  };
};

export const mapTestCase = (
  row: TestCaseRow,
  stats: TestCaseRunStats = EMPTY_CASE_STATS,
  groupName: string | null = null,
): TestCase => ({
  seq: row.seq,
  content: row.content,
  capability: row.capability,
  instrType: row.instrType,
  category: row.category,
  riskLevel: riskLevel(row.riskLevel),
  evidenceMode: row.evidenceMode,
  accessMode: isTestCaseAccessMode(row.accessMode) ? row.accessMode : 'write',
  accessModeReason: row.accessModeReason,
  module: isTestCaseModule(row.module) ? row.module : 'unclassified',
  moduleSource: isTestCaseModuleSource(row.moduleSource)
    ? row.moduleSource
    : 'default',
  moduleReason: row.moduleReason,
  groupId: row.groupId ?? null,
  groupName,
  writeSpec: parseWriteSpec(row.writeSpec),
  factSpec: parseFactSpec(row.factSpec),
  status: isTestCaseStatus(row.status) ? row.status : caseStatus(row.status),
  active: row.active,
  note: row.note,
  historyResult: row.historyResult,
  attachment: row.attachment,
  fingerprint: row.fingerprint,
  prevFingerprint: row.prevFingerprint,
  source: row.source,
  firstSeen: iso(row.firstSeen),
  lastSeen: iso(row.lastSeen),
  runCount: stats.runCount,
  lastRunAt: iso(stats.lastRunAt),
  lastVerdict: stats.lastVerdict,
  lastFinalSource: stats.lastFinalSource ?? null,
  lastFinalReason: stats.lastFinalReason ?? '',
  lastAutoVerdict: stats.lastAutoVerdict ?? null,
  lastAutoRule: stats.lastAutoRule ?? '',
  lastAutoReason: stats.lastAutoReason ?? '',
  lastManualReason: stats.lastManualReason ?? '',
  quality: mapCaseQuality(row),
});

export const mapTestBatch = (row: TestBatchRow): TestBatch => ({
  id: row.id,
  groupId: row.groupId ?? null,
  batchLabel: undefined,
  runType: isTestRunType(row.runType) ? row.runType : 'official',
  siteKey: row.siteKey,
  scope: row.scope,
  safety: isTestSafety(row.safety) ? row.safety : 'readonly',
  status: isTestBatchStatus(row.status) ? row.status : 'failed',
  caseSeqs: numberArray(row.caseSeqs),
  total: row.total,
  completedCount: row.completedCount,
  failedCount: row.failedCount,
  currentSeq: row.currentSeq,
  stopRequested: row.stopRequested,
  env: row.env,
  bootId: row.bootId,
  progress: mapBatchProgress(row.progress),
  error: row.error,
  startedAt: iso(row.startedAt),
  finishedAt: iso(row.finishedAt),
  createdAt: row.createdAt.toISOString(),
  workerId: row.workerId,
  leaseExpiresAt: iso(row.leaseExpiresAt),
  attempt: row.attempt,
  autoResumeCount: row.autoResumeCount,
  resumeFromSeq: row.resumeFromSeq,
  aConfirmed: row.aConfirmed,
  aConfirmedBy: row.aConfirmedBy,
  aConfirmedAt: iso(row.aConfirmedAt),
  writeBaseline: parseWriteBaseline(row.writeBaseline),
  restoreStatus: row.restoreStatus ?? '',
  restoreCheckedAt: iso(row.restoreCheckedAt ?? null),
  planId: row.planId ?? null,
  planSegmentIndex: row.planSegmentIndex ?? null,
  reasonCode: row.reasonCode ?? '',
  origin: row.origin ?? '',
  aiSummary: row.aiSummary,
  aiSummaryAt: iso(row.aiSummaryAt ?? null),
  aiSummaryFingerprint: mapSummaryFingerprint(row.aiSummaryFingerprint),
  archivedAt: iso(row.archivedAt ?? null),
  archivedBytes: row.archivedBytes ?? 0,
  statsSnapshot: mapTestBatchStatsSnapshot(row.statsSnapshot),
  modelMeta: parseBatchModelMeta(row.modelMeta),
});

export const mapTestWorker = (row: TestWorkerRow): TestWorkerState => ({
  workerId: row.workerId,
  name: row.name,
  status: isTestWorkerStatus(row.status) ? row.status : 'offline',
  version: row.version,
  currentBatchId: row.currentBatchId,
  lastHeartbeatAt: iso(row.lastHeartbeatAt),
});

export const mapTestJudgment = (
  row: TestJudgmentRow,
  answer = '',
): TestJudgment => {
  const autoVerdict = isTestVerdict(row.autoVerdict)
    ? row.autoVerdict
    : 'not_judged';
  const manualVerdict =
    row.manualVerdict && isTestManualVerdict(row.manualVerdict)
      ? row.manualVerdict
      : null;
  const aiVerdict =
    row.aiVerdict && isTestVerdict(row.aiVerdict) ? row.aiVerdict : null;
  const resolved = resolveFinalVerdict({
    autoVerdict: row.autoVerdict,
    autoRule: row.autoRule,
    manualVerdict: row.manualVerdict,
    aiVerdict: row.aiVerdict,
    aiConfidence: row.aiConfidence,
    factCheck: parseFactCheck(row.factCheck),
  });
  const finalVerdict = isTestVerdict(row.finalVerdict)
    ? row.finalVerdict
    : resolved.verdict;
  const finalSource = isTestFinalSource(row.finalSource)
    ? row.finalSource
    : resolved.source;
  const aiReview: TestJudgment['aiReview'] = aiVerdict
    ? {
        verdict: aiVerdict,
        reason: row.aiReason ?? '',
        confidence:
          row.aiConfidence && isTestAiConfidence(row.aiConfidence)
            ? row.aiConfidence
            : 'low',
        quote: row.aiQuote ?? '',
        model: row.aiModel ?? '',
        reviewedAt: iso(row.aiReviewedAt),
        applied: finalSource === 'ai' && finalVerdict === aiVerdict,
        ...parseAiDetail(row.aiDetail, row.aiVerdict),
      }
    : null;
  return {
    runId: row.runId,
    seq: row.seq,
    autoVerdict,
    autoLayer: row.autoLayer,
    autoRule: row.autoRule,
    autoReason: formatJudgmentReason({
      rule: row.autoRule,
      reason: row.autoReason,
      answer,
    }),
    autoReasonBrief: formatJudgmentReasonBrief({
      rule: row.autoRule,
      reason: row.autoReason,
      answer,
    }),
    autoRuleVersion: row.autoRuleVersion,
    judgedAt: iso(row.judgedAt),
    manualVerdict,
    manualReason: row.manualReason ?? '',
    manualBy: row.manualBy,
    manualAt: iso(row.manualAt),
    finalVerdict,
    finalSource,
    finalReason: row.finalReason || '',
    factCheck: parseFactCheck(row.factCheck),
    autoOverridden: finalSource === 'ai' && finalVerdict !== autoVerdict,
    aiReview,
  };
};

export const mapTestAiReviewLog = (
  row: TestAiReviewLogRow,
): TestAiReviewLog => ({
  id: row.id,
  runId: row.runId,
  seq: row.seq,
  verdict: isTestVerdict(row.verdict) ? row.verdict : 'review',
  confidence: isTestAiConfidence(row.confidence) ? row.confidence : 'low',
  reason: row.reason,
  quote: row.quote,
  model: row.model,
  operator: row.operator ?? '',
  latencyMs: row.latencyMs,
  applied: row.applied,
  createdAt: iso(row.createdAt) ?? '',
  ...parseAiDetail(row.detail, row.verdict),
});

export const mapTestArtifact = (row: TestArtifactRow): TestArtifact => ({
  id: row.id,
  kind: isTestArtifactKind(row.kind) ? row.kind : 'screenshot',
  storage: row.storage,
  label: row.label,
  sizeBytes: row.sizeBytes,
  sha256: row.sha256,
  runId: row.runId,
  createdAt: row.createdAt.toISOString(),
  archivedAt: iso(row.archivedAt ?? null),
});

export const mapTestReadback = (row: {
  id: string;
  batchId: string;
  seq: number;
  phase: string;
  target: string;
  consistency: string;
  reason: string;
  answer: string;
  shots: unknown;
  source: string;
  capturedAt: Date;
  telemetry: unknown;
  factCheck: unknown;
}): TestReadback => ({
  id: row.id,
  batchId: row.batchId,
  seq: row.seq,
  phase: row.phase,
  target: row.target,
  consistency: row.consistency,
  reason: row.reason,
  answer: row.answer,
  shots: Array.isArray(row.shots)
    ? row.shots.filter((item): item is string => typeof item === 'string')
    : [],
  source: row.source,
  capturedAt: row.capturedAt.toISOString(),
  telemetry: parseTelemetrySnapshot(row.telemetry),
  factCheck: parseFactCheck(row.factCheck),
});

const evidenceSummary = (
  row: TestRunRow,
  artifactCount: number,
  readbackConsistency: string,
): TestEvidenceSummary => {
  const completeTypes: TestEvidenceType[] = [];
  if (row.answer.trim().length > 0) completeTypes.push('answer');
  if (artifactCount > 0) completeTypes.push('screenshot');
  if (row.stateBeforeSha || row.stateAfterSha) {
    completeTypes.push('state_fingerprint');
  }
  if (readbackConsistency !== 'none' && readbackConsistency !== 'unknown') {
    completeTypes.push('readback');
  }
  const missingTypes = (
    ['answer', 'screenshot', 'state_fingerprint', 'readback'] as TestEvidenceType[]
  ).filter((type: TestEvidenceType) => !completeTypes.includes(type));
  return {
    answer: row.answer.trim().length > 0,
    screenshotCount: artifactCount,
    stateFingerprint: Boolean(row.stateBeforeSha || row.stateAfterSha),
    readbackConsistency,
    completeTypes,
    missingTypes,
  };
};

export const mapTestRunSummary = (
  row: TestRunRow,
  content: string,
  judgment: TestJudgment | null,
  artifactCount: number,
  readbackConsistency = 'none',
): TestRunSummary => ({
  id: row.id,
  batchId: row.batchId,
  seq: row.seq,
  content,
  status: isTestRunStatus(row.status) ? row.status : 'failed',
  answer: row.answer,
  answerMs: row.answerMs,
  durationMs: row.durationMs,
  turns: row.turns,
  riskLevel: riskLevel(row.riskLevel),
  evidenceMode: row.evidenceMode,
  error: row.error,
  env: row.env,
  startedAt: iso(row.startedAt),
  finishedAt: iso(row.finishedAt),
  judgment,
  artifactCount,
  prevSeq: row.prevSeq,
  stateBeforeSha: row.stateBeforeSha,
  stateAfterSha: row.stateAfterSha,
  stateChanged: row.stateChanged,
  evidence: evidenceSummary(row, artifactCount, readbackConsistency),
});
