import { useState } from 'react';
import { AlertTriangle, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@client/src/components/ui/badge';
import { Button } from '@client/src/components/ui/button';
import { useRunInsight } from '@client/src/hooks/use-test-bench';
import { getApiErrorMessage } from '@client/src/lib/api-error';
import { formatTime } from '@client/src/lib/test-bench-format';
import {
  RUN_INSIGHT_CATEGORY_LABELS,
  TEST_AI_CONFIDENCE_LABELS,
  type RunInsightCategory,
  type TestRunDetail,
} from '@shared/api.interface';

interface FailureInsightPanelProps {
  run: TestRunDetail;
}

const CATEGORY_CLASS: Record<RunInsightCategory, string> = {
  site_defect: 'border-status-fail/40 text-status-fail',
  case_problem: 'border-status-running/40 text-status-running',
  env_problem: 'border-border text-muted-foreground',
  answer_missing: 'border-status-fail/40 text-status-fail',
  unknown: 'border-border text-muted-foreground',
};

const shortModel = (model: string): string => model.split('/').pop() ?? model;

const FailureInsightPanel = ({ run }: FailureInsightPanelProps) => {
  const generate = useRunInsight();
  const [error, setError] = useState('');
  const finalVerdict = run.judgment?.finalVerdict ?? '';
  const failed =
    ['failed', 'error', 'timeout'].includes(run.status) || finalVerdict === 'fail';
  const insight = run.insight;

  if (!failed) {
    return null;
  }

  const handleRun = (): void => {
    setError('');
    generate.mutate(run.id, {
      onSuccess: () => toast.success('AI 归因完成'),
      onError: (err) => {
        const message = getApiErrorMessage(err, 'AI 归因失败');
        setError(message);
        toast.error(message);
      },
    });
  };

  return (
    <section className="space-y-4 rounded-lg border border-border bg-card p-5">
      <header className="flex flex-wrap items-center gap-2">
        <Sparkles className="h-4 w-4 text-muted-foreground" aria-hidden />
        <h2 className="font-display text-[18px] font-semibold">AI 失败归因</h2>
        {insight ? (
          <Badge
            variant="outline"
            className={`text-[11px] ${CATEGORY_CLASS[insight.category]}`}
          >
            {RUN_INSIGHT_CATEGORY_LABELS[insight.category]}
          </Badge>
        ) : null}
        <span className="text-[11px] text-muted-foreground">
          判断问题出在站点、用例描述还是执行环境，不影响自动结论
        </span>
      </header>

      {insight ? (
        <div className="space-y-3">
          <div>
            <p className="text-[12px] text-muted-foreground">结论</p>
            <p className="mt-1 text-[13px] leading-relaxed break-words whitespace-pre-wrap text-foreground/85">
              {insight.summary}
            </p>
          </div>
          {insight.suggestion ? (
            <blockquote className="border-l-2 border-primary/40 pl-3 text-[12px] leading-relaxed break-words text-foreground/75">
              下一步：{insight.suggestion}
            </blockquote>
          ) : null}
          <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
            <span>
              置信度 {TEST_AI_CONFIDENCE_LABELS[insight.confidence]}
            </span>
            <span className="tnum">
              {insight.latencyMs}ms · {formatTime(insight.updatedAt)}
            </span>
            {insight.model ? (
              <span className="tnum" title={insight.model}>
                {shortModel(insight.model)}
              </span>
            ) : null}
          </div>
        </div>
      ) : (
        <p className="text-[12px] leading-relaxed text-muted-foreground">
          这条运行未通过。可以点下方按钮，让 AI 分析最可能的原因和下一步。
        </p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button
          size="sm"
          data-ai-section-type="button"
          onClick={handleRun}
          disabled={generate.isPending}
        >
          <Sparkles className="h-3.5 w-3.5" aria-hidden />
          {generate.isPending ? '归因中' : insight ? '重新归因' : 'AI 归因'}
        </Button>
        <span className="text-[11px] text-muted-foreground">
          结论会落库，刷新后仍然可见。
        </span>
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

export default FailureInsightPanel;
