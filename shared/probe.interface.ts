/* 前后端共享的类型写在这里 */

export const PROBE_CHECK_KEYS = [
  'chromium_launch',
  'shared_session',
  'artifact_persistence',
  'batch_endurance',
  'browser_libs',
  'browser_endurance',
] as const;

export type ProbeCheckKey = (typeof PROBE_CHECK_KEYS)[number];

export const isProbeCheckKey = (value: string): value is ProbeCheckKey =>
  (PROBE_CHECK_KEYS as readonly string[]).includes(value);

export interface ProbeCheckDefinition {
  key: ProbeCheckKey;
  order: number;
  title: string;
  criterion: string;
  purpose: string;
  evidence: string;
}

export const PROBE_CHECKS: ProbeCheckDefinition[] = [
  {
    key: 'chromium_launch',
    order: 1,
    title: '容器内启动 Chromium',
    criterion:
      '在后端运行环境中执行 launch()，不是打开网页，而是真的启动浏览器进程',
    purpose:
      '确认容器里有可执行文件、系统依赖与进程权限；记录实际生效的路径、版本与 launch 参数。',
    evidence: '浏览器版本、可执行路径、launch 参数、启动耗时',
  },
  {
    key: 'shared_session',
    order: 2,
    title: '同一会话跨用例',
    criterion: '连续跑两条有上下文依赖的用例，且保持同一个浏览器会话',
    purpose:
      '第一条用例写入的状态必须在第二条被读到，否则说明执行被拆成了两次冷启动。',
    evidence: 'contextId、两条用例耗时、第二条读到的状态值',
  },
  {
    key: 'artifact_persistence',
    order: 3,
    title: '截图写入与持久化',
    criterion: '截图写到持久目录，重启容器后还能读',
    purpose:
      '本地临时目录与平台文件存储两路分别记账，区分「同机重启仍可读」和「跨实例可读」。',
    evidence: 'sha256、文件大小、写入 bootId、复检后的可读性',
  },
  {
    key: 'batch_endurance',
    order: 4,
    title: '批次连续执行',
    criterion: '连续跑至少 10 条或一整批，不被请求超时、容器休眠或任务时限杀掉',
    purpose:
      '记录逐条与总耗时、进程内存与结束状态，观察响应之后的执行是否被冻结或终止。',
    evidence: '条数、逐条耗时、总耗时、进程内存、是否中断',
  },
  {
    key: 'browser_libs',
    order: 5,
    title: '内置浏览器依赖诊断',
    criterion:
      '能枚举浏览器缺失的系统库、host glibc 与所需 GLIBC 符号版本，并确认补齐条件成立',
    purpose:
      '判断能否把缺失的 .so 闭包随应用带到运行态：缺库可枚举、符号版本兼容、磁盘与内存够用。不要求当前已经能启动浏览器。',
    evidence: 'host glibc、所需 GLIBC 符号、缺库清单、字体、/tmp 与内存上限',
  },
  {
    key: 'browser_endurance',
    order: 6,
    title: '无请求长跑存活',
    criterion:
      '发起后 10 分钟内不产生任何请求，执行实例仍每 10 秒写一次进度，且没有被回收或冻结',
    purpose:
      '验证 FaaS 实例在无请求期间是否会被冻结；这直接决定应用内执行能否活过一个完整批次。',
    evidence: '逐次进度时间戳、最大间隔、进度覆盖率、实例 bootId',
  },
];

export const PROBE_RUN_STATUSES = [
  'queued',
  'running',
  'passed',
  'failed',
  'error',
] as const;

export type ProbeRunStatus = (typeof PROBE_RUN_STATUSES)[number];

export const isProbeRunStatus = (value: string): value is ProbeRunStatus =>
  (PROBE_RUN_STATUSES as readonly string[]).includes(value);

export const PROBE_RUN_STATUS_LABELS: Record<ProbeRunStatus, string> = {
  queued: '排队中',
  running: '运行中',
  passed: '通过',
  failed: '未通过',
  error: '执行出错',
};

export type ProbeBadgeStatus = ProbeRunStatus | 'idle' | 'unverified' | 'missing';

export const PROBE_BADGE_STATUS_LABELS: Record<ProbeBadgeStatus, string> = {
  idle: '未运行',
  unverified: '未验证',
  missing: '未完成',
  queued: '排队中',
  running: '运行中',
  passed: '通过',
  failed: '未通过',
  error: '执行出错',
};

