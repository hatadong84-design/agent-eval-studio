import { Link } from 'react-router-dom';
import { GitCompareArrows, RefreshCw } from 'lucide-react';
import { Image } from '@client/src/components/ui/image';
import { Button } from '@client/src/components/ui/button';
import { Skeleton } from '@client/src/components/ui/skeleton';
import {
  formatDuration,
  formatTime,
  shortId,
  verdictTone,
} from '@client/src/lib/test-bench-format';
import {
  useTestBaselineCompare,
  useTestBaselines,
} from '@client/src/hooks/use-test-bench';
import {
  TEST_VERDICT_LABELS,
  isTestVerdict,
  type TestBaselineSummary,
} from '@shared/api.interface';
import StatusPill from './components/StatusPill';

const BaselinePage = () => {
  const baselinesQuery = useTestBaselines();
  const baselines: TestBaselineSummary[] = baselinesQuery.data?.items ?? [];
  const baseline = baselines[0] ?? null;
  const compareQuery = useTestBaselineCompare(baseline?.id ?? null);
  const compare = compareQuery.data ?? null;
  const baselineVerdict = baseline && isTestVerdict(baseline.verdict)
    ? baseline.verdict
    : 'not_judged';

  return (
    <div className="space-y-5">
      <header className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <GitCompareArrows className="h-5 w-5 text-primary" aria-hidden />
          <h1 className="font-display text-[24px] leading-tight font-semibold">
            双端对照
          </h1>
        </div>
        <p className="max-w-[76ch] text-[13px] leading-relaxed text-muted-foreground">
          用本地对照基线核对云端同 seq 的执行状态、最终判定、规则、截图数量和回答要点。
          回答文本允许模型波动，标记“人工判断”的项不由字符串相等自动判定。
        </p>
      </header>

      {baselinesQuery.isLoading ? (
        <Skeleton className="h-36 w-full" />
      ) : null}

      {!baselinesQuery.isLoading && baselines.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border bg-card px-5 py-10 text-center">
          <p className="text-[14px] font-medium">还没有本地对照基线</p>
          <p className="mt-1 text-[12px] text-muted-foreground">
            基线文件由本地对照包提供；没有基线时不做双端一致性判断。
          </p>
        </div>
      ) : null}

      {baseline ? (
        <>
          <section className="grid gap-4 sm:grid-cols-2">
            <BaselineCard baseline={baseline} />
            <section className="space-y-3 rounded-lg border border-border bg-card p-5">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-[18px] font-semibold">云端对照</h2>
                {compare?.cloudRun ? (
                  <Link
                    to={`/test-runs/${compare.cloudRun.id}`}
                    className="text-[12px] text-primary hover:underline"
                  >
                    查看证据
                  </Link>
                ) : null}
              </div>
              {compareQuery.isLoading ? <Skeleton className="h-24 w-full" /> : null}
              {!compareQuery.isLoading && !compare?.cloudRun ? (
                <p className="text-[12px] text-muted-foreground">
                  还没有 seq {baseline.seq} 的云端运行记录；跑完一个批次后回来对照。
                </p>
              ) : null}
              {compare?.cloudRun ? (
                <div className="space-y-2 text-[12px]">
                  <Row label="批次" value={shortId(compare.cloudRun.batchId)} />
                  <Row label="状态" value={compare.cloudRun.status} />
                  <Row
                    label="最终判定"
                    value={
                      TEST_VERDICT_LABELS[compare.cloudRun.judgment?.finalVerdict ?? 'not_judged']
                    }
                  />
                  <Row label="自动规则" value={compare.cloudRun.judgment?.autoRule || '—'} />
                  <Row
                    label="回答耗时"
                    value={formatDuration(compare.cloudRun.answerMs)}
                  />
                  <Row
                    label="截图"
                    value={String(compare.cloudRun.evidence.screenshotCount)}
                  />
                  <Row
                    label="运行时间"
                    value={formatTime(compare.cloudRun.finishedAt)}
                  />
                </div>
              ) : null}
            </section>
          </section>

          <section className="space-y-3 rounded-lg border border-border bg-card p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-[18px] font-semibold">一致性检查</h2>
              <Button
                size="sm"
                variant="outline"
                onClick={() => void compareQuery.refetch()}
                disabled={compareQuery.isFetching}
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${compareQuery.isFetching ? 'animate-spin' : ''}`}
                  aria-hidden
                />
                重新对照
              </Button>
            </div>
            {compare?.rows.length ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] border-collapse text-left text-[12px]">
                  <thead>
                    <tr className="border-b border-border bg-muted/40 text-[11px] text-muted-foreground">
                      <th className="px-3 py-2.5 font-medium">检查项</th>
                      <th className="px-3 py-2.5 font-medium">本地基线</th>
                      <th className="px-3 py-2.5 font-medium">云端</th>
                      <th className="px-3 py-2.5 font-medium">结论</th>
                    </tr>
                  </thead>
                  <tbody>
                    {compare.rows.map((row) => (
                      <tr key={row.key} className="border-b border-border/60 last:border-b-0">
                        <td className="px-3 py-2.5 text-muted-foreground">{row.label}</td>
                        <td className="max-w-[260px] px-3 py-2.5 break-words whitespace-pre-wrap">
                          {row.baseline}
                        </td>
                        <td className="max-w-[260px] px-3 py-2.5 break-words whitespace-pre-wrap">
                          {row.cloud}
                        </td>
                        <td className="px-3 py-2.5">
                          {row.consistent === null ? (
                            <span className="text-muted-foreground">人工判断</span>
                          ) : row.consistent ? (
                            <span className="text-status-pass">一致</span>
                          ) : (
                            <span className="text-status-fail">不一致</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-[12px] text-muted-foreground">暂无可对照的云端运行。</p>
            )}
          </section>

          <section className="space-y-2 rounded-lg border border-border bg-card p-5">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-[18px] font-semibold">回答并排</h2>
              <StatusPill
                label={TEST_VERDICT_LABELS[baselineVerdict]}
                tone={verdictTone(baselineVerdict)}
              />
            </div>
            <div className="grid gap-3 lg:grid-cols-2">
              <AnswerBlock title="本地基线" answer={baseline.answer} />
              <AnswerBlock
                title="云端"
                answer={compare?.cloudRun?.answer ?? '还没有云端运行。'}
              />
            </div>
          </section>
        </>
      ) : null}
    </div>
  );
};

const BaselineCard = ({ baseline }: { baseline: TestBaselineSummary }) => (
  <section className="space-y-3 rounded-lg border border-border bg-card p-5">
    <div className="flex flex-wrap items-center gap-2">
      <h2 className="font-display text-[18px] font-semibold">本地基线</h2>
      <span className="text-[11px] text-muted-foreground">{baseline.batchId}</span>
    </div>
    <div className="space-y-2 text-[12px]">
      <Row label="来源" value={baseline.source} />
      <Row label="状态" value={baseline.status} />
      <Row label="判定" value={baseline.verdict} />
      <Row label="规则" value={baseline.rule} />
      <Row label="回答耗时" value={`${baseline.answerSec}s`} />
      <Row label="截图" value={`${baseline.shots.length} 张`} />
      <Row label="生成时间" value={formatTime(baseline.createdAt)} />
    </div>
    <div className="grid gap-2 border-t border-border/60 pt-2 text-[11px] leading-relaxed text-muted-foreground sm:grid-cols-2">
      {baseline.shots.map((shot) => (
        <figure key={shot.name} className="space-y-1.5">
          {shot.url ? (
            <Image
              src={shot.url}
              alt={`本地对照截图 ${shot.name}`}
              width={320}
              sizes="(max-width: 640px) 100vw, 320px"
              className="h-auto w-full rounded-md border border-border/70 object-cover"
            />
          ) : null}
          <figcaption className="tnum break-all">
            {shot.name} · {shot.bytes} B · {shot.sha256.slice(0, 12)}…
          </figcaption>
        </figure>
      ))}
    </div>
  </section>
);

const Row = ({ label, value }: { label: string; value: string }) => (
  <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border/60 py-1.5 last:border-b-0">
    <span className="shrink-0 text-[11px] text-muted-foreground">{label}</span>
    <span className="break-all text-right text-foreground/85">{value}</span>
  </div>
);

const AnswerBlock = ({ title, answer }: { title: string; answer: string }) => (
  <div className="rounded-md border border-border/70 bg-muted/20 p-4">
    <p className="text-[11px] font-medium text-muted-foreground">{title}</p>
    <p className="mt-2 max-h-64 overflow-auto text-[12px] leading-relaxed break-words whitespace-pre-wrap text-foreground/80">
      {answer}
    </p>
  </div>
);

export default BaselinePage;
