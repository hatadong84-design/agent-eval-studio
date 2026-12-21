import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  HelpCircle,
  Layers,
  Sparkles,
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
  AlertDialogTrigger,
} from '@client/src/components/ui/alert-dialog';
import { Button } from '@client/src/components/ui/button';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@client/src/components/ui/tooltip';
import {
  useAiReviewStats,
  useAiReviewTestRun,
  useBatchAiReview,
  useReviewTestRun,
} from '@client/src/hooks/use-test-bench';
import { getApiErrorMessage } from '@client/src/lib/api-error';
import { formatTime, verdictTone } from '@client/src/lib/test-bench-format';
import {
  AI_REVIEW_AGREEMENT_LABELS,
  AI_REVIEW_KIND_LABELS,
  TEST_AI_CONFIDENCE_LABELS,
  TEST_VERDICT_LABELS,
  type TestManualVerdict,
  type TestRunDetail,
  type TestRunTrace,
  type TestVerdict,
} from '@shared/api.interface';
import { deriveRunPipelineHealth } from '@shared/pipeline-diagnostics';
import AiReviewDiagnosticsBlock from './AiReviewDiagnosticsBlock';
import StatusPill from './StatusPill';

interface AiReviewPanelProps {
  run: TestRunDetail;
  trace?: TestRunTrace | null;
}

const AI_HELP =
  '高置信结论参与最终判定；低置信或冲突仍待复核';

const shortModel = (model: string): string => model.split('/').pop() ?? model;

const adoptableVerdict = (
  verdict: TestVerdict,
): TestManualVerdict | null => (verdict === 'not_judged' ? null : verdict);

const agreementLabel = (agreement: string): string =>
  agreement === 'disagree'
    ? '与规则冲突'
    : AI_REVIEW_AGREEMENT_LABELS[
        agreement as keyof typeof AI_REVIEW_AGREEMENT_LABELS
      ] ?? agreement;

