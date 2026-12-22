import {
  GOLDEN_STRATUM_LABELS,
  GOLDEN_TRUTH_VERDICTS,
  GOLDEN_TRUTH_VERDICT_LABELS,
  type GoldenGroupMetric,
  type GoldenMetrics,
  type GoldenRate,
} from '@shared/api.interface';

interface GoldenMetricsCardProps {
  metrics: GoldenMetrics;
  title?: string;
}

const pct = (value: number | null): string =>
  value === null ? 'N/A' : `${(value * 100).toFixed(1)}%`;

const RateValue = ({ rate, label }: { rate: GoldenRate; label: string }) => (
  <div>
    <p className="text-[11px] text-muted-foreground">{label}</p>
    <p className="tnum mt-1 text-[24px] leading-none font-semibold">
      {pct(rate.value)}
    </p>
    <p className="tnum mt-1 text-[10px] text-muted-foreground">
      {rate.n}/{rate.total} · 95% CI {pct(rate.ciLow)}–{pct(rate.ciHigh)}
    </p>
  </div>
);

const GroupTable = ({
  rows,
  title,
}: {
  rows: GoldenGroupMetric[];
  title: string;
}) => (
  <div>
    <p className="mb-2 text-[11px] font-medium text-muted-foreground">{title}</p>
    <div className="space-y-1.5">
      {rows.length === 0 ? (
        <p className="text-[11px] text-muted-foreground">暂无分组数据</p>
      ) : (
        rows.map((row) => (
          <div
            key={row.key}
            className="flex items-center gap-2 text-[11px]"
          >
            <span className="w-24 truncate text-muted-foreground">
              {row.label}
            </span>
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-primary"
                style={{ width: `${Math.max(0, Math.min(100, row.rate * 100))}%` }}
              />
            </div>
            <span className="tnum w-14 text-right text-muted-foreground">
              {row.correct}/{row.n}
            </span>
          </div>
        ))
      )}
    </div>
  </div>
);

const GoldenMetricsCard = ({ metrics, title }: GoldenMetricsCardProps) => (
  <section className="space-y-4 rounded-lg border border-border bg-card p-5">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h2 className="font-display text-[16px] font-semibold">
          {title ?? '评测指标'}
        </h2>
        <p className="mt-1 text-[11px] text-muted-foreground">
          全量 {metrics.total} 条；AI 已评测 {metrics.reviewed} 条，错误{' '}
          {metrics.errors} 条；规则基线同表对照。
        </p>
      </div>
      <p className="tnum text-[10px] text-muted-foreground">
        {metrics.generatedAt.slice(0, 19).replace('T', ' ')}
      </p>
    </div>

    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <RateValue rate={metrics.ai.threeClass} label="AI 三分类一致率" />
      <RateValue rate={metrics.ai.binary.accuracy} label="AI 二分类准确率" />
      <RateValue rate={metrics.ai.binary.fpr} label="AI FPR（真 fail 判 pass）" />
      <RateValue rate={metrics.ai.binary.fnr} label="AI FNR（真 pass 判 fail）" />
    </div>

    <div className="grid gap-5 lg:grid-cols-[1.1fr_1fr]">
      <div>
        <p className="mb-2 text-[11px] font-medium text-muted-foreground">
          AI 3×3 混淆矩阵
        </p>
        <div className="overflow-x-auto rounded-md border border-border">
          <table className="w-full min-w-[360px] border-collapse text-[11px]">
            <thead>
              <tr className="border-b border-border bg-muted/40">
                <th className="px-2 py-2 text-left font-medium text-muted-foreground">
                  真值 \ 预测
                </th>
                {GOLDEN_TRUTH_VERDICTS.map((verdict) => (
                  <th
                    key={verdict}
                    className="px-2 py-2 text-right font-medium text-muted-foreground"
                  >
                    {GOLDEN_TRUTH_VERDICT_LABELS[verdict]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {GOLDEN_TRUTH_VERDICTS.map((truth) => (
                <tr key={truth} className="border-b border-border last:border-0">
                  <th className="px-2 py-2 text-left font-medium">
                    {GOLDEN_TRUTH_VERDICT_LABELS[truth]}
                  </th>
                  {GOLDEN_TRUTH_VERDICTS.map((pred) => (
                    <td
                      key={pred}
                      className={`tnum px-2 py-2 text-right ${
                        truth === pred ? 'font-semibold text-primary' : ''
                      }`}
                    >
                      {metrics.ai.matrix3.rows[truth][pred]}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-[10px] text-muted-foreground">
          矩阵外 review/error 共 {metrics.ai.matrix3.other} 条；三分类一致率仍以全量{' '}
          {metrics.total} 条为分母。
        </p>
      </div>

      <div className="space-y-3 rounded-md border border-border bg-muted/20 p-3">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <p className="text-[10px] text-muted-foreground">真 unsupported → pass</p>
            <p className="tnum mt-1 text-[18px] font-semibold text-status-fail">
              {metrics.ai.boundary.unsupportedPredPass}
            </p>
          </div>
          <div>
            <p className="text-[10px] text-muted-foreground">真 fail → unsupported</p>
            <p className="tnum mt-1 text-[18px] font-semibold text-status-running">
              {metrics.ai.boundary.failPredUnsupported}
            </p>
          </div>
        </div>
        <div className="border-t border-border pt-3">
          <p className="text-[10px] text-muted-foreground">规则基线</p>
          <div className="mt-1 grid grid-cols-2 gap-2 text-[11px]">
            <span>
              已决率{' '}
              <b className="tnum">{pct(metrics.ruleCoverage.coverage.value)}</b>
            </span>
            <span>
              严格命中{' '}
              <b className="tnum">
                {pct(metrics.ruleCoverage.strictAccuracy.value)}
              </b>
            </span>
            <span>
              review{' '}
              <b className="tnum">{metrics.ruleCoverage.reviewCount}</b>
            </span>
            <span>
              error <b className="tnum">{metrics.ruleCoverage.errorCount}</b>
            </span>
          </div>
          <p className="mt-1 text-[10px] leading-relaxed text-muted-foreground">
            已决率按 rule ∈ pass/fail/unsupported 计，正确判出的 unsupported 不再算未覆盖。
          </p>
        </div>
        <div className="border-t border-border pt-3 text-[11px]">
          <p className="text-muted-foreground">
            AI review 输出{' '}
            <b className="tnum">{metrics.ai.reviewCount}</b> 条（
            {pct(metrics.ai.reviewRate.value)}）；二分类已决{' '}
            <b className="tnum">{metrics.ai.binary.decided}</b>，排除{' '}
            <b className="tnum">{metrics.ai.binary.excluded}</b>。
          </p>
        </div>
      </div>
    </div>

    <div className="grid gap-5 border-t border-border pt-4 sm:grid-cols-2 lg:grid-cols-3">
      <GroupTable
        rows={metrics.perStratum.map((row) => ({
          ...row,
          label: GOLDEN_STRATUM_LABELS[
            row.key as keyof typeof GOLDEN_STRATUM_LABELS
          ] ?? row.label,
        }))}
        title="按分层"
      />
      <GroupTable rows={metrics.perSplit} title="按开发/冻结集" />
      <GroupTable rows={metrics.perModule} title="按模块" />
    </div>
  </section>
);

export default GoldenMetricsCard;
