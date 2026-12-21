import { CheckCircle2, Timer } from 'lucide-react';
import type {
  TestCompareRow,
  TestEfficiencyComparison,
  TestEfficiencySummary,
} from '@shared/api.interface';
import { formatEfficiencySeconds } from '@shared/efficiency-metrics';

const rateText = (summary: TestEfficiencySummary): string =>
  `${(summary.speedPassRate * 100).toFixed(1)}% (${summary.speedPassCount}/${summary.reviewed})`;

const conciseRateText = (summary: TestEfficiencySummary): string =>
  `${(summary.concisePassRate * 100).toFixed(1)}% (${summary.concisePassCount}/${summary.reviewed})`;

const percentText = (value: number | null): string => {
  if (value === null) return '—';
  if (Math.abs(value) < 0.0005) return '持平';
  return `${value < 0 ? '↓' : '↑'} ${Math.abs(value * 100).toFixed(0)}%`;
};

const changeTone = (value: number | null, lowerIsBetter: boolean): string => {
  if (value === null || Math.abs(value) < 0.0005) {
    return 'border-border bg-muted/50 text-muted-foreground';
  }
  const better = lowerIsBetter ? value < 0 : value > 0;
  return better
    ? 'border-status-pass/25 bg-status-pass/10 text-status-pass'
    : 'border-status-fail/25 bg-status-fail/10 text-status-fail';
};

const OutcomeRate = ({
  rows,
  side,
}: {
  rows: TestCompareRow[];
  side: 'left' | 'right';
}): { rate: number | null; pass: number; decided: number } => {
  let pass = 0;
  let decided = 0;
  for (const row of rows) {
    const verdict = row[side]?.finalVerdict;
    if (verdict === 'pass') {
      pass += 1;
      decided += 1;
    } else if (verdict === 'fail') {
      decided += 1;
    }
  }
  return { rate: decided > 0 ? pass / decided : null, pass, decided };
};

const statisticText = (value: { rate: number | null; pass: number; decided: number }): string =>
  value.rate === null ? '—' : `${(value.rate * 100).toFixed(1)}% (${value.pass}/${value.decided})`;

export const CompareOutcomeCard = ({ rows }: { rows: TestCompareRow[] }) => {
  const left = OutcomeRate({ rows, side: 'left' });
  const right = OutcomeRate({ rows, side: 'right' });
  const delta =
    left.rate === null || right.rate === null ? null : right.rate - left.rate;
  return (
    <section className="rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap items-center gap-2">
        <CheckCircle2 className="h-4 w-4 text-muted-foreground" aria-hidden />
        <h2 className="text-[13px] font-medium">同口径通过率变化</h2>
        <span className="text-[10px] text-muted-foreground">pass / (pass + fail)</span>
        <span
          className={`ml-auto rounded-full border px-2 py-0.5 text-[10px] ${
            changeTone(delta, false)
          }`}
        >
          {delta === null ? '—' : `${delta >= 0 ? '+' : ''}${(delta * 100).toFixed(1)}pp`}
        </span>
      </div>
      <div className="mt-2 flex flex-wrap items-baseline gap-2">
        <strong className="tnum text-[20px] leading-none">{statisticText(left)}</strong>
        <span className="text-[12px] text-muted-foreground">→</span>
        <strong className="tnum text-[20px] leading-none">{statisticText(right)}</strong>
      </div>
      <p className="mt-1 text-[11px] text-muted-foreground">
        仅统计有最终判定的同 seq 用例；效率指标不参与该口径。
      </p>
    </section>
  );
};

