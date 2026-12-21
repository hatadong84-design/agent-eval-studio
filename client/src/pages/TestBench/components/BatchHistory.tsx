import { Link } from 'react-router-dom';
import { RotateCcw } from 'lucide-react';
import { Badge } from '@client/src/components/ui/badge';
import { Button } from '@client/src/components/ui/button';
import { Skeleton } from '@client/src/components/ui/skeleton';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@client/src/components/ui/select';
import { Switch } from '@client/src/components/ui/switch';
import {
  batchElapsedMs,
  batchStatusTone,
  formatDuration,
  formatTime,
  isResumeableBatchStatus,
  shortId,
} from '@client/src/lib/test-bench-format';
import {
  formatBatchModelBadge,
  TEST_BATCH_SCOPE_LABELS,
  TEST_BATCH_STATUS_LABELS,
  TEST_SAFETY_LABELS,
  type TestBatch,
  type TestBatchScope,
} from '@shared/api.interface';
import StatusPill from './StatusPill';

interface BatchHistoryProps {
  batches: TestBatch[];
  isLoading: boolean;
  includeDev: boolean;
  onIncludeDevChange: (checked: boolean) => void;
  modelFilter: string;
  modelOptions: string[];
  onModelFilterChange: (model: string) => void;
  onResume: (id: string) => void;
  resumingId: string | null;
}

const BatchHistory = ({
  batches,
  isLoading,
  includeDev,
  onIncludeDevChange,
  modelFilter,
  modelOptions,
  onModelFilterChange,
  onResume,
  resumingId,
}: BatchHistoryProps) => {
  return (
    <section className="space-y-3">
      <header className="flex flex-wrap items-end justify-between gap-2">
        <h2 className="font-display text-[18px] font-semibold">最近批次</h2>
        <div className="flex flex-wrap items-center gap-3">
          <Select
            value={modelFilter || 'all'}
            onValueChange={(value) =>
              onModelFilterChange(value === 'all' ? '' : value)
            }
          >
            <SelectTrigger
              className="h-8 w-[150px] text-[11px]"
              aria-label="按模型筛选批次"
            >
              <SelectValue placeholder="全部模型" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部模型</SelectItem>
              {modelOptions.map((model) => (
                <SelectItem key={model} value={model}>
                  {model}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <label className="flex items-center gap-2 text-[11px] text-muted-foreground">
            <Switch
              checked={includeDev}
              onCheckedChange={onIncludeDevChange}
              aria-label="包含自测批次"
            />
            包含自测批次
          </label>
          <span className="tnum text-[11px] text-muted-foreground">
            {batches.length} 条
          </span>
        </div>
      </header>

      {isLoading ? (
        <ul className="space-y-2">
          {Array.from({ length: 3 }).map((_, index) => (
            <li
              key={index}
              className="flex items-center gap-4 rounded-md border border-border bg-card px-3 py-3"
            >
              <Skeleton className="h-5 w-16 rounded-full" />
              <Skeleton className="h-3 w-20" />
              <Skeleton className="h-3 w-16" />
              <Skeleton className="ml-auto h-3 w-24" />
            </li>
          ))}
        </ul>
      ) : null}

      {!isLoading && batches.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border bg-card px-5 py-8 text-center">
          <p className="text-[13px] text-muted-foreground">还没有执行批次</p>
          <p className="mt-1 text-[12px] text-muted-foreground/80">
            在上方执行配置区点击「开始执行」或发起多模型横评后，批次记录会出现在这里。
          </p>
        </div>
      ) : null}

      {!isLoading && batches.length > 0 ? (
        <ul className="space-y-2" data-ai-section-type="card-list">
          {batches.map((batch) => {
            const resumeable =
              !batch.archivedAt && isResumeableBatchStatus(batch.status);
            const modelBadge = formatBatchModelBadge(batch.modelMeta);
            return (
              <li
                key={batch.id}
                className="flex items-center gap-3 rounded-md border border-border bg-card px-3 py-2.5 transition-colors hover:bg-muted/60"
              >
                <Link
                  to={`/batches/${batch.id}`}
                  aria-label={`查看批次 ${shortId(batch.id)} 详情`}
                  className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1 text-[12px]"
                >
                  <StatusPill
                    label={TEST_BATCH_STATUS_LABELS[batch.status]}
                    tone={batchStatusTone(batch.status)}
                  />
                  {batch.runType === 'dev_test' ? (
                    <Badge variant="outline" className="text-[10px] text-muted-foreground">
                      自测
                    </Badge>
                  ) : null}
                  {batch.archivedAt ? (
                    <Badge variant="outline" className="text-[10px] text-muted-foreground">
                      已归档
                    </Badge>
                  ) : null}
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
                  <span className="tnum text-[11px] text-foreground/70">
                    {shortId(batch.id)}
                  </span>
                  <span className="text-[11px] text-muted-foreground">
                    {TEST_BATCH_SCOPE_LABELS[batch.scope as TestBatchScope] ?? batch.scope} ·{' '}
                    {TEST_SAFETY_LABELS[batch.safety]}
                  </span>
                  <span className="tnum text-muted-foreground">
                    总数 {batch.total}
                  </span>
                  <span className="tnum text-status-pass">
                    完成 {batch.completedCount}
                  </span>
                  <span className="tnum text-status-fail">
                    失败 {batch.failedCount}
                  </span>
                  <span className="tnum text-muted-foreground">
                    耗时 {formatDuration(batchElapsedMs(batch))}
                  </span>
                  <span className="tnum ml-auto text-[11px] text-muted-foreground">
                    {formatTime(batch.createdAt)}
                  </span>
                </Link>
                {resumeable ? (
                  <Button
                    size="sm"
                    variant="outline"
                    data-ai-section-type="button"
                    disabled={resumingId === batch.id}
                    onClick={() => onResume(batch.id)}
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden />
                    {resumingId === batch.id ? '续跑中' : '续跑'}
                  </Button>
                ) : (
                  <Button size="sm" variant="ghost" asChild>
                    <Link to={`/compare?left=${batch.id}`}>对比</Link>
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
};

export default BatchHistory;
