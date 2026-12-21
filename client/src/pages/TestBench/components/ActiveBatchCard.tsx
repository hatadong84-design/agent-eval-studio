import { Link } from 'react-router-dom';
import { ArrowUpRight, Square, XCircle } from 'lucide-react';
import { Button } from '@client/src/components/ui/button';
import { Progress } from '@client/src/components/ui/progress';
import {
  batchElapsedMs,
  batchProgressPercent,
  batchStatusTone,
  formatDuration,
} from '@client/src/lib/test-bench-format';
import {
  formatBatchModelBadge,
  TEST_BATCH_STATUS_LABELS,
  TEST_BATCH_SCOPE_LABELS,
  TEST_SAFETY_LABELS,
  type TestBatch,
  type TestBatchScope,
} from '@shared/api.interface';
import StatusPill from './StatusPill';

interface ActiveBatchCardProps {
  batch: TestBatch;
  onStop: () => void;
  stopping: boolean;
}

const ActiveBatchCard = ({ batch, onStop, stopping }: ActiveBatchCardProps) => {
  const percent = batchProgressPercent(batch);
  const modelBadge = formatBatchModelBadge(batch.modelMeta);

  return (
    <section className="space-y-3 rounded-lg border border-status-running/40 bg-card p-5">
      <header className="flex flex-wrap items-center gap-2">
        <h2 className="font-display text-[18px] font-semibold">当前批次</h2>
        {batch.batchLabel ? (
          <span className="break-all text-[13px] font-medium">
            {batch.batchLabel}
          </span>
        ) : null}
        <StatusPill
          label={TEST_BATCH_STATUS_LABELS[batch.status]}
          tone={batchStatusTone(batch.status)}
        />
        {modelBadge ? (
          <span
            className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground"
            title={
              batch.modelMeta?.switchError ||
              '本批次实际发送的模型与推理强度'
            }
          >
            {modelBadge}
          </span>
        ) : null}
        <span className="tnum break-all text-[11px] text-muted-foreground">
          {batch.id}
        </span>
        <span className="rounded-full border border-border px-2 py-0.5 text-[10px] text-muted-foreground">
          {TEST_BATCH_SCOPE_LABELS[batch.scope as TestBatchScope] ?? batch.scope} ·{' '}
          {TEST_SAFETY_LABELS[batch.safety]}
        </span>
        {batch.aConfirmed ? (
          <span className="rounded-full border border-status-running/40 bg-status-running/10 px-2 py-0.5 text-[10px] text-status-running">
            A 级已确认
          </span>
        ) : null}
        <div className="ml-auto flex items-center gap-2">
          <Button size="sm" variant="outline" asChild>
            <Link to={`/batches/${batch.id}`}>
              查看详情
              <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          </Button>
          <Button
            size="sm"
            variant="destructive"
            data-ai-section-type="button"
            onClick={onStop}
            disabled={stopping || batch.status === 'stopping'}
          >
            {batch.status === 'queued' ? (
              <XCircle className="h-3.5 w-3.5" aria-hidden />
            ) : (
              <Square className="h-3.5 w-3.5" aria-hidden />
            )}
            {batch.status === 'stopping'
              ? '停止中'
              : batch.status === 'queued'
                ? '撤销排队'
                : '停止批次'}
          </Button>
        </div>
      </header>

      <div className="space-y-2">
        <Progress value={percent} className="h-1.5" />
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-muted-foreground">
          <span className="tnum">进度 {percent}%</span>
          <span className="tnum">
            当前序号 {batch.currentSeq === null ? '—' : batch.currentSeq}
          </span>
          <span className="tnum">
            总数 {batch.total}
          </span>
          <span className="tnum text-status-pass">
            完成 {batch.completedCount}
          </span>
          <span className="tnum text-status-fail">
            失败 {batch.failedCount}
          </span>
          <span className="tnum">
            耗时 {formatDuration(batchElapsedMs(batch))}
          </span>
        </div>
        {batch.progress.message ? (
          <p className="break-all text-[12px] text-foreground/75">
            {batch.progress.message === 'starting'
              ? '初始化中'
              : batch.progress.message}
          </p>
        ) : null}
      </div>
    </section>
  );
};

export default ActiveBatchCard;
