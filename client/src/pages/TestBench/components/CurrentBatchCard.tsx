import { ArrowUpRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '@client/src/components/ui/button';
import {
  batchStatusTone,
  formatTime,
  shortId,
} from '@client/src/lib/test-bench-format';
import {
  TEST_BATCH_STATUS_LABELS,
  type TestBatch,
} from '@shared/api.interface';
import StatusPill from './StatusPill';

interface CurrentBatchCardProps {
  batch: TestBatch;
}

const CurrentBatchCard = ({ batch }: CurrentBatchCardProps) => {
  const label = batch.batchLabel || shortId(batch.id);

  return (
    <section
      className="rounded-lg border border-border bg-card p-5"
      data-ai-section-type="card-stat"
      aria-label="当前批次"
    >
      <header className="flex flex-wrap items-center gap-2">
        <h2 className="font-display text-[18px] font-semibold">当前批次</h2>
        <StatusPill
          label={TEST_BATCH_STATUS_LABELS[batch.status]}
          tone={batchStatusTone(batch.status)}
        />
        <span className="break-all text-[13px] font-medium">{label}</span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" asChild>
            <Link to={`/batches/${batch.id}`}>
              查看详情
              <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          </Button>
          <Button size="sm" variant="ghost" asChild>
            <Link to="/results">运行结果</Link>
          </Button>
        </div>
      </header>
      <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-[12px]">
        <span className="tnum text-foreground/80">
          完成 {batch.completedCount}/{batch.total}
        </span>
        <span className="tnum text-status-fail">失败 {batch.failedCount}</span>
        <span className="tnum text-muted-foreground">
          开始 {formatTime(batch.createdAt)}
        </span>
        <span className="tnum break-all text-[11px] text-muted-foreground">
          {batch.id}
        </span>
      </div>
    </section>
  );
};

export default CurrentBatchCard;
