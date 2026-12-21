import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  Download,
  GitCompareArrows,
  RefreshCw,
} from 'lucide-react';
import { resolveAppUrl, UniversalLink } from '@client/src/lib/http-client';
import { Button } from '@client/src/components/ui/button';
import { Switch } from '@client/src/components/ui/switch';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@client/src/components/ui/select';
import { Skeleton } from '@client/src/components/ui/skeleton';
import { getApiErrorMessage } from '@client/src/lib/api-error';
import {
  formatTime,
  runStatusTone,
  shortId,
  summarizeAnswer,
  verdictTone,
} from '@client/src/lib/test-bench-format';
import {
  useTestBatches,
  useTestCompare,
} from '@client/src/hooks/use-test-bench';
import {
  formatBatchModelBadge,
  TEST_BATCH_STATUS_LABELS,
  TEST_RUN_STATUS_LABELS,
  TEST_SAFETY_LABELS,
  TEST_VERDICT_LABELS,
  type TestBatch,
  type TestBatchStatus,
  type TestCompareSide,
} from '@shared/api.interface';
import StatusPill from './components/StatusPill';
import {
  CompareOutcomeCard,
  EfficiencyCompareCard,
} from './components/CompareEfficiencyCards';

const COMPAREABLE_STATUSES: TestBatchStatus[] = [
  'completed',
  'stopped',
  'failed',
  'interrupted',
];

