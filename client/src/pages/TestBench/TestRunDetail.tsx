import { Link, useParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, Gauge, RefreshCw, Scale } from 'lucide-react';
import { Button } from '@client/src/components/ui/button';
import { Skeleton } from '@client/src/components/ui/skeleton';
import { getApiErrorMessage } from '@client/src/lib/api-error';
import {
  formatDuration,
  formatTime,
  runStatusTone,
  shortId,
  verdictTone,
} from '@client/src/lib/test-bench-format';
import { useTestRun } from '@client/src/hooks/use-test-bench';
import {
  TEST_FINAL_SOURCE_LABELS,
  TEST_RUN_STATUS_LABELS,
  TEST_VERDICT_LABELS,
} from '@shared/api.interface';
import { countEffectiveChars } from '@shared/efficiency-metrics';
import AiReviewPanel from './components/AiReviewPanel';
import FactCheckPanel from './components/FactCheckPanel';
import FailureInsightPanel from './components/FailureInsightPanel';
import EvidencePanel from './components/EvidencePanel';
import JsonBlock from './components/JsonBlock';
import ReviewPanel from './components/ReviewPanel';
import ShotGrid from './components/ShotGrid';
import StatusPill from './components/StatusPill';

interface MetaRowProps {
  label: string;
  value: string;
  mono?: boolean;
}

const MetaRow = ({ label, value, mono = false }: MetaRowProps) => (
  <div className="grid grid-cols-[88px_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1 border-b border-border/60 py-2 last:border-b-0">
    <span className="text-[12px] text-muted-foreground">{label}</span>
    <span
      className={`text-[12px] break-all text-foreground/85 ${mono ? 'tnum' : ''}`}
    >
      {value}
    </span>
  </div>
);

