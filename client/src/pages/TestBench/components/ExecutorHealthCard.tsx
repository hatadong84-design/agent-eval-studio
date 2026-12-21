import { AlertTriangle, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@client/src/components/ui/button';
import { Skeleton } from '@client/src/components/ui/skeleton';
import { Switch } from '@client/src/components/ui/switch';
import { getApiErrorMessage } from '@client/src/lib/api-error';
import {
  useExecutorHealth,
  useResumeTestBatch,
  useSetExecutorAutoResume,
} from '@client/src/hooks/use-test-bench';

const MODE_LABELS: Record<'inline' | 'worker' | 'local', string> = {
  inline: '云上执行',
  worker: '外部 Worker',
  local: '本地执行',
};

const relativeTime = (iso: string | null): string => {
  if (!iso) return '尚未巡检';
  const elapsed = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(elapsed) || elapsed < 0) return '刚刚';
  const minutes = Math.floor(elapsed / 60000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.floor(hours / 24)} 天前`;
};

const Metric = ({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint?: string;
}) => (
  <div className="rounded-md border border-border bg-background/60 px-3 py-2">
    <div className="text-[11px] text-muted-foreground">{label}</div>
    <div className="tnum mt-1 text-[14px] font-medium">{value}</div>
    {hint ? (
      <div className="mt-1 line-clamp-2 text-[11px] text-muted-foreground">
        {hint}
      </div>
    ) : null}
  </div>
);

const ExecutorHealthCard = () => {
  const { data, isLoading, isError, refetch, isFetching } = useExecutorHealth();
  const setAutoResume = useSetExecutorAutoResume();
  const resume = useResumeTestBatch();

  if (isLoading) {
    return (
      <section className="space-y-3 rounded-lg border border-border bg-card p-5">
        <Skeleton className="h-5 w-32" />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, index) => (
            <Skeleton key={index} className="h-14 w-full" />
          ))}
        </div>
      </section>
    );
  }

  if (isError || !data) {
    return (
      <section className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card p-5">
        <AlertTriangle className="h-4 w-4 text-destructive" aria-hidden />
        <span className="text-[13px] text-muted-foreground">
          执行端状态读取失败
        </span>
        <Button size="sm" variant="outline" onClick={() => void refetch()}>
          <RefreshCw className="h-3.5 w-3.5" aria-hidden />
          重试
        </Button>
      </section>
    );
  }

  const kernelLabel = data.kernelPresent
    ? data.lastCheckKernelVerified
      ? '实测可用'
      : '文件已存在'
    : '缺失';
  const previewOnly = data.envKey === 'preview';
  const checkLabel = data.lastError
    ? '巡检异常'
    : data.lastCheckAt
      ? relativeTime(data.lastCheckAt)
      : previewOnly
        ? '预览不参与定时巡检'
        : '尚未巡检';

  return (
    <section className="space-y-3 rounded-lg border border-border bg-card p-5">
      <header className="flex flex-wrap items-center gap-2">
        <h2 className="font-display text-[18px] font-semibold">执行端</h2>
        <span className="rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground">
          {MODE_LABELS[data.mode]}
        </span>
        {data.envKeyMissing ? (
          <span className="rounded-full border border-destructive/40 bg-destructive/10 px-2 py-0.5 text-[10px] text-destructive">
            未配置 TEST_EXECUTOR_ENV
          </span>
        ) : (
          <span className="tnum text-[11px] text-muted-foreground">
            env {data.envKey}
          </span>
        )}
        <Button
          size="sm"
          variant="ghost"
          className="ml-auto"
          aria-label="刷新执行端状态"
          onClick={() => void refetch()}
        >
          <RefreshCw
            className={isFetching ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'}
            aria-hidden
          />
        </Button>
      </header>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Metric
          label="浏览器内核"
          value={kernelLabel}
          hint={
            data.kernelPresent
              ? undefined
              : previewOnly
                ? '线上首次执行时会自检并修复'
                : '下次巡检会自动修复'
          }
        />
        <Metric
          label="上次巡检"
          value={checkLabel}
          hint={
            data.lastError
              ? undefined
              : data.lastSeenAt
                ? `最近心跳 ${relativeTime(data.lastSeenAt)}`
                : previewOnly
                  ? '定时巡检只在线上运行，发布后由 cron 触发'
                  : '等待首次巡检'
          }
        />
        <Metric
          label="连续失败"
          value={`${data.consecutiveFailures} 次`}
          hint={data.lastError ?? undefined}
        />
        <Metric label="可恢复批次" value={`${data.resumableCount} 条`} />
      </div>

      <div className="flex flex-wrap items-center gap-3 border-t border-border pt-3">
        <label className="flex items-center gap-2 text-[13px]">
          <Switch
            checked={data.autoResume}
            disabled={setAutoResume.isPending || data.envKeyMissing}
            aria-label="自动续跑"
            onCheckedChange={(checked: boolean) =>
              setAutoResume.mutate(checked, {
                onError: (error) =>
                  toast.error(
                    getApiErrorMessage(error, '保存自动续跑开关失败'),
                  ),
              })
            }
          />
          自动续跑（只读独立批次，上限 2 次）
        </label>
        {data.resumableCount > 0 && data.resumableBatchId ? (
          <Button
            size="sm"
            variant="outline"
            data-ai-section-type="button"
            disabled={resume.isPending}
            onClick={() =>
              resume.mutate(data.resumableBatchId ?? '', {
                onSuccess: () => toast.success('已提交续跑'),
                onError: (error) =>
                  toast.error(getApiErrorMessage(error, '续跑失败')),
              })
            }
          >
            {resume.isPending
              ? '提交中…'
              : `立即恢复（${data.resumableCount}）`}
          </Button>
        ) : null}
      </div>

      {data.envKeyMissing ? (
        <p className="text-[11px] text-muted-foreground">
          未配置 TEST_EXECUTOR_ENV，巡检不写心跳、自动续跑不生效。
        </p>
      ) : null}
    </section>
  );
};

export default ExecutorHealthCard;
