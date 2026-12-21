import { useEffect } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowLeft,
  GitCompareArrows,
  RefreshCw,
  RotateCcw,
  Square,
} from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@client/src/components/ui/badge';
import { Button } from '@client/src/components/ui/button';
import { Progress } from '@client/src/components/ui/progress';
import { Skeleton } from '@client/src/components/ui/skeleton';
import { getApiErrorMessage } from '@client/src/lib/api-error';
import {
  MEM_SOURCE_LABELS,
  batchProgressPercent,
  batchStatusTone,
  formatDuration,
  formatMb,
  formatTime,
  isActiveBatchStatus,
  isResumeableBatchStatus,
  shortId,
} from '@client/src/lib/test-bench-format';
import {
  useResumeTestBatch,
  useRetryTestBatchRestore,
  useStopTestBatch,
  useTestBatch,
  useUpdateBatchRunType,
} from '@client/src/hooks/use-test-bench';
import {
  TEST_BATCH_SCOPE_LABELS,
  TEST_BATCH_STATUS_LABELS,
  TEST_REASON_CODE_LABELS,
  TEST_RUN_TYPE_LABELS,
  TEST_SAFETY_LABELS,
  isTestReasonCode,
  type TestBatchScope,
  type TestReadback,
  type TestRunSummary,
} from '@shared/api.interface';
import BatchSummaryCard from './components/BatchSummaryCard';
import BatchWriteTelemetryPanel from './components/BatchWriteTelemetryPanel';
import JsonBlock from './components/JsonBlock';
import RunList from './components/RunList';
import StatusPill from './components/StatusPill';

const EMPTY_RUNS: TestRunSummary[] = [];
const EMPTY_READBACKS: TestReadback[] = [];

const thresholdMb = (limitMb: number | undefined, ratio: number): string =>
  typeof limitMb === 'number' && Number.isFinite(limitMb)
    ? `≈ ${Math.round(limitMb * ratio)} MB`
    : '—';