const ComparePage = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const [includeDev, setIncludeDev] = useState(false);
  const batchesQuery = useTestBatches(50, includeDev);
  const [left, setLeft] = useState(searchParams.get('left') ?? '');
  const [right, setRight] = useState(searchParams.get('right') ?? '');

  const batches = useMemo<TestBatch[]>(
    () =>
      (batchesQuery.data?.items ?? []).filter((batch: TestBatch) =>
        COMPAREABLE_STATUSES.includes(batch.status),
      ),
    [batchesQuery.data],
  );

  useEffect(() => {
    if (batches.length < 2) return;
    if (!left || !batches.some((batch: TestBatch) => batch.id === left)) {
      setLeft(batches[0].id);
    }
    if (
      !right ||
      right === left ||
      !batches.some((batch: TestBatch) => batch.id === right)
    ) {
      setRight(batches.find((batch: TestBatch) => batch.id !== left)?.id ?? '');
    }
  }, [batches, left, right]);

  useEffect(() => {
    const params = new URLSearchParams();
    if (left) params.set('left', left);
    if (right) params.set('right', right);
    setSearchParams(params, { replace: true });
  }, [left, right, setSearchParams]);

  const compareQuery = useTestCompare(
    left || null,
    right || null,
    includeDev,
  );
  const compare = compareQuery.data ?? null;

  const updateSide = (side: 'left' | 'right', value: string): void => {
    if (side === 'left') {
      setLeft(value);
      if (value === right) {
        const next = batches.find((batch: TestBatch) => batch.id !== value);
        setRight(next?.id ?? '');
      }
    } else {
      setRight(value);
      if (value === left) {
        const next = batches.find((batch: TestBatch) => batch.id !== value);
        setLeft(next?.id ?? '');
      }
    }
  };

  if (batchesQuery.isLoading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (batchesQuery.isError) {
    return (
      <div className="flex flex-col items-start gap-2 rounded-lg border border-border bg-card px-5 py-6">
        <p className="flex items-center gap-2 text-[13px] text-status-fail">
          <AlertTriangle className="h-4 w-4" aria-hidden />
          {getApiErrorMessage(batchesQuery.error, '批次列表读取失败')}
        </p>
        <Button
          size="sm"
          variant="outline"
          data-ai-section-type="button"
          onClick={() => void batchesQuery.refetch()}
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden />
          重试
        </Button>
      </div>
    );
  }

  if (batches.length < 2) {
    return (
      <div className="space-y-4 rounded-lg border border-dashed border-border bg-card px-5 py-10 text-center">
        <GitCompareArrows className="mx-auto h-6 w-6 text-muted-foreground" aria-hidden />
        <div>
          <p className="text-[14px] font-medium">至少需要两个已结束批次才能对比</p>
          <p className="mt-1 text-[12px] text-muted-foreground">
            先完成或停止两个批次，再回来比较每一条用例的规则判定、AI 判定、人工判定和回答差异。
          </p>
        </div>
        <Button size="sm" variant="outline" asChild>
          <Link to="/console">返回测试台</Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <header className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <GitCompareArrows className="h-5 w-5 text-primary" aria-hidden />
          <h1 className="font-display text-[24px] leading-tight font-semibold">
            批次对比
          </h1>
          <label className="ml-auto flex items-center gap-2 text-[11px] text-muted-foreground">
            <Switch
              checked={includeDev}
              onCheckedChange={setIncludeDev}
              aria-label="包含自测批次"
            />
            包含自测批次
          </label>
        </div>
        <p className="max-w-[78ch] text-[13px] leading-relaxed text-muted-foreground">
          按 seq 对齐两个批次的回答、运行状态和最终判定。人工判定优先于规则与 AI；点击单条可查看原始证据。
        </p>
        {left && right && left !== right ? (
          <Button size="sm" variant="outline" asChild>
            <UniversalLink
              to={resolveAppUrl(
                `/api/test/compare/export?leftBatchId=${encodeURIComponent(left)}&rightBatchId=${encodeURIComponent(right)}${includeDev ? '&includeDev=1' : ''}`,
              )}
            >
              <Download className="h-3.5 w-3.5" aria-hidden />
              导出对比 CSV
            </UniversalLink>
          </Button>
        ) : null}
      </header>

      <section className="grid gap-3 rounded-lg border border-border bg-card p-4 sm:grid-cols-[1fr_auto_1fr] sm:items-end">
        <div className="space-y-1.5">
          <label className="text-[11px] text-muted-foreground" htmlFor="compare-left">
            左侧批次
          </label>
          <Select value={left} onValueChange={(value) => updateSide('left', value)}>
            <SelectTrigger id="compare-left" className="w-full">
              <SelectValue placeholder="选择左侧批次" />
            </SelectTrigger>
            <SelectContent>
              {batches.map((batch: TestBatch) => (
                <SelectItem key={batch.id} value={batch.id}>
                  {shortId(batch.id)} · {TEST_BATCH_STATUS_LABELS[batch.status]} ·{' '}
                  {formatTime(batch.createdAt)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <ArrowRight className="hidden h-4 w-4 text-muted-foreground sm:block" aria-hidden />
        <div className="space-y-1.5">
          <label className="text-[11px] text-muted-foreground" htmlFor="compare-right">
            右侧批次
          </label>
          <Select value={right} onValueChange={(value) => updateSide('right', value)}>
            <SelectTrigger id="compare-right" className="w-full">
              <SelectValue placeholder="选择右侧批次" />
            </SelectTrigger>
            <SelectContent>
              {batches.map((batch: TestBatch) => (
                <SelectItem key={batch.id} value={batch.id}>
                  {shortId(batch.id)} · {TEST_BATCH_STATUS_LABELS[batch.status]} ·{' '}
                  {formatTime(batch.createdAt)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </section>

      {compareQuery.isLoading ? (
        <div className="space-y-2 rounded-lg border border-border bg-card p-4">
          {Array.from({ length: 5 }).map((_, index) => (
            <Skeleton key={index} className="h-14 w-full" />
          ))}
        </div>
      ) : null}

      {compareQuery.isError ? (
        <div className="flex flex-col items-start gap-2 rounded-lg border border-border bg-card px-5 py-6">
          <p className="flex items-center gap-2 text-[13px] text-status-fail">
            <AlertTriangle className="h-4 w-4" aria-hidden />
            {getApiErrorMessage(compareQuery.error, '批次对比读取失败')}
          </p>
          <Button
            size="sm"
            variant="outline"
            data-ai-section-type="button"
            onClick={() => void compareQuery.refetch()}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />
            重试
          </Button>
        </div>
      ) : null}

      {compare ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <CompareBatchCard batch={compare.left} label="基准批" />
            <CompareBatchCard batch={compare.right} label="对比批" />
          </div>

          <div className="grid items-start gap-3 lg:grid-cols-2">
            <CompareOutcomeCard rows={compare.rows} />
            <EfficiencyCompareCard efficiency={compare.efficiency} />
          </div>

          <div className="overflow-x-auto rounded-lg border border-border bg-card">
            <table className="w-full min-w-[860px] border-collapse text-left">
              <thead>
                <tr className="border-b border-border bg-muted/40 text-[11px] text-muted-foreground">
                  <th className="w-14 px-3 py-2.5 font-medium">seq</th>
                  <th className="min-w-[260px] px-3 py-2.5 font-medium">用例</th>
                  <th className="min-w-[240px] px-3 py-2.5 font-medium">
                    基准批
                    {formatBatchModelBadge(compare.left.modelMeta) ? (
                      <span className="ml-1.5 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
                        {formatBatchModelBadge(compare.left.modelMeta)}
                      </span>
                    ) : null}
                  </th>
                  <th className="min-w-[240px] px-3 py-2.5 font-medium">
                    对比批
                    {formatBatchModelBadge(compare.right.modelMeta) ? (
                      <span className="ml-1.5 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
                        {formatBatchModelBadge(compare.right.modelMeta)}
                      </span>
                    ) : null}
                  </th>
                </tr>
              </thead>
              <tbody>
                {compare.rows.map((row) => (
                  <tr key={row.seq} className="border-b border-border/60 align-top last:border-b-0">
                    <td className="tnum px-3 py-3 text-[12px] text-muted-foreground">
                      {row.seq}
                    </td>
                    <td className="px-3 py-3 text-[12px] leading-relaxed break-words whitespace-normal text-foreground/85">
                      {row.content || '（没有用例内容）'}
                    </td>
                    <td className="px-3 py-3">
                      <CompareSideCell side={row.left} />
                    </td>
                    <td className="px-3 py-3">
                      <CompareSideCell side={row.right} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </div>
  );
};

const CompareBatchCard = ({ batch, label }: { batch: TestBatch; label: string }) => {
  const modelBadge = formatBatchModelBadge(batch.modelMeta);
  return (
  <div className="rounded-lg border border-border bg-card p-4">
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-[11px] text-muted-foreground">{label}</span>
      {modelBadge ? (
        <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">
          {modelBadge}
        </span>
      ) : null}
      <Link
        to={`/batches/${batch.id}`}
        className="tnum text-[12px] font-medium text-foreground hover:text-primary"
      >
        {shortId(batch.id)}
      </Link>
      <StatusPill
        label={TEST_BATCH_STATUS_LABELS[batch.status]}
        tone={batch.status === 'completed' ? 'pass' : batch.status === 'failed' ? 'fail' : 'muted'}
      />
      <span className="tnum ml-auto text-[11px] text-muted-foreground">
        {batch.completedCount}/{batch.total} 完成 · {TEST_SAFETY_LABELS[batch.safety]} ·{' '}
        {formatTime(batch.createdAt)}
      </span>
    </div>
  </div>
  );
};

const CompareSideCell = ({ side }: { side: TestCompareSide | null }) => {
  if (!side) {
    return <span className="text-[12px] text-muted-foreground">该批次没有这条记录</span>;
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <StatusPill
          label={TEST_RUN_STATUS_LABELS[side.status]}
          tone={runStatusTone(side.status)}
        />
        <StatusPill
          label={TEST_VERDICT_LABELS[side.finalVerdict]}
          tone={verdictTone(side.finalVerdict)}
        />
        {side.manualVerdict ? (
          <span className="rounded-full border border-primary/30 bg-primary/5 px-2 py-0.5 text-[10px] text-primary">
            人工
          </span>
        ) : null}
        <Link
          to={`/test-runs/${side.runId}`}
          className="text-[11px] text-muted-foreground hover:text-primary"
        >
          查看证据
        </Link>
      </div>
      <p className="text-[12px] leading-relaxed break-words whitespace-normal text-foreground/75">
        {summarizeAnswer(side.answer, 100)}
      </p>
      {side.error ? (
        <p className="line-clamp-2 text-[11px] break-words text-status-fail">{side.error}</p>
      ) : null}
    </div>
  );
};

export default ComparePage;