const AiReviewPanel = ({ run, trace }: AiReviewPanelProps) => {
  const review = useAiReviewTestRun();
  const manual = useReviewTestRun();
  const batchReview = useBatchAiReview();
  const stats = useAiReviewStats(run.batchId);
  const [error, setError] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [reviewStartedAt, setReviewStartedAt] = useState<number | null>(null);
  const [reviewNow, setReviewNow] = useState(() => Date.now());
  const terminal = run.status === 'completed' || run.status === 'failed';
  const aiReview = run.judgment?.aiReview ?? null;
  const history = run.judgment?.aiReviewHistory ?? [];
  const manualVerdict = run.judgment?.manualVerdict ?? null;
  const adoptVerdict = aiReview ? adoptableVerdict(aiReview.verdict) : null;
  const reviewNeedsFacts = aiReview?.verdict === 'review';
  const canAdopt = Boolean(adoptVerdict) && !reviewNeedsFacts;
  const isEffective = aiReview?.applied === true;
  const isConsistent = aiReview?.agreement === 'agree';
  const showAdopt = Boolean(aiReview) && !(isEffective && isConsistent);
  const pipelineTrace = run.metrics?.trace ?? trace ?? null;
  const pipelineHealth = useMemo(
    () =>
      run.pipelineHealth ??
      deriveRunPipelineHealth({
        seq: run.seq,
        answer: run.answer,
        durationMs: run.durationMs,
        question: run.content,
        efficiency: run.efficiency ?? null,
        trace: pipelineTrace,
        diagnostics: aiReview?.diagnostics ?? null,
      }),
    [run, pipelineTrace, aiReview],
  );
  const reviewSeconds = reviewStartedAt
    ? Math.max(0, Math.floor((reviewNow - reviewStartedAt) / 1000))
    : 0;

  useEffect(() => {
    if (reviewStartedAt === null) return;
    setReviewNow(Date.now());
    const timer = window.setInterval(() => setReviewNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [reviewStartedAt]);

  const handleRun = (): void => {
    setError('');
    setReviewStartedAt(Date.now());
    review.mutate(run.id, {
      onSuccess: () => toast.success('AI 复核完成'),
      onError: (err) => {
        const message = getApiErrorMessage(err, 'AI 复核失败');
        setError(message);
        toast.error(message);
      },
      onSettled: () => setReviewStartedAt(null),
    });
  };

  const handleAdopt = (): void => {
    if (!aiReview || !adoptVerdict) return;
    manual.mutate(
      {
        runId: run.id,
        body: {
          verdict: adoptVerdict,
          reason: `采纳 AI 复核：${aiReview.reason.slice(0, 180)}`,
        },
      },
      {
        onSuccess: () => {
          setConfirmOpen(false);
          toast.success('已采纳 AI 结论，写入人工判定');
        },
        onError: (err) => {
          setConfirmOpen(false);
          toast.error(getApiErrorMessage(err, '采纳失败'));
        },
      },
    );
  };

  const handleBatch = (): void => {
    batchReview.mutate(
      { batchId: run.batchId, limit: 5 },
      {
        onSuccess: (result) => {
          const skipped = result.failed
            ? `，跳过 ${result.failed} 条（失败未落库）`
            : '';
          toast.success(`批量复核完成：成功 ${result.reviewed} 条${skipped}`);
        },
        onError: (err) =>
          toast.error(getApiErrorMessage(err, '批量复核失败')),
      },
    );
  };

  return (
    <section className="space-y-4 rounded-lg border border-border bg-card p-5">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 items-center gap-2">
          <Sparkles className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          <h2 className="font-display text-[18px] font-semibold">AI 复核</h2>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-6 w-6 shrink-0 rounded-full p-0 text-muted-foreground"
                aria-label="AI 复核说明"
              >
                <HelpCircle className="h-4 w-4" aria-hidden />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{AI_HELP}</TooltipContent>
          </Tooltip>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2 sm:justify-end">
          {aiReview?.reviewedAt ? (
            <span className="tnum text-[12px] text-muted-foreground">
              {formatTime(aiReview.reviewedAt)}
            </span>
          ) : null}
          <Button
            size="sm"
            data-ai-section-type="button"
            onClick={handleRun}
            disabled={!terminal || review.isPending}
          >
            <Sparkles className="h-3.5 w-3.5" aria-hidden />
            {review.isPending
              ? `复核中 ${reviewSeconds}s…`
              : aiReview
                ? '重新复核'
                : 'AI 复核'}
          </Button>
        </div>
      </header>

      {aiReview ? (
        <div className="flex flex-wrap items-center gap-2">
          <StatusPill
            label={`AI 建议 ${TEST_VERDICT_LABELS[aiReview.verdict]} · ${
              TEST_AI_CONFIDENCE_LABELS[aiReview.confidence]
            }置信`}
            tone={verdictTone(aiReview.verdict)}
          />
          <span
            className={`inline-flex shrink-0 items-center rounded-full border px-2 py-[3px] text-[11px] font-medium ${
              isEffective
                ? 'border-status-pass/40 bg-status-pass/10 text-status-pass'
                : 'border-border bg-muted text-muted-foreground'
            }`}
          >
            {isEffective ? '已生效' : '待复核'}
          </span>
          <span
            className={`inline-flex shrink-0 items-center rounded-full border px-2 py-[3px] text-[11px] font-medium ${
              isConsistent
                ? 'border-status-pass/40 bg-status-pass/10 text-status-pass'
                : aiReview.agreement === 'disagree'
                  ? 'border-status-running/40 bg-status-running/10 text-status-running'
                  : 'border-border bg-muted text-muted-foreground'
            }`}
          >
            {agreementLabel(aiReview.agreement)}
          </span>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <StatusPill label="未复核" tone="muted" />
          {manualVerdict ? (
            <span className="text-[12px] text-muted-foreground">
              人工判定：{TEST_VERDICT_LABELS[manualVerdict]}
            </span>
          ) : null}
        </div>
      )}

      {aiReview ? (
        <div className="space-y-3">
          <div className="space-y-1.5">
            <div className="grid grid-cols-[40px_minmax(0,1fr)] items-baseline gap-2">
              <span className="text-[12px] text-muted-foreground">问题</span>
              <span
                className="truncate text-[12px] text-foreground/85"
                title={run.content || '—'}
              >
                {run.content || '—'}
              </span>
            </div>
            <div className="grid grid-cols-[40px_minmax(0,1fr)] items-baseline gap-2">
              <span className="text-[12px] text-muted-foreground">理由</span>
              <span
                className="text-[12px] leading-relaxed break-words text-foreground/85"
                title={aiReview.reason || '（AI 没有给出理由）'}
              >
                {aiReview.reason || '（AI 没有给出理由）'}
              </span>
            </div>
            <div className="grid grid-cols-[40px_minmax(0,1fr)] items-baseline gap-2">
              <span className="text-[12px] text-muted-foreground">原句</span>
              <blockquote
                className="line-clamp-2 min-w-0 border-l-[3px] border-primary/40 pl-3 text-[12px] leading-relaxed break-words text-foreground/75"
                title={aiReview.quote || '—'}
              >
                {aiReview.quote || '—'}
              </blockquote>
            </div>
          </div>

          <AiReviewDiagnosticsBlock
            health={pipelineHealth}
            trace={pipelineTrace}
            onUpgrade={handleRun}
            upgrading={review.isPending}
          />

          {reviewNeedsFacts ? (
            <p className="flex items-start gap-1.5 text-[12px] leading-relaxed text-status-running">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
              <span className="min-w-0 break-words">
                建议复核
                {aiReview.reviewKind
                  ? `：${AI_REVIEW_KIND_LABELS[aiReview.reviewKind]}`
                  : ''}
                {' · '}
                {aiReview.missing
                  ? `缺 ${aiReview.missing}`
                  : '模型未说明缺失项'}
              </span>
            </p>
          ) : null}

          {history.length ? (
            <details className="rounded-md border border-border/60 px-3 py-2">
              <summary className="cursor-pointer text-[12px] text-muted-foreground">
                历史记录（{history.length} 次）
              </summary>
              <div className="mt-2 space-y-1.5">
                {history.map((item, index) => {
                  const prev = history[index + 1];
                  const changed = prev && prev.verdict !== item.verdict;
                  return (
                    <div
                      key={item.id}
                      className="flex flex-wrap items-baseline gap-2 border-t border-border/50 pt-1.5 text-[11px] text-muted-foreground"
                    >
                      <span className="tnum">{formatTime(item.createdAt)}</span>
                      <span className="rounded bg-muted px-1.5 py-0.5 text-foreground/80">
                        {TEST_VERDICT_LABELS[item.verdict]}
                      </span>
                      <span>
                        置信度 {TEST_AI_CONFIDENCE_LABELS[item.confidence]}
                      </span>
                      <span title={item.model} className="tnum">
                        {shortModel(item.model)}
                      </span>
                      {item.latencyMs ? <span>{item.latencyMs}ms</span> : null}
                      {changed ? (
                        <span className="text-status-running">
                          结论变更：{TEST_VERDICT_LABELS[prev.verdict]} →{' '}
                          {TEST_VERDICT_LABELS[item.verdict]}
                        </span>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </details>
          ) : null}
        </div>
      ) : (
        <p className="text-[12px] leading-relaxed text-muted-foreground">
          还没有 AI 复核记录。运行结束后可以点右上角按钮，对这条回答做一次独立判断。
        </p>
      )}

      {stats.data ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-border/60 px-3 py-2 text-[11px] text-muted-foreground">
          <Layers className="h-3.5 w-3.5" aria-hidden />
          <span>
            本批复核 <span className="tnum">{stats.data.reviewed}</span> 条
          </span>
          <span>
            通过{' '}
            <span className="tnum text-status-pass">{stats.data.pass}</span>
          </span>
          <span>
            不通过{' '}
            <span className="tnum text-status-fail">{stats.data.fail}</span>
          </span>
          <span>
            待复核 <span className="tnum">{stats.data.pending}</span>
          </span>
          <span>
            与规则一致率{' '}
            <span className="tnum">
              {Math.round(stats.data.agreementRate * 100)}%
            </span>
          </span>
          <span>
            AI 生效 <span className="tnum">{stats.data.applied}</span> 条
          </span>
          <Button
            size="sm"
            variant="outline"
            className="ml-auto"
            data-ai-section-type="button"
            onClick={handleBatch}
            disabled={batchReview.isPending || stats.data.pending === 0}
          >
            {batchReview.isPending ? '批量复核中' : '批量复核本批（最多 5 条）'}
          </Button>
        </div>
      ) : stats.isError ? (
        <p className="text-[11px] text-muted-foreground">
          本批复核统计暂不可用。
        </p>
      ) : null}

      {showAdopt ? (
        <div className="flex flex-wrap items-center gap-3">
          <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
            <AlertDialogTrigger asChild>
              <Button
                size="sm"
                variant="outline"
                data-ai-section-type="button"
                disabled={!canAdopt || manual.isPending}
                title={
                  reviewNeedsFacts
                    ? '需补充事实后再改判'
                    : '写入人工判定，之后可恢复自动'
                }
              >
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden />
                采纳 AI 结论
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>采纳 AI 复核结论？</AlertDialogTitle>
                <AlertDialogDescription>
                  {aiReview
                    ? `将把人工判定写为「${
                        TEST_VERDICT_LABELS[aiReview.verdict]
                      }」，理由记为「采纳 AI 复核：${aiReview.reason.slice(
                        0,
                        80,
                      )}」。之后可在人工改判里恢复系统判定。`
                    : ''}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>取消</AlertDialogCancel>
                <AlertDialogAction onClick={handleAdopt}>
                  确认采纳
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
          {reviewNeedsFacts ? (
            <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
              <HelpCircle className="h-3 w-3" aria-hidden />
              需补充事实后再改判
            </span>
          ) : (
            <span className="text-[11px] text-muted-foreground">
              写入人工判定
            </span>
          )}
        </div>
      ) : null}

      {error ? (
        <p className="flex items-start gap-2 text-[12px] leading-relaxed text-status-fail">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          <span className="break-words">{error}</span>
        </p>
      ) : null}
    </section>
  );
};

export default AiReviewPanel;
