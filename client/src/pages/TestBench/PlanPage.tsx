import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  ChevronRight,
  Pause,
  Play,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@client/src/components/ui/alert-dialog';
import { Button } from '@client/src/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@client/src/components/ui/dropdown-menu';
import { Progress } from '@client/src/components/ui/progress';
import { Skeleton } from '@client/src/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@client/src/components/ui/table';
import { getApiErrorMessage } from '@client/src/lib/api-error';
import {
  batchStatusTone,
  formatDuration,
  formatTime,
  shortId,
  type StatusTone,
} from '@client/src/lib/test-bench-format';
import { useTestPlan, useTestPlanAction } from '@client/src/hooks/use-test-bench';
import {
  TEST_BATCH_SCOPE_LABELS,
  TEST_BATCH_STATUS_LABELS,
  TEST_PLAN_STATUS_LABELS,
  TEST_REASON_CODE_LABELS,
  TEST_SAFETY_LABELS,
  isTestBatchScope,
  isTestReasonCode,
  type TestBatchScope,
  type TestPlanSegment,
  type TestPlanStatus,
} from '@shared/api.interface';
import type { TestPlanPauseMode } from '@client/src/api/test-bench';
import StatusPill from './components/StatusPill';

const EMPTY_SEGMENTS: TestPlanSegment[] = [];

const planStatusTone = (status: TestPlanStatus): StatusTone => {
  switch (status) {
    case 'completed':
      return 'pass';
    case 'failed':
      return 'fail';
    case 'queued':
    case 'running':
      return 'running';
    case 'paused':
    case 'cancelled':
    default:
      return 'muted';
  }
};

const formatSeqRange = (seqs: number[]): string => {
  if (seqs.length === 0) {
    return '—';
  }
  const first = seqs[0];
  const last = seqs[seqs.length - 1];
  return first === last ? String(first) : `${first}–${last}`;
};

const formatMemMb = (value: number | null): string =>
  typeof value === 'number' && Number.isFinite(value)
    ? `${Math.round(value)} MB`
    : '—';