export const PROBE_STEP_STATUSES = [
  'running',
  'passed',
  'failed',
  'error',
] as const;

export type ProbeStepStatus = (typeof PROBE_STEP_STATUSES)[number];

export const isProbeStepStatus = (value: string): value is ProbeStepStatus =>
  (PROBE_STEP_STATUSES as readonly string[]).includes(value);

export const PROBE_STEP_STATUS_LABELS: Record<ProbeStepStatus, string> = {
  running: '执行中',
  passed: '完成',
  failed: '未通过',
  error: '出错',
};

export type ProbeArtifactKind = 'screenshot' | 'evidence';

export type ProbeArtifactStorage = 'local_tmp' | 'platform_file';

export interface ProbeArtifact {
  id: string;
  runId: string;
  kind: ProbeArtifactKind;
  storage: ProbeArtifactStorage;
  locator: string;
  sizeBytes: number;
  sha256: string;
  bootId: string;
  readableAfterRestart: boolean | null;
  lastVerifiedAt: string | null;
  createdAt: string;
}

export interface ProbeStep {
  id: string;
  runId: string;
  seq: number;
  label: string;
  status: ProbeStepStatus;
  startedAt: string;
  endedAt: string | null;
  durationMs: number | null;
  output: string | null;
  errorDetail: string | null;
}

export interface ProbeRun {
  id: string;
  checkKey: ProbeCheckKey;
  status: ProbeRunStatus;
  bootId: string;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  params: Record<string, unknown>;
  metrics: Record<string, unknown>;
  summary: string | null;
  errorMessage: string | null;
  createdBy: string;
  createdAt: string;
  steps: ProbeStep[];
  artifacts: ProbeArtifact[];
}

export interface ProbeCheckState {
  key: ProbeCheckKey;
  latestRun: ProbeRun | null;
  badge: ProbeBadgeStatus;
  note: string;
}

export interface ProbeEnvironment {
  bootId: string;
  env: string;
  pid: number;
  nodeVersion: string;
  cwd: string;
  cwdWritable: boolean;
  tmpWritable: boolean;
  chromePath: string | null;
  chromeVersion: string | null;
  startedAt: string;
}

export const PROBE_VERDICT_KEYS = [
  'not_run',
  'all_passed',
  'partial',
  'failed',
  'insufficient',
] as const;

export type ProbeVerdictKey = (typeof PROBE_VERDICT_KEYS)[number];

export const PROBE_VERDICT_TITLES: Record<ProbeVerdictKey, string> = {
  not_run: '尚未执行任何检查',
  all_passed: '硬检查全部通过',
  partial: '部分检查通过，结论暂不成立',
  failed: '存在未通过项，全托管不成立',
  insufficient: '证据不足，结论不成立',
};

export interface ProbeVerdict {
  key: ProbeVerdictKey;
  title: string;
  detail: string;
  passedCount: number;
  failedCount: number;
  requiredCount: number;
  architecture: string;
}

export interface ProbeOverviewResponse {
  environment: ProbeEnvironment;
  checks: ProbeCheckState[];
  verdict: ProbeVerdict;
}

export type ProbeExecutor = 'system_chrome' | 'bundled_chromium';

export interface StartProbeRunRequest {
  executor?: ProbeExecutor;
  batchSize?: number;
  targetUrl?: string;
  durationMinutes?: number;
}

export interface StartProbeRunResponse {
  runId: string;
}

export interface ProbeRunListResponse {
  items: ProbeRun[];
}

export interface RecheckArtifactsResponse {
  bootId: string;
  checked: number;
  localReadable: number;
  platformReadable: number;
  artifacts: ProbeArtifact[];
}

export interface ProbeReportItem {
  key: ProbeCheckKey;
  title: string;
  criterion: string;
  result: 'passed' | 'failed' | 'unverified';
  evidence: string;
  runId: string | null;
  finishedAt: string | null;
}

export interface AccessGate {
  key: string;
  order: number;
  title: string;
  requirement: string;
  status: ProbeBadgeStatus;
  evidence: string;
}

export interface ProbeReportResponse {
  generatedAt: string;
  environment: ProbeEnvironment;
  items: ProbeReportItem[];
  gates: AccessGate[];
  unverified: string[];
  architecture: string;
  markdown: string;
}