const TestBatchDetail = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const detailQuery = useTestBatch(id ?? null);
  const stopBatch = useStopTestBatch();
  const resumeBatch = useResumeTestBatch();
  const retryRestore = useRetryTestBatchRestore();
  const updateRunType = useUpdateBatchRunType();

  const detail = detailQuery.data ?? null;
  const batch = detail?.batch ?? null;
  const runs: TestRunSummary[] = detail?.runs ?? EMPTY_RUNS;
  const readbacks: TestReadback[] = detail?.readbacks ?? EMPTY_READBACKS;

  const active = batch ? isActiveBatchStatus(batch.status) : false;
  const resumeable = batch
    ? !batch.archivedAt && isResumeableBatchStatus(batch.status)
    : false;
  const canReclassify = Boolean(
    batch &&
      !batch.archivedAt &&
      ['completed', 'failed', 'stopped', 'interrupted'].includes(batch.status),
  );
  const percent = batch ? batchProgressPercent(batch) : 0;
  const observation = batch?.progress;
  const caseStartedAt = observation?.caseStartedAt ?? null;
  const caseElapsedMs =
    active && caseStartedAt
      ? Date.now() - new Date(caseStartedAt).getTime()
      : null;
  const hasObservation = Boolean(
    observation &&
      (typeof observation.rssPeakMb === 'number' ||
        observation.executorBootId ||
        typeof observation.lastCaseSeq === 'number' ||
        caseElapsedMs !== null),
  );
  const terminalStatus = batch?.status;
  const reasonCode: string = batch?.reasonCode ?? '';
  const reasonLabel: string = isTestReasonCode(reasonCode)
    ? TEST_REASON_CODE_LABELS[reasonCode]
    : '';
  const memSourceLabel =
    MEM_SOURCE_LABELS[observation?.memSource ?? ''] ?? '—';
  const canRetryRestore = Boolean(
    batch &&
      batch.safety === 'controlled' &&
      batch.restoreStatus !== 'confirmed' &&
      ['completed', 'failed', 'stopped', 'interrupted'].includes(batch.status),
  );
  const restoreLabel =
    batch?.restoreStatus === 'confirmed'
      ? '复原已确认'
      : batch?.restoreStatus === 'failed'
        ? '复原失败'
        : batch?.restoreStatus === 'armed'
          ? '待复原确认'
          : '';
  const resourceItems: { label: string; value: string }[] = [
    { label: '匿名内存当前', value: formatMb(observation?.memAnonMb) },
    { label: '匿名内存峰值', value: formatMb(observation?.memPeakAnonMb) },
    { label: 'cgroup 上限', value: formatMb(observation?.memLimitMb) },
    { label: '采样来源', value: memSourceLabel },
    {
      label: '软阈值 0.65',
      value: thresholdMb(observation?.memLimitMb, 0.65),
    },
    {
      label: '硬阈值 0.82',
      value: thresholdMb(observation?.memLimitMb, 0.82),
    },
    { label: 'Node RSS', value: formatMb(observation?.nodeRssMb) },
    {
      label: '执行实例',
      value: shortId(observation?.executorBootId ?? null),
    },
    {
      label: '会话重建次数',
      value:
        typeof observation?.recycles === 'number'
          ? String(observation.recycles)
          : '—',
    },
  ];

  useEffect(() => {
    if (!terminalStatus) return;
    if (['completed', 'failed', 'stopped', 'interrupted'].includes(terminalStatus)) {
      void queryClient.invalidateQueries({ queryKey: ['test', 'overview'] });
      void queryClient.invalidateQueries({ queryKey: ['test', 'cases'] });
      void queryClient.invalidateQueries({ queryKey: ['test', 'batches'] });
    }
  }, [terminalStatus, queryClient]);

  const handleStop = (): void => {
    if (!batch) {
      return;
    }
    stopBatch.mutate(batch.id, {
      onSuccess: (data) => {
        toast.success(`已请求停止，批次状态：${TEST_BATCH_STATUS_LABELS[data.status]}`);
      },
      onError: (error) => toast.error(getApiErrorMessage(error, '停止批次失败')),
    });
  };

  const handleResume = (): void => {
    if (!batch) {
      return;
    }
    resumeBatch.mutate(batch.id, {
      onSuccess: (data) => {
        toast.success('已续跑该批次');
        navigate(`/batches/${data.batchId}`);
      },
      onError: (error) => toast.error(getApiErrorMessage(error, '续跑失败')),
    });
  };

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <Link
          to="/console"
          className="inline-flex items-center gap-1.5 text-[12px] text-muted-foreground transition-colors hover:text-primary"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
          返回测试台
        </Link>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="font-display text-[24px] leading-tight font-semibold">
            批次详情
          </h1>
          {batch ? (
            <StatusPill
              label={TEST_BATCH_STATUS_LABELS[batch.status]}
              tone={batchStatusTone(batch.status)}
            />
          ) : null}
          {batch ? (
            <Badge variant="outline" className="text-[10px] text-muted-foreground">
              {TEST_RUN_TYPE_LABELS[batch.runType]}
            </Badge>
          ) : null}
          {batch?.archivedAt ? (
            <Badge variant="outline" className="text-[10px] text-muted-foreground">
              已归档
            </Badge>
          ) : null}
          <span className="tnum text-[11px] break-all text-muted-foreground">
            {id}
          </span>
          <div className="ml-auto flex items-center gap-2">
            {batch && canReclassify ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={updateRunType.isPending}
                onClick={() =>
                  updateRunType.mutate(
                    {
                      batchId: batch.id,
                      runType:
                        batch.runType === 'official' ? 'dev_test' : 'official',
                    },
                    {
                      onSuccess: () =>
                        toast.success(
                          batch.runType === 'official'
                            ? '已标记为开发自测'
                            : '已标记为正式回归',
                        ),
                      onError: (error) =>
                        toast.error(getApiErrorMessage(error, '修改批次类型失败')),
                    },
                  )
                }
              >
                {batch.runType === 'official' ? '标记为自测' : '标记为正式'}
              </Button>
            ) : null}
            {batch ? (
              <Button size="sm" variant="outline" asChild>
                <Link to={`/compare?left=${batch.id}`}>
                  <GitCompareArrows className="h-3.5 w-3.5" aria-hidden />
                  对比批次
                </Link>
              </Button>
            ) : null}
            {resumeable ? (
              <Button
                size="sm"
                variant="outline"
                data-ai-section-type="button"
                onClick={handleResume}
                disabled={resumeBatch.isPending}
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden />
                {resumeBatch.isPending ? '续跑中' : '续跑批次'}
              </Button>
            ) : null}
            {batch && active ? (
              <Button
                size="sm"
                variant="destructive"
                data-ai-section-type="button"
                onClick={handleStop}
                disabled={stopBatch.isPending || batch.status === 'stopping'}
              >
                <Square className="h-3.5 w-3.5" aria-hidden />
                {batch.status === 'stopping'
                  ? '停止中'
                  : batch.status === 'queued'
                    ? '撤销排队'
                    : '停止批次'}
              </Button>
            ) : null}
          </div>
        </div>
      </div>

      {batch?.archivedAt ? (
        <div className="rounded-lg border border-border bg-muted/40 px-4 py-3 text-[12px] leading-relaxed text-muted-foreground">
          大体积数据库内联截图与报告正文已按冷数据策略归档，核心判定、回答与统计摘要完整保留。
          该批次已锁定只读：不能续跑，也不能重新生成 HTML 报告。
        </div>
      ) : null}

      {detailQuery.isLoading && !detail ? (
        <div className="space-y-3">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {Array.from({ length: 4 }).map((_, index) => (
              <div
                key={index}
                className="space-y-2 rounded-lg border border-border bg-card p-5"
              >
                <Skeleton className="h-3 w-16" />
                <Skeleton className="h-6 w-12" />
              </div>
            ))}
          </div>
          <div className="space-y-2 rounded-lg border border-border bg-card p-4">
            {Array.from({ length: 4 }).map((_, index) => (
              <Skeleton key={index} className="h-4 w-full" />
            ))}
          </div>
        </div>
      ) : null}

      {detailQuery.isError ? (
        <div className="flex flex-col items-start gap-2 rounded-lg border border-border bg-card px-5 py-6">
          <p className="flex items-center gap-2 text-[13px] text-status-fail">
            <AlertTriangle className="h-4 w-4" aria-hidden />
            {getApiErrorMessage(detailQuery.error, '批次读取失败')}
          </p>
          <Button
            size="sm"
            variant="outline"
            data-ai-section-type="button"
            onClick={() => void detailQuery.refetch()}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />
            重试
          </Button>
        </div>
      ) : null}

      {batch ? (
        <>
          <section className="space-y-4 rounded-lg border border-border bg-card p-5">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {[
                { label: '用例总数', value: String(batch.total) },
                { label: '已完成', value: String(batch.completedCount) },
                { label: '失败', value: String(batch.failedCount) },
                {
                  label: '当前序号',
                  value: batch.currentSeq === null ? '—' : String(batch.currentSeq),
                },
              ].map((item) => (
                <div key={item.label}>
                  <p className="text-[11px] text-muted-foreground">{item.label}</p>
                  <p className="tnum font-display mt-1 text-[24px] leading-none font-semibold">
                    {item.value}
                  </p>
                </div>
              ))}
            </div>

            <div className="space-y-2">
              <Progress value={percent} className="h-1.5" />
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-muted-foreground">
                <span className="tnum">进度 {percent}%</span>
                <span className="text-[11px] text-muted-foreground">
                  env {batch.env === 'runtime' ? '运行态' : '预览态'}
                </span>
                <span className="text-[11px] text-muted-foreground">
                  {TEST_BATCH_SCOPE_LABELS[batch.scope as TestBatchScope] ?? batch.scope} ·{' '}
                  {TEST_SAFETY_LABELS[batch.safety]}
                </span>
                {batch.aConfirmed ? (
                  <span className="text-[11px] text-status-running">A 级已确认</span>
                ) : null}
                {restoreLabel ? (
                  <span
                    className={
                      batch.restoreStatus === 'failed'
                        ? 'text-[11px] font-medium text-status-fail'
                        : 'text-[11px] text-muted-foreground'
                    }
                  >
                    {restoreLabel}
                  </span>
                ) : null}
                <span className="tnum break-all">boot {shortId(batch.bootId)}</span>
                <span className="tnum">创建 {formatTime(batch.createdAt)}</span>
                <span className="tnum">结束 {formatTime(batch.finishedAt)}</span>
                <span className="tnum">尝试 {batch.attempt}</span>
                <span className="tnum">续跑起点 {batch.resumeFromSeq ?? '—'}</span>
                <span className="tnum">租约 {formatTime(batch.leaseExpiresAt)}</span>
              </div>
              {active && batch.progress.message ? (
                <p className="break-all text-[12px] text-foreground/75">
                  {batch.progress.message === 'starting'
                    ? '初始化中'
                    : batch.progress.message}
                </p>
              ) : null}
            </div>

            {hasObservation ? (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md border border-border bg-muted/30 px-3 py-2 text-[12px] text-muted-foreground">
                <span className="text-[11px] font-medium text-foreground/70">
                  执行观测
                </span>
                {observation?.executorBootId ? (
                  <span
                    className={
                      observation.instanceChanged
                        ? 'tnum break-all text-status-fail'
                        : 'tnum break-all'
                    }
                  >
                    执行实例 {shortId(observation.executorBootId)}
                    {observation.instanceChanged ? '（与创建实例不同）' : ''}
                  </span>
                ) : null}
                {typeof observation?.rssPeakMb === 'number' ? (
                  <span className="tnum">
                    RSS 峰值 {Math.round(observation.rssPeakMb)} MB
                  </span>
                ) : null}
                {typeof observation?.lastCaseSeq === 'number' ? (
                  <span className="tnum">
                    最近 seq {observation.lastCaseSeq}
                    {typeof observation.lastCaseMs === 'number'
                      ? ` · ${formatDuration(observation.lastCaseMs)}`
                      : ''}
                  </span>
                ) : null}
                {caseElapsedMs !== null ? (
                  <span className="tnum">
                    当前条已运行 {formatDuration(caseElapsedMs)}
                  </span>
                ) : null}
              </div>
            ) : null}

            {canRetryRestore ? (
              <div className="flex flex-wrap items-center gap-2 rounded-md border border-status-review/30 bg-status-review/5 p-3">
                <span className="text-[12px] text-muted-foreground">
                  异常中止后尚未确认亮度复原，管理员可手动重试。
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="ml-auto"
                  disabled={retryRestore.isPending}
                  onClick={() => {
                    if (!batch) return;
                    retryRestore.mutate(batch.id, {
                      onSuccess: (result) => {
                        if (result.restoreStatus === 'confirmed') {
                          toast.success('复原回读已确认');
                        } else {
                          toast.error('复原重试后仍未确认，请到现场检查');
                        }
                      },
                      onError: (error: unknown) => {
                        toast.error(getApiErrorMessage(error, '复原重试失败'));
                      },
                    });
                  }}
                >
                  <RotateCcw className="mr-1.5 h-3.5 w-3.5" aria-hidden />
                  {retryRestore.isPending ? '正在复原…' : '手动重试复原'}
                </Button>
              </div>
            ) : null}

            {batch.error ? (
              <div className="rounded-md border border-status-fail/30 bg-status-fail/5 px-4 py-3">
                <p className="flex items-start gap-2 text-[12px] leading-relaxed text-status-fail">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                  <span className="max-h-60 overflow-auto break-all whitespace-pre-wrap">
                    {batch.error}
                  </span>
                </p>
              </div>
            ) : null}

            {active || resumeable ? (
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                {active
                  ? batch.status === 'queued'
                    ? '排队中，等待 Worker 领取；可撤销排队。Worker 租约过期会被标记为中断，已完成条目保留。'
                    : '批次推进中，本页每 2 秒自动刷新一次状态；停止由服务端回收执行进程，前端只展示状态。'
                  : '该批次已结束，可续跑未执行的用例；续跑会继续该批次，不另建新批次。中断批次从首个未完成 seq 续跑。'}
              </p>
            ) : null}
          </section>

          <BatchSummaryCard
            batch={batch}
            pipelineHealth={detail?.pipelineHealth ?? null}
          />

          <BatchWriteTelemetryPanel readbacks={readbacks} runs={runs} />

          <section className="space-y-4 rounded-lg border border-border bg-card p-5">
            <header className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-[18px] font-semibold">资源与实例</h2>
              {typeof observation?.instanceChanged === 'boolean' ? (
                <StatusPill
                  label={observation.instanceChanged ? '实例已更换' : '实例未变'}
                  tone={observation.instanceChanged ? 'error' : 'pass'}
                />
              ) : null}
              {reasonLabel ? (
                <span className="rounded-full border border-border bg-muted/40 px-2 py-[3px] text-[11px] text-muted-foreground">
                  {reasonLabel}
                </span>
              ) : null}
            </header>

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {resourceItems.map((item) => (
                <div key={item.label}>
                  <p className="text-[11px] text-muted-foreground">{item.label}</p>
                  <p className="tnum mt-1 text-[14px] break-all text-foreground/85">
                    {item.value}
                  </p>
                </div>
              ))}
            </div>

            {observation?.memWarn ? (
              <div className="flex items-start gap-2 rounded-md border border-status-running/40 bg-status-running/10 px-3 py-2.5 text-[12px] leading-relaxed">
                <AlertTriangle
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-status-running"
                  aria-hidden
                />
                <span className="break-words">{observation.memWarn}</span>
              </div>
            ) : null}

            <p className="text-[11px] leading-relaxed text-muted-foreground">
              匿名内存不含 page cache，更接近真实占用；软 0.65 / 硬 0.82 按 cgroup
              上限计算，均为服务端采样值，没有采样时显示「—」。
            </p>
          </section>

          <section className="space-y-3">
            <header className="flex flex-wrap items-end justify-between gap-2">
              <h2 className="font-display text-[18px] font-semibold">运行记录</h2>
              <span className="tnum text-[11px] text-muted-foreground">
                {runs.length} 条
              </span>
            </header>
            <RunList runs={runs} />
          </section>

          <JsonBlock value={detail} title="批次结果 JSON" />
        </>
      ) : null}
    </div>
  );
};

export default TestBatchDetail;