const PlanPage = () => {
  const { id } = useParams<{ id: string }>();
  const planQuery = useTestPlan(id ?? null);
  const { start, pause, cancel } = useTestPlanAction();
  const [cancelOpen, setCancelOpen] = useState(false);

  const plan = planQuery.data ?? null;
  const segments: TestPlanSegment[] = plan?.segments ?? EMPTY_SEGMENTS;
  const percent =
    plan && plan.total > 0
      ? Math.max(
          0,
          Math.min(100, Math.round((plan.completedCount / plan.total) * 100)),
        )
      : 0;
  const canPause = plan?.status === 'running' || plan?.status === 'queued';
  const canResume = plan?.status === 'paused';
  const canCancel =
    plan?.status === 'running' ||
    plan?.status === 'queued' ||
    plan?.status === 'paused';
  const scopeLabel: string = plan
    ? isTestBatchScope(plan.scope)
      ? TEST_BATCH_SCOPE_LABELS[plan.scope as TestBatchScope]
      : plan.scope
    : '—';

  const handlePause = (mode: TestPlanPauseMode): void => {
    if (!plan) return;
    pause.mutate(
      { id: plan.id, mode },
      {
        onSuccess: () => {
          toast.success(
            mode === 'now'
              ? '已请求立即暂停，当前条目会被中断，之后可从断点继续'
              : '已请求优雅暂停，当前条目跑完后停在段边界',
          );
        },
        onError: (error) => toast.error(getApiErrorMessage(error, '暂停计划失败')),
      },
    );
  };

  const handleResume = (): void => {
    if (!plan) return;
    start.mutate(plan.id, {
      onSuccess: () => toast.success('已继续执行，从断点接着跑'),
      onError: (error) => toast.error(getApiErrorMessage(error, '继续计划失败')),
    });
  };

  const handleCancel = (): void => {
    if (!plan) return;
    cancel.mutate(plan.id, {
      onSuccess: () => {
        setCancelOpen(false);
        toast.success('计划已取消，已完成的条目保留');
      },
      onError: (error) => toast.error(getApiErrorMessage(error, '取消计划失败')),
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
          返回总览
        </Link>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="font-display text-[24px] leading-tight font-semibold">
            {plan?.name ?? '长跑计划'}
          </h1>
          {plan ? (
            <StatusPill
              label={TEST_PLAN_STATUS_LABELS[plan.status]}
              tone={planStatusTone(plan.status)}
            />
          ) : null}
          <span className="tnum text-[11px] break-all text-muted-foreground">
            {id}
          </span>

          <div className="ml-auto flex flex-wrap items-center gap-2">
            {canPause ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    size="sm"
                    variant="outline"
                    data-ai-section-type="button"
                    disabled={pause.isPending}
                  >
                    <Pause className="h-3.5 w-3.5" aria-hidden />
                    {pause.isPending ? '暂停中' : '暂停'}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => handlePause('now')}>
                    立即暂停
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => handlePause('graceful')}>
                    优雅暂停（跑完当前段）
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
            {canResume ? (
              <Button
                size="sm"
                data-ai-section-type="button"
                onClick={handleResume}
                disabled={start.isPending}
              >
                <Play className="h-3.5 w-3.5" aria-hidden />
                {start.isPending ? '继续中' : '继续'}
              </Button>
            ) : null}
            {canCancel ? (
              <Button
                size="sm"
                variant="destructive"
                data-ai-section-type="button"
                onClick={() => setCancelOpen(true)}
                disabled={cancel.isPending}
              >
                <XCircle className="h-3.5 w-3.5" aria-hidden />
                取消计划
              </Button>
            ) : null}
          </div>
        </div>
      </div>

      {planQuery.isLoading && !plan ? (
        <div className="space-y-4">
          <div className="space-y-3 rounded-lg border border-border bg-card p-5">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-1.5 w-full" />
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {Array.from({ length: 4 }).map((_, index) => (
                <div key={index} className="space-y-2">
                  <Skeleton className="h-3 w-16" />
                  <Skeleton className="h-5 w-20" />
                </div>
              ))}
            </div>
          </div>
          <div className="space-y-2 rounded-lg border border-border bg-card p-4">
            {Array.from({ length: 5 }).map((_, index) => (
              <Skeleton key={index} className="h-4 w-full" />
            ))}
          </div>
        </div>
      ) : null}

      {planQuery.isError ? (
        <div className="flex flex-col items-start gap-2 rounded-lg border border-border bg-card px-5 py-6">
          <p className="flex items-center gap-2 text-[13px] text-status-fail">
            <AlertTriangle className="h-4 w-4" aria-hidden />
            {getApiErrorMessage(planQuery.error, '计划读取失败')}
          </p>
          <Button
            size="sm"
            variant="outline"
            data-ai-section-type="button"
            onClick={() => void planQuery.refetch()}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />
            重试
          </Button>
        </div>
      ) : null}

      {plan ? (
        <>
          <section className="space-y-4 rounded-lg border border-border bg-card p-5">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <p className="text-[11px] text-muted-foreground">总进度</p>
                <p className="tnum font-display mt-1 text-[24px] leading-none font-semibold">
                  {plan.completedCount} / {plan.total}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-muted-foreground">
                <span className="tnum">失败 {plan.failedCount}</span>
                <span className="tnum">
                  当前段{' '}
                  {plan.segments.length === 0
                    ? '—'
                    : `${Math.min(plan.currentSegmentIndex + 1, plan.segments.length)} / ${plan.segments.length}`}
                </span>
                <span className="tnum">轮数 {plan.rounds}</span>
              </div>
            </div>

            <Progress value={percent} className="h-1.5" />

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border pt-3 text-[12px] text-muted-foreground">
              <span className="tnum">段大小 {plan.segmentSize} 条</span>
              <span className="tnum">轮数 {plan.rounds}</span>
              <span className="tnum">自动续跑上限 {plan.maxAutoResume}</span>
              <span className="tnum">创建 {formatTime(plan.createdAt)}</span>
              <span>{scopeLabel}</span>
              <span>{TEST_SAFETY_LABELS[plan.safety]}</span>
              {plan.aConfirmed ? (
                <span className="text-status-running">A 级已确认</span>
              ) : null}
              <span className="tnum">开始 {formatTime(plan.startedAt)}</span>
              <span className="tnum">结束 {formatTime(plan.finishedAt)}</span>
            </div>

            {plan.status === 'paused' ? (
              <div className="flex flex-wrap items-center gap-3 rounded-md border border-status-running/40 bg-status-running/10 px-3 py-2.5 text-[12px] leading-relaxed">
                <Pause className="h-3.5 w-3.5 shrink-0 text-status-running" aria-hidden />
                <span>已暂停，点继续从断点接着跑；已完成的条目不重跑。</span>
                <Button
                  size="sm"
                  variant="outline"
                  className="ml-auto"
                  onClick={handleResume}
                  disabled={start.isPending}
                >
                  <Play className="h-3.5 w-3.5" aria-hidden />
                  {start.isPending ? '继续中' : '继续'}
                </Button>
              </div>
            ) : null}

            {plan.error ? (
              <div className="rounded-md border border-status-fail/30 bg-status-fail/5 px-4 py-3">
                <p className="flex items-start gap-2 text-[12px] leading-relaxed text-status-fail">
                  <AlertTriangle
                    className="mt-0.5 h-3.5 w-3.5 shrink-0"
                    aria-hidden
                  />
                  <span className="max-h-60 overflow-auto break-all whitespace-pre-wrap">
                    {plan.error}
                  </span>
                </p>
              </div>
            ) : null}
          </section>

          <section className="space-y-3">
            <header className="flex flex-wrap items-end justify-between gap-2">
              <h2 className="font-display text-[18px] font-semibold">分段</h2>
              <span className="tnum text-[11px] text-muted-foreground">
                {segments.length} 段
              </span>
            </header>

            {segments.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border bg-card px-5 py-8 text-center">
                <p className="text-[13px] text-muted-foreground">
                  这个计划还没有产生分段
                </p>
                <p className="mt-1 text-[12px] text-muted-foreground/80">
                  计划开始执行后会按段切出独立批次，第一段出现后即可点进来查看进度与证据。
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-border bg-card">
                <Table>
                  <TableHeader>
                    <TableRow className="bg-muted/40 hover:bg-muted/40">
                      <TableHead className="w-14 px-3 py-2.5 text-[11px] font-medium text-muted-foreground">
                        段
                      </TableHead>
                      <TableHead className="w-14 px-3 py-2.5 text-[11px] font-medium text-muted-foreground">
                        轮次
                      </TableHead>
                      <TableHead className="w-24 px-3 py-2.5 text-[11px] font-medium text-muted-foreground">
                        seq 范围
                      </TableHead>
                      <TableHead className="w-24 px-3 py-2.5 text-[11px] font-medium text-muted-foreground">
                        状态
                      </TableHead>
                      <TableHead className="w-20 px-3 py-2.5 text-[11px] font-medium text-muted-foreground">
                        attempt
                      </TableHead>
                      <TableHead className="w-24 px-3 py-2.5 text-[11px] font-medium text-muted-foreground">
                        耗时
                      </TableHead>
                      <TableHead className="w-28 px-3 py-2.5 text-[11px] font-medium text-muted-foreground">
                        匿名内存峰值
                      </TableHead>
                      <TableHead className="w-24 px-3 py-2.5 text-[11px] font-medium text-muted-foreground">
                        执行实例
                      </TableHead>
                      <TableHead className="min-w-[120px] px-3 py-2.5 text-[11px] font-medium text-muted-foreground">
                        原因
                      </TableHead>
                      <TableHead className="w-28 px-3 py-2.5 text-[11px] font-medium text-muted-foreground">
                        批次
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {segments.map((segment) => {
                      const label =
                        segment.status === 'pending'
                          ? '待执行'
                          : TEST_BATCH_STATUS_LABELS[segment.status];
                      const tone: StatusTone =
                        segment.status === 'pending'
                          ? 'muted'
                          : batchStatusTone(segment.status);
                      return (
                        <TableRow
                          key={`${segment.round}-${segment.index}`}
                          className="transition-colors hover:bg-muted/50"
                        >
                          <TableCell className="tnum px-3 py-2.5 align-top text-[13px] text-foreground/80">
                            {segment.batchId ? (
                              <Link
                                to={`/batches/${segment.batchId}`}
                                aria-label={`查看第 ${segment.index} 段批次`}
                                className="hover:text-primary"
                              >
                                {segment.index}
                              </Link>
                            ) : (
                              segment.index
                            )}
                          </TableCell>
                          <TableCell className="tnum px-3 py-2.5 align-top text-[12px] text-muted-foreground">
                            {segment.round}
                          </TableCell>
                          <TableCell className="tnum px-3 py-2.5 align-top text-[12px] whitespace-nowrap">
                            {formatSeqRange(segment.seqs)}
                          </TableCell>
                          <TableCell className="px-3 py-2.5 align-top">
                            <StatusPill label={label} tone={tone} />
                          </TableCell>
                          <TableCell className="tnum px-3 py-2.5 align-top text-[12px] text-muted-foreground">
                            {segment.attempt}
                          </TableCell>
                          <TableCell className="tnum px-3 py-2.5 align-top text-[12px] text-muted-foreground">
                            {segment.durationSec === null
                              ? '—'
                              : formatDuration(segment.durationSec * 1000)}
                          </TableCell>
                          <TableCell className="tnum px-3 py-2.5 align-top text-[12px] text-muted-foreground">
                            {formatMemMb(segment.memPeakAnonMb)}
                          </TableCell>
                          <TableCell className="tnum px-3 py-2.5 align-top text-[12px] break-all text-muted-foreground">
                            {shortId(segment.executorBootId)}
                          </TableCell>
                          <TableCell className="px-3 py-2.5 align-top text-[12px] leading-relaxed whitespace-normal text-muted-foreground">
                            {isTestReasonCode(segment.reasonCode)
                              ? TEST_REASON_CODE_LABELS[segment.reasonCode]
                              : ''}
                          </TableCell>
                          <TableCell className="px-3 py-2.5 align-top text-[12px]">
                            {segment.batchId ? (
                              <Link
                                to={`/batches/${segment.batchId}`}
                                className="tnum inline-flex items-center gap-1 text-primary hover:underline"
                              >
                                {shortId(segment.batchId)}
                                <ChevronRight className="h-3 w-3" aria-hidden />
                              </Link>
                            ) : (
                              <span className="text-muted-foreground">—</span>
                            )}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </section>

          <section className="rounded-lg border border-dashed border-border bg-card px-5 py-4">
            <p className="text-[12px] leading-relaxed text-muted-foreground">
              段 = 一段独立批次，实例更换或内存止损只影响当前段，已完成条目不重跑。
            </p>
          </section>
        </>
      ) : null}

      <AlertDialog open={cancelOpen} onOpenChange={setCancelOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>取消这个长跑计划？</AlertDialogTitle>
            <AlertDialogDescription>
              取消后计划不再自动续跑，已完成的条目不重跑；未执行的条目需要另起计划。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={cancel.isPending}>保留计划</AlertDialogCancel>
            <AlertDialogAction
              disabled={cancel.isPending}
              onClick={(event) => {
                event.preventDefault();
                handleCancel();
              }}
            >
              {cancel.isPending ? '取消中' : '确认取消'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

export default PlanPage;
