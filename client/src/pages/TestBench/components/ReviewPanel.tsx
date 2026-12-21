import { useEffect, useState } from 'react';
import { ClipboardCheck } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@client/src/components/ui/button';
import { Label } from '@client/src/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@client/src/components/ui/select';
import { Textarea } from '@client/src/components/ui/textarea';
import { useReviewTestRun } from '@client/src/hooks/use-test-bench';
import { getApiErrorMessage } from '@client/src/lib/api-error';
import { formatTime, verdictTone } from '@client/src/lib/test-bench-format';
import {
  TEST_MANUAL_VERDICTS,
  TEST_VERDICT_LABELS,
  type TestManualVerdict,
  type TestRunDetail,
} from '@shared/api.interface';
import StatusPill from './StatusPill';

interface ReviewPanelProps {
  run: TestRunDetail;
}

type ReviewChoice = TestManualVerdict | 'auto';

const ReviewPanel = ({ run }: ReviewPanelProps) => {
  const review = useReviewTestRun();
  const [choice, setChoice] = useState<ReviewChoice>('auto');
  const [reason, setReason] = useState('');

  useEffect(() => {
    setChoice(run.judgment?.manualVerdict ?? 'auto');
    setReason(run.judgment?.manualReason ?? '');
  }, [run.judgment]);

  const terminal = run.status === 'completed' || run.status === 'failed';
  const finalVerdict = run.judgment?.finalVerdict ?? 'not_judged';

  const handleSave = (): void => {
    review.mutate(
      {
        runId: run.id,
        body: {
          verdict: choice,
          reason: choice === 'auto' ? '' : reason,
        },
      },
      {
        onSuccess: (data) => {
          toast.success(
            choice === 'auto'
              ? `已恢复系统判定：${TEST_VERDICT_LABELS[data.judgment.finalVerdict]}`
              : `已改判为：${TEST_VERDICT_LABELS[data.judgment.finalVerdict]}`,
          );
        },
        onError: (error) => toast.error(getApiErrorMessage(error, '改判失败')),
      },
    );
  };

  return (
    <section className="space-y-4 rounded-lg border border-border bg-card p-5">
      <header className="flex flex-wrap items-center gap-2">
        <ClipboardCheck className="h-4 w-4 text-muted-foreground" aria-hidden />
        <h2 className="font-display text-[18px] font-semibold">人工改判</h2>
        <StatusPill
          label={`最终 ${TEST_VERDICT_LABELS[finalVerdict]}`}
          tone={verdictTone(finalVerdict)}
        />
        {run.judgment?.manualVerdict ? (
          <span className="rounded-full border border-primary/30 bg-primary/5 px-2 py-0.5 text-[11px] text-primary">
            已人工覆盖
          </span>
        ) : null}
      </header>

      {!terminal ? (
        <p className="text-[12px] text-muted-foreground">
          运行尚未结束，不能改判；等运行进入完成或失败状态后再处理。
        </p>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-[220px_1fr]">
            <div className="space-y-1.5">
              <Label htmlFor="review-verdict">人工结论</Label>
              <Select
                value={choice}
                onValueChange={(value) => {
                  setChoice(value as ReviewChoice);
                  if (value === 'auto') setReason('');
                }}
              >
                <SelectTrigger id="review-verdict" className="w-full">
                  <SelectValue placeholder="选择人工结论" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto">恢复系统判定</SelectItem>
                  {TEST_MANUAL_VERDICTS.map((verdict) => (
                    <SelectItem key={verdict} value={verdict}>
                      {TEST_VERDICT_LABELS[verdict]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="review-reason">改判理由</Label>
              <Textarea
                id="review-reason"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                maxLength={2000}
                disabled={choice === 'auto'}
                placeholder="写明为什么覆盖规则/AI 判定；会写入判定审计。"
                className="min-h-[76px]"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Button
              size="sm"
              data-ai-section-type="button"
              onClick={handleSave}
              disabled={review.isPending}
            >
              {review.isPending ? '保存中' : '保存改判'}
            </Button>
            <span className="text-[11px] text-muted-foreground">
              人工结论优先于规则与 AI；可随时恢复系统判定。
            </span>
          </div>

          {run.judgment?.manualVerdict && run.judgment.manualBy ? (
            <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-3 text-[11px] text-muted-foreground">
              <span>改判人</span>
              <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
                {run.judgment.manualBy}
              </span>
              <span>·</span>
              <span className="tnum">{formatTime(run.judgment.manualAt)}</span>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
};

export default ReviewPanel;