const EfficiencyRow = ({
  label,
  before,
  after,
  change,
  changeValue,
  lowerIsBetter,
}: {
  label: string;
  before: string;
  after: string;
  change: string;
  changeValue: number;
  lowerIsBetter: boolean;
}) => {
  return (
    <div className="grid grid-cols-[76px_minmax(0,1fr)_auto] items-baseline gap-2 border-t border-border/50 py-1.5 text-[11px] first:border-t-0 first:pt-0">
      <span className="text-muted-foreground">{label}</span>
      <span className="tnum min-w-0 break-words text-foreground/75">
        {before} → {after}
      </span>
      <span
        className={`shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] ${changeTone(
          changeValue,
          lowerIsBetter,
        )}`}
      >
        {change}
      </span>
    </div>
  );
};

export const EfficiencyCompareCard = ({
  efficiency,
}: {
  efficiency: TestEfficiencyComparison | null | undefined;
}) => {
  if (!efficiency) {
    return (
      <section className="rounded-lg border border-border bg-card p-4">
        <div className="flex items-center gap-2">
          <Timer className="h-4 w-4 text-muted-foreground" aria-hidden />
          <h2 className="text-[13px] font-medium">提速与精简对比</h2>
        </div>
        <p className="mt-2 text-[11px] text-muted-foreground">
          两个批次暂无可对比的运行样本。
        </p>
      </section>
    );
  }
  const changeValue = (value: number | null): number => value ?? 0;
  const rateChange = (value: number): string =>
    value === 0
      ? '持平'
      : `${value > 0 ? '↑' : '↓'} ${Math.abs(value * 100).toFixed(1)}pp`;
  const bloatChange = efficiency.bloatCountDelta;

  return (
    <section className="rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Timer className="h-4 w-4 text-muted-foreground" aria-hidden />
        <h2 className="text-[13px] font-medium">提速与精简对比</h2>
        <span className="text-[10px] text-muted-foreground">
          基准批 → 对比批
        </span>
      </div>
      <p className="mt-1 text-[10px] text-muted-foreground">
        纯规则派生 · 不改变原有通过率与判定
      </p>
      <div className="mt-2">
        <EfficiencyRow
          label="中位耗时"
          before={formatEfficiencySeconds(efficiency.baseline.medianDurationMs)}
          after={formatEfficiencySeconds(efficiency.current.medianDurationMs)}
          change={percentText(efficiency.medianDurationPct)}
          changeValue={changeValue(efficiency.medianDurationPct)}
          lowerIsBetter
        />
        <EfficiencyRow
          label="P90 耗时"
          before={formatEfficiencySeconds(efficiency.baseline.p90DurationMs)}
          after={formatEfficiencySeconds(efficiency.current.p90DurationMs)}
          change={percentText(efficiency.p90DurationPct)}
          changeValue={changeValue(efficiency.p90DurationPct)}
          lowerIsBetter
        />
        <EfficiencyRow
          label="平均字数"
          before={`${efficiency.baseline.avgCharCount} 字`}
          after={`${efficiency.current.avgCharCount} 字`}
          change={percentText(efficiency.avgCharPct)}
          changeValue={changeValue(efficiency.avgCharPct)}
          lowerIsBetter
        />
        <EfficiencyRow
          label="速度达标率"
          before={rateText(efficiency.baseline)}
          after={rateText(efficiency.current)}
          change={rateChange(efficiency.speedPassRateDelta)}
          changeValue={efficiency.speedPassRateDelta}
          lowerIsBetter={false}
        />
        <EfficiencyRow
          label="精简达标率"
          before={conciseRateText(efficiency.baseline)}
          after={conciseRateText(efficiency.current)}
          change={rateChange(efficiency.concisePassRateDelta)}
          changeValue={efficiency.concisePassRateDelta}
          lowerIsBetter={false}
        />
        <EfficiencyRow
          label="冗余菜单条数"
          before={`${efficiency.baseline.bloatCount} 条`}
          after={`${efficiency.current.bloatCount} 条`}
          change={
            bloatChange === 0
              ? '持平'
              : `${bloatChange < 0 ? '↓' : '↑'} ${Math.abs(bloatChange)} 条`
          }
          changeValue={bloatChange}
          lowerIsBetter
        />
      </div>
    </section>
  );
};
