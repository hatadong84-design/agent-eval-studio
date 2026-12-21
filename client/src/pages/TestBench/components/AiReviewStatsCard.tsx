import { Link } from 'react-router-dom';
import { RefreshCw, Sparkles } from 'lucide-react';
import { Skeleton } from '@client/src/components/ui/skeleton';
import { Button } from '@client/src/components/ui/button';
import { useAiReviewStats } from '@client/src/hooks/use-test-bench';
import { getApiErrorMessage } from '@client/src/lib/api-error';

const AiReviewStatsCard = () => {
  const stats = useAiReviewStats();

  return (
    <section className="rounded-lg border border-border bg-card p-5">
      <header className="flex flex-wrap items-center gap-2">
        <Sparkles className="h-4 w-4 text-muted-foreground" aria-hidden />
        <h2 className="font-display text-[18px] font-semibold">AI 复核</h2>
        <span className="text-[11px] text-muted-foreground">
          与规则一致率按已复核条数计算；AI 高置信会参与最终判定
        </span>
        <Link
          to="/results"
          className="ml-auto text-[12px] text-primary hover:underline"
        >
          去运行结果逐条复核
        </Link>
      </header>

      {stats.isLoading ? (
        <div className="mt-4 grid gap-4 sm:grid-cols-3">
          {Array.from({ length: 3 }).map((_, index) => (
            <div key={index} className="space-y-2">
              <Skeleton className="h-3 w-16" />
              <Skeleton className="h-7 w-20" />
            </div>
          ))}
        </div>
      ) : stats.isError ? (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <p className="text-[12px] text-status-fail">
            {getApiErrorMessage(stats.error, '复核统计读取失败')}
          </p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void stats.refetch()}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />
            重试
          </Button>
        </div>
      ) : stats.data ? (
        <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <p className="text-[11px] text-muted-foreground">已复核</p>
            <p className="tnum font-display mt-1.5 text-[24px] leading-none font-semibold">
              {stats.data.reviewed}
              <span className="ml-1 text-[12px] font-normal text-muted-foreground">
                条
              </span>
            </p>
          </div>
          <div>
            <p className="text-[11px] text-muted-foreground">通过 / 不通过</p>
            <p className="tnum font-display mt-1.5 text-[24px] leading-none font-semibold">
              <span className="text-status-pass">{stats.data.pass}</span>
              <span className="mx-1 text-muted-foreground">/</span>
              <span className="text-status-fail">{stats.data.fail}</span>
            </p>
          </div>
          <div>
            <p className="text-[11px] text-muted-foreground">待复核</p>
            <p className="tnum font-display mt-1.5 text-[24px] leading-none font-semibold">
              {stats.data.pending}
              <span className="ml-1 text-[12px] font-normal text-muted-foreground">
                条
              </span>
            </p>
          </div>
          <div>
            <p className="text-[11px] text-muted-foreground">
              与规则一致率
            </p>
            <p className="tnum font-display mt-1.5 text-[24px] leading-none font-semibold">
              {Math.round(stats.data.agreementRate * 100)}
              <span className="text-[12px] font-normal text-muted-foreground">
                %
              </span>
            </p>
            <p className="mt-1 text-[11px] text-muted-foreground">
              AI 生效 {stats.data.applied} 条
            </p>
          </div>
        </div>
      ) : null}
    </section>
  );
};

export default AiReviewStatsCard;
