import type {
  TestBatch,
  TestBatchStatus,
  TestCaseStatus,
  TestRunStatus,
  TestVerdict,
} from '@shared/api.interface';

export type StatusTone = 'pass' | 'fail' | 'running' | 'muted' | 'error';

/** 文字色：主色文字（用于数字、计数） */
export const STATUS_TONE_TEXT: Record<StatusTone, string> = {
  pass: 'text-status-pass',
  fail: 'text-status-fail',
  running: 'text-status-running',
  muted: 'text-muted-foreground',
  error: 'text-status-error',
};

/** 徽章配色：状态点的分色底 */
export const STATUS_TONE_PILL: Record<StatusTone, string> = {
  pass: 'border-status-pass/40 bg-status-pass/10 text-status-pass',
  fail: 'border-status-fail/40 bg-status-fail/10 text-status-fail',
  running: 'border-status-running/40 bg-status-running/10 text-status-running',
  muted: 'border-border bg-muted text-muted-foreground',
  error: 'border-status-error/40 bg-status-error/10 text-status-error',
};

export const STATUS_TONE_DOT: Record<StatusTone, string> = {
  pass: 'bg-status-pass',
  fail: 'bg-status-fail',
  running: 'bg-status-running',
  muted: 'bg-status-idle',
  error: 'bg-status-error',
};

export const ACTIVE_BATCH_STATUSES: TestBatchStatus[] = [
  'queued',
  'running',
  'stopping',
];

export const RESUMEABLE_BATCH_STATUSES: TestBatchStatus[] = ['stopped', 'failed'];

export const isActiveBatchStatus = (status: TestBatchStatus): boolean =>
  ACTIVE_BATCH_STATUSES.includes(status);

export const isResumeableBatchStatus = (status: TestBatchStatus): boolean =>
  RESUMEABLE_BATCH_STATUSES.includes(status);

export const batchStatusTone = (status: TestBatchStatus): StatusTone => {
  switch (status) {
    case 'completed':
      return 'pass';
    case 'failed':
      return 'fail';
    case 'queued':
    case 'running':
    case 'stopping':
      return 'running';
    case 'stopped':
      return 'muted';
    case 'interrupted':
    default:
      return 'error';
  }
};

export const runStatusTone = (status: TestRunStatus): StatusTone => {
  switch (status) {
    case 'completed':
      return 'pass';
    case 'failed':
      return 'fail';
    case 'queued':
    case 'running':
      return 'running';
    case 'stopped':
    default:
      return 'muted';
  }
};

export const verdictTone = (verdict: TestVerdict): StatusTone => {
  switch (verdict) {
    case 'pass':
      return 'pass';
    case 'fail':
      return 'fail';
    case 'blocked_by_env':
      return 'error';
    case 'review':
    case 'not_applicable':
    case 'unsupported':
    case 'not_judged':
    default:
      return 'muted';
  }
};

export const caseStatusTone = (status: TestCaseStatus): StatusTone => {
  switch (status) {
    case 'completed':
      return 'pass';
    case 'failed':
      return 'fail';
    case 'running':
      return 'running';
    case 'pending':
    default:
      return 'muted';
  }
};

/** 进度百分比：优先按完成 + 失败条数计算，total 未知时退回服务端 percent */
export function batchProgressPercent(batch: TestBatch): number {
  const done = batch.completedCount + batch.failedCount;
  const computed =
    batch.total > 0 ? Math.round((done / batch.total) * 100) : 0;
  const raw =
    batch.total > 0 || typeof batch.progress.percent !== 'number'
      ? computed
      : batch.progress.percent;
  return Math.max(0, Math.min(100, raw));
}

/** 批次耗时：有结束时间按区间，运行中按到当前 */
export function batchElapsedMs(
  batch: TestBatch,
  now: number = Date.now(),
): number | null {
  const startIso = batch.startedAt ?? batch.createdAt;
  const start = new Date(startIso).getTime();
  if (Number.isNaN(start)) {
    return null;
  }
  if (batch.finishedAt) {
    const end = new Date(batch.finishedAt).getTime();
    return Number.isNaN(end) ? null : Math.max(0, end - start);
  }
  if (isActiveBatchStatus(batch.status)) {
    return Math.max(0, now - start);
  }
  return null;
}

export function formatDuration(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) {
    return '—';
  }
  if (ms < 1000) {
    return `${Math.round(ms)} ms`;
  }
  if (ms < 60000) {
    return `${(ms / 1000).toFixed(1)} s`;
  }
  const minutes = Math.floor(ms / 60000);
  const seconds = Math.round((ms % 60000) / 1000);
  return `${minutes} 分 ${seconds} s`;
}

export function formatTime(iso: string | null | undefined): string {
  if (!iso) {
    return '—';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString('zh-CN', { hour12: false });
}

export function shortId(value: string | null | undefined, length = 8): string {
  if (!value) {
    return '—';
  }
  return value.slice(0, length);
}

export const MEM_SOURCE_LABELS: Record<string, string> = {
  'cgroup-v2': 'cgroup v2',
  'cgroup-v1': 'cgroup v1',
  none: '未读到 cgroup 上限',
};

/** 内存数值统一显示 MB，缺采样值显示短横线，不用 0 伪造 */
export function formatMb(value: number | undefined): string {
  return typeof value === 'number' && Number.isFinite(value)
    ? `${Math.round(value)} MB`
    : '—';
}

export function toMetricText(value: unknown): string | null {
  if (typeof value === 'string' && value.trim().length > 0) {
    return value;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return null;
}

export function summarizeAnswer(answer: string, maxLength = 120): string {
  const compact = answer.replace(/\s+/gu, ' ').trim();
  if (!compact) {
    return '（无回答内容）';
  }
  return compact.length > maxLength
    ? `${compact.slice(0, maxLength)}…`
    : compact;
}