const TestRunDetail = () => {
  const { id } = useParams<{ id: string }>();
  const runQuery = useTestRun(id ?? null);
  const run = runQuery.data ?? null;
  const screenshotCount = run
    ? run.artifacts.filter((item) => item.kind === 'screenshot').length
    : 0;
  const trace = run?.metrics?.trace ?? null;

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-4 text-[12px]">
          {run ? (
            <Link
              to={`/batches/${run.batchId}`}
              className="inline-flex items-center gap-1.5 text-muted-foreground transition-colors hover:text-primary"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
              返回批次
            </Link>
          ) : null}
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-muted-foreground transition-colors hover:text-primary"
          >
            返回测试台
          </Link>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <h1 className="font-display text-[24px] leading-tight font-semibold">
            单条结果
          </h1>
          {run ? (
            <>
              <span className="tnum rounded-full border border-border bg-card px-2.5 py-1 text-[11px] text-muted-foreground">
                用例 {run.seq}
              </span>
              <StatusPill
                label={TEST_RUN_STATUS_LABELS[run.status]}
                tone={runStatusTone(run.status)}
              />
              <StatusPill
                label={
                  run.judgment
                    ? TEST_VERDICT_LABELS[run.judgment.finalVerdict]
                    : '未判定'
                }
                tone={
                  run.judgment
                    ? verdictTone(run.judgment.finalVerdict)
                    : 'muted'
                }
              />
            </>
          ) : null}
        </div>
        <p className="tnum text-[11px] break-all text-muted-foreground">{id}</p>
      </div>

      {runQuery.isLoading && !run ? (
        <div className="space-y-3">
          <div className="space-y-2 rounded-lg border border-border bg-card p-5">
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-3 w-1/2" />
            <Skeleton className="h-24 w-full" />
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 3 }).map((_, index) => (
              <Skeleton key={index} className="h-40 w-full" />
            ))}
          </div>
        </div>
      ) : null}

      {runQuery.isError ? (
        <div className="flex flex-col items-start gap-2 rounded-lg border border-border bg-card px-5 py-6">
          <p className="flex items-center gap-2 text-[13px] text-status-fail">
            <AlertTriangle className="h-4 w-4" aria-hidden />
            {getApiErrorMessage(runQuery.error, '运行结果读取失败')}
          </p>
          <Button
            size="sm"
            variant="outline"
            data-ai-section-type="button"
            onClick={() => void runQuery.refetch()}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />
            重试
          </Button>
        </div>
      ) : null}

      {run ? (
        <>
          <section className="space-y-3 rounded-lg border border-border bg-card p-5">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-[18px] font-semibold">用例内容</h2>
              <span className="tnum text-[11px] text-muted-foreground">
                级别 {run.riskLevel}
              </span>
            </div>
            <p className="text-[13px] leading-relaxed break-words text-foreground/85">
              {run.content}
            </p>
          </section>

          <section className="space-y-3 rounded-lg border border-border bg-card p-5">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-[18px] font-semibold">回答原文</h2>
              <span className="tnum ml-auto text-[11px] text-muted-foreground">
                {countEffectiveChars(run.answer)} 字
              </span>
            </div>
            <p className="text-[13px] leading-relaxed break-words whitespace-pre-wrap text-foreground/85">
              {run.answer.trim().length > 0
                ? run.answer
                : '（服务端没有写入回答内容）'}
            </p>
          </section>

          {run.error ? (
            <section className="rounded-lg border border-status-fail/30 bg-status-fail/5 px-4 py-3">
              <p className="flex items-start gap-2 text-[12px] leading-relaxed text-status-fail">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                <span className="max-h-60 overflow-auto break-all whitespace-pre-wrap">
                  {run.error}
                </span>
              </p>
            </section>
          ) : null}

          <section className="space-y-3 rounded-lg border border-border bg-card p-5">
            <header className="flex items-center gap-2">
              <Scale className="h-4 w-4 text-muted-foreground" aria-hidden />
              <h2 className="font-display text-[18px] font-semibold">原判定</h2>
              <span className="text-[11px] text-muted-foreground">
                判定由服务端给出，前端只展示
              </span>
              {run.judgment ? (
                <span className="ml-auto rounded-full border border-border bg-muted px-2 py-[3px] text-[11px] text-muted-foreground">
                  来源 {TEST_FINAL_SOURCE_LABELS[run.judgment.finalSource]}
                </span>
              ) : null}
            </header>
            {run.judgment ? (
              <div className="space-y-0">
                <MetaRow
                  label="规则判定"
                  value={TEST_VERDICT_LABELS[run.judgment.autoVerdict]}
                />
                <MetaRow
                  label="最终判定"
                  value={TEST_VERDICT_LABELS[run.judgment.finalVerdict]}
                />
                <MetaRow
                  label="最终来源"
                  value={TEST_FINAL_SOURCE_LABELS[run.judgment.finalSource]}
                />
                {run.judgment.finalReason ? (
                  <MetaRow label="最终理由" value={run.judgment.finalReason} />
                ) : null}
                <MetaRow label="判定层" value={run.judgment.autoLayer || '—'} />
                <MetaRow label="命中规则" value={run.judgment.autoRule || '—'} />
                <MetaRow
                  label="判定理由"
                  value={run.judgment.autoReason || '—'}
                />
                <MetaRow
                  label="判定时间"
                  value={formatTime(run.judgment.judgedAt)}
                  mono
                />
              </div>
            ) : (
              <p className="text-[12px] text-muted-foreground">
                这条运行还没有判定记录，判定结果会在服务端回填后自动出现。
              </p>
            )}
          </section>

          <FactCheckPanel run={run} />

          <AiReviewPanel run={run} trace={trace} />

          <FailureInsightPanel run={run} />

          <EvidencePanel run={run} />

          <ReviewPanel run={run} />

          <section className="space-y-3">
            <header className="flex flex-wrap items-end justify-between gap-2">
              <h2 className="font-display text-[18px] font-semibold">截图</h2>
              <span className="tnum text-[11px] text-muted-foreground">
                {screenshotCount} 张
              </span>
            </header>
            <ShotGrid artifacts={run.artifacts} />
          </section>

          <section className="space-y-3 rounded-lg border border-border bg-card p-5">
            <header className="flex items-center gap-2">
              <Gauge className="h-4 w-4 text-muted-foreground" aria-hidden />
              <h2 className="font-display text-[18px] font-semibold">指标与证据</h2>
            </header>
            <div className="grid gap-x-6 sm:grid-cols-2">
              <MetaRow label="回答耗时" value={formatDuration(run.answerMs)} mono />
              <MetaRow label="总耗时" value={formatDuration(run.durationMs)} mono />
              <MetaRow label="对话轮次" value={String(run.turns)} mono />
              <MetaRow
                label="执行环境"
                value={run.env === 'runtime' ? '运行态' : '预览态'}
                mono
              />
              <MetaRow label="用例级别" value={run.riskLevel} mono />
              <MetaRow label="证据模式" value={run.evidenceMode || '—'} mono />
              <MetaRow label="开始时间" value={formatTime(run.startedAt)} mono />
              <MetaRow label="结束时间" value={formatTime(run.finishedAt)} mono />
              <MetaRow label="批次" value={shortId(run.batchId)} mono />
            </div>
          </section>

          <JsonBlock value={run} title="单条结果 JSON" />
        </>
      ) : null}
    </div>
  );
};

export default TestRunDetail;
