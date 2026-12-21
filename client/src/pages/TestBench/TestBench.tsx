import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ChevronRight,
  Pause,
  RefreshCw,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@client/src/components/ui/button';
import {
  getApiErrorMessage,
  isBackendUnavailable,
} from '@client/src/lib/api-error';
import { isResumeableBatchStatus } from '@client/src/lib/test-bench-format';
import {
  useResumeTestBatch,
  useStopTestBatch,
  useTestBatches,
  useTestOverview,
  useTestPlanAction,
  useTestPlans,
} from '@client/src/hooks/use-test-bench';
import {
  TEST_BATCH_STATUS_LABELS,
  TEST_WORKER_STATUS_LABELS,
  type TestBatch,
  type TestPlan,
} from '@shared/api.interface';
import ActiveBatchCard from './components/ActiveBatchCard';
import BatchHistory from './components/BatchHistory';
import BatchLaunchPanel from './components/BatchLaunchPanel';
import OverviewRingsCard from './components/OverviewRingsCard';

const EMPTY_BATCHES: TestBatch[] = [];

const TestBench = () => {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const overviewQuery = useTestOverview();
  const [includeDev, setIncludeDev] = useState(false);
  const [autoIncludedDev, setAutoIncludedDev] = useState(false);
  const [batchModelFilter, setBatchModelFilter] = useState('');
  const batchesQuery = useTestBatches(20, includeDev, batchModelFilter);
  const plansQuery = useTestPlans();
  const stopBatch = useStopTestBatch();
  const resumeBatch = useResumeTestBatch();
  const planActions = useTestPlanAction();
  const [resumingId, setResumingId] = useState<string | null>(null);
  const hadActiveBatch = useRef(false);

  const overview = overviewQuery.data ?? null;

  // 若暂无正式批次但存在自测/演示批次，自动开启以便首屏四环与最近批次立即可见
  useEffect(() => {
    if (
      !autoIncludedDev &&
      overview &&
      overview.batchCount === 0 &&
      overview.devBatchCount > 0
    ) {
      setIncludeDev(true);
      setAutoIncludedDev(true);
    }
  }, [autoIncludedDev, overview]);

  const batches: TestBatch[] = batchesQuery.data?.items ?? EMPTY_BATCHES;
  const activeBatch: TestBatch | null = overview?.activeBatch ?? null;
  const latestBatch: TestBatch | null =
    activeBatch ??
    (overview?.currentBatchId
      ? batches.find((batch) => batch.id === overview.currentBatchId) ??
        batches[0] ??
        null
      : batches[0] ?? null);
  const activePlan: TestPlan | null =
    (plansQuery.data?.items ?? []).find(
      (plan: TestPlan) => plan.status === 'queued' || plan.status === 'running',
    ) ?? null;

  useEffect(() => {
    if (hadActiveBatch.current && !activeBatch) {
      void queryClient.invalidateQueries({ queryKey: ['test'] });
    }
    hadActiveBatch.current = Boolean(activeBatch);
  }, [activeBatch, queryClient]);

  const handleStop = (): void => {
    if (!activeBatch) return;
    stopBatch.mutate(activeBatch.id, {
      onSuccess: (data) => {
        toast.success(
          activeBatch.status === 'queued'
            ? '已撤销排队批次'
            : `已请求停止，批次状态：${TEST_BATCH_STATUS_LABELS[data.status]}`,
        );
      },
      onError: (error) => toast.error(getApiErrorMessage(error, '停止批次失败')),
    });
  };

  const handlePausePlan = (): void => {
    if (!activePlan) return;
    planActions.pause.mutate(
      { id: activePlan.id, mode: 'now' },
      {
        onSuccess: () => toast.success('已请求暂停计划，当前段跑完前请稍候'),
        onError: (error) => toast.error(getApiErrorMessage(error, '暂停计划失败')),
      },
    );
  };

  const handleResume = (batchId: string): void => {
    setResumingId(batchId);
    resumeBatch.mutate(batchId, {
      onSuccess: (data) => {
        toast.success('已续跑，正在跳转到批次详情');
        navigate(`/batches/${data.batchId}`);
      },
      onError: (error) => toast.error(getApiErrorMessage(error, '续跑失败')),
      onSettled: () => setResumingId(null),
    });
  };

  const canResumeLatest = Boolean(
    !activeBatch &&
      latestBatch &&
      !latestBatch.archivedAt &&
      isResumeableBatchStatus(latestBatch.status),
  );

  const overviewFailed =
    overviewQuery.isError || (overviewQuery.isSuccess && !overview);

  return (
    <div className="space-y-[14px]">
      {activePlan ? (
        <section className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-status-running/40 bg-status-running/10 px-4 py-2.5">
          <span
            aria-hidden
            className="probe-pulse h-2 w-2 shrink-0 rounded-full bg-status-running"
          />
          <p className="text-[13px] font-medium">
            长跑计划运行中{' '}
            <span className="tnum">
              {activePlan.completedCount}/{activePlan.total}
            </span>
          </p>
          <span className="max-w-[260px] truncate text-[12px] text-muted-foreground">
            {activePlan.name}
          </span>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={handlePausePlan}
              disabled={planActions.pause.isPending}
            >
              <Pause className="h-3.5 w-3.5" aria-hidden />
              {planActions.pause.isPending ? '暂停中' : '暂停计划'}
            </Button>
            <Button size="sm" variant="ghost" asChild>
              <Link to={`/plans/${activePlan.id}`}>
                进入计划页
                <ChevronRight className="h-3.5 w-3.5" aria-hidden />
              </Link>
            </Button>
          </div>
        </section>
      ) : null}

      {overview?.executorMode === 'worker' ? (
        <section className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-border bg-card px-4 py-2.5 text-[12px]">
          <span className="font-medium">执行端</span>
          <span
            className={
              overview.worker && overview.worker.status !== 'offline'
                ? 'text-status-pass'
                : 'text-status-fail'
            }
          >
            {overview.worker
              ? TEST_WORKER_STATUS_LABELS[overview.worker.status]
              : '未注册'}
          </span>
          {overview.worker ? (
            <span className="tnum break-all text-muted-foreground">
              {overview.worker.name} · {overview.worker.workerId}
            </span>
          ) : null}
          <span className="tnum text-muted-foreground">
            排队 {overview.queuedCount}
          </span>
          {overview.worker?.lastHeartbeatAt ? (
            <span className="tnum text-muted-foreground">
              最后心跳{' '}
              {new Date(overview.worker.lastHeartbeatAt).toLocaleTimeString(
                'zh-CN',
              )}
            </span>
          ) : (
            <span className="text-muted-foreground">尚未收到心跳</span>
          )}
        </section>
      ) : null}

      {overviewFailed ? (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-status-fail/30 bg-card px-5 py-4">
          <p className="flex items-center gap-2 text-[13px] text-status-fail">
            <AlertTriangle className="h-4 w-4" aria-hidden />
            {isBackendUnavailable(overviewQuery.error)
              ? '后端正在启动或重启，概览读取失败，正在自动重试'
              : getApiErrorMessage(overviewQuery.error, '概览读取失败')}
          </p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void overviewQuery.refetch()}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />
            重试
          </Button>
        </div>
      ) : null}

      {/* 首屏第 1 块：紧凑执行配置与 1–6 组多模型横评发起台 */}
      <BatchLaunchPanel
        workerMode={overview?.executorMode === 'worker'}
        workerOnline={Boolean(
          overview?.worker && overview.worker.status !== 'offline',
        )}
        queuedCount={overview?.queuedCount ?? 0}
        canStop={Boolean(activeBatch)}
        stopping={stopBatch.isPending}
        onStop={handleStop}
        canResume={canResumeLatest}
        resuming={Boolean(resumingId && latestBatch && resumingId === latestBatch.id)}
        onResume={() => {
          if (latestBatch) handleResume(latestBatch.id);
        }}
        onOpenReport={() => navigate('/reports')}
      />

      {activeBatch ? (
        <ActiveBatchCard
          batch={activeBatch}
          onStop={handleStop}
          stopping={stopBatch.isPending}
        />
      ) : null}

      {/* 首屏第 2 块：执行概况 4 张环形仪表盘卡 */}
      <OverviewRingsCard
        batch={latestBatch}
        isLoadingBatches={batchesQuery.isLoading && !batchesQuery.data}
      />

      {batchesQuery.isError ? (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card px-5 py-4">
          <p className="flex items-center gap-2 text-[13px] text-status-fail">
            <AlertTriangle className="h-4 w-4" aria-hidden />
            {getApiErrorMessage(batchesQuery.error, '批次列表读取失败')}
          </p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void batchesQuery.refetch()}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />
            重试
          </Button>
        </div>
      ) : null}

      {/* 下方：最近批次历史 */}
      <BatchHistory
        batches={batches}
        isLoading={batchesQuery.isLoading}
        includeDev={includeDev}
        onIncludeDevChange={(checked) => {
          setIncludeDev(checked);
          setBatchModelFilter('');
        }}
        modelFilter={batchModelFilter}
        modelOptions={batchesQuery.data?.modelOptions ?? []}
        onModelFilterChange={setBatchModelFilter}
        onResume={handleResume}
        resumingId={resumingId}
      />
    </div>
  );
};

export default TestBench;
