import { useState } from 'react';
import { AlertTriangle, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@client/src/components/ui/button';
import { useBatchSummary } from '@client/src/hooks/use-test-bench';
import { getApiErrorMessage } from '@client/src/lib/api-error';
import { formatTime } from '@client/src/lib/test-bench-format';
import type { TestBatch } from '@shared/api.interface';
import type { BatchPipelineHealth } from '@shared/pipeline-diagnostics';
import AiReviewQualityCard from './AiReviewQualityCard';

interface BatchSummaryCardProps {
  batch: TestBatch;
  pipelineHealth: BatchPipelineHealth | null;
}

const SUMMARY_STATUSES = ['completed', 'failed', 'stopped', 'interrupted'];

const BatchSummaryCard = ({
  batch,
  pipelineHealth,
}: BatchSummaryCardProps) => {
  const generate = useBatchSummary();
  const [error, setError] = useState('');
  const terminal = SUMMARY_STATUSES.includes(batch.status);

  const handleRun = (): void => {
    setError('');
    generate.mutate(batch.id, {
      onSuccess: () => toast.success('批次总结已更新'),
      onError: (err) => {
        const message = getApiErrorMessage(err, 'AI 批次总结失败');
        setError(message);
        toast.error(message);
      },
    });
  };

  return (
    <section className="space-y-4 rounded-lg border border-border bg-card p-5">
      <header className="flex flex-wrap items-center gap-2">
        <Sparkles className="h-4 w-4 text-muted-foreground" aria-hidden />
        <h2 className="font-display text-[18px] font-semibold">AI 批次总结</h2>
        <span className="text-[11px] text-muted-foreground">
          {batch.aiSummaryAt
            ? `生成于 ${formatTime(batch.aiSummaryAt)}`
            : '批次跑完后自动生成'}
        </span>
      </header>

      {batch.aiSummary ? (
        <p className="text-[13px] leading-relaxed break-words whitespace-pre-wrap text-foreground/85">
          {batch.aiSummary}
        </p>
      ) : (
        <p className="text-[12px] leading-relaxed text-muted-foreground">
          {terminal
            ? '这一批还没有总结，可以点击下方按钮立即生成。'
            : '批次结束后会自动生成一段中文总结。'}
        </p>
      )}

      <AiReviewQualityCard pipelineHealth={pipelineHealth} />

      <div className="flex flex-wrap items-center gap-3">
        <Button
          size="sm"
          data-ai-section-type="button"
          onClick={handleRun}
          disabled={!terminal || generate.isPending}
        >
          <Sparkles className="h-3.5 w-3.5" aria-hidden />
          {generate.isPending
            ? '生成中'
            : batch.aiSummary
              ? '重新生成'
              : '生成总结'}
        </Button>
        {!terminal ? (
          <span className="text-[11px] text-muted-foreground">
            批次结束后才能生成。
          </span>
        ) : null}
      </div>

      {error ? (
        <p className="flex items-start gap-2 text-[12px] leading-relaxed text-status-fail">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          <span className="break-words">{error}</span>
        </p>
      ) : null}
    </section>
  );
};

export default BatchSummaryCard;
