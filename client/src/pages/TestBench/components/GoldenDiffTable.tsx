import {
  GOLDEN_SPLIT_LABELS,
  GOLDEN_TRUTH_VERDICT_LABELS,
  TEST_VERDICT_LABELS,
  type GoldenDiffRow,
} from '@shared/api.interface';

interface GoldenDiffTableProps {
  rows: GoldenDiffRow[];
  fixed: number;
  broken: number;
  holdoutRegression: boolean;
}

const changeLabel = (change: GoldenDiffRow['change']): string => {
  if (change === 'fixed') return '修复';
  if (change === 'broken') return '破坏';
  if (change === 'changed') return '变化';
  return '不变';
};

const verdictLabel = (
  verdict: GoldenDiffRow['baselineVerdict'],
): string =>
  verdict === 'error'
    ? '调用异常'
    : verdict
      ? TEST_VERDICT_LABELS[verdict]
      : '—';

const changeClass = (change: GoldenDiffRow['change']): string => {
  if (change === 'fixed') return 'text-status-pass';
  if (change === 'broken') return 'text-status-fail';
  if (change === 'changed') return 'text-status-running';
  return 'text-muted-foreground';
};

const GoldenDiffTable = ({
  rows,
  fixed,
  broken,
  holdoutRegression,
}: GoldenDiffTableProps) => (
  <section className="space-y-3 rounded-lg border border-border bg-card p-5">
    <div className="flex flex-wrap items-end justify-between gap-2">
      <div>
        <h2 className="font-display text-[16px] font-semibold">v1 / v2 对照</h2>
        <p className="mt-1 text-[11px] text-muted-foreground">
          修复 {fixed} 条 · 破坏 {broken} 条 · 冻结集
          {holdoutRegression ? '退化' : '未退化'}
        </p>
      </div>
      <span className="text-[10px] text-muted-foreground">
        仅在真值已定时显示逐条差异
      </span>
    </div>
    {rows.length === 0 ? (
      <p className="rounded-md border border-dashed border-border px-3 py-5 text-center text-[12px] text-muted-foreground">
        选择两个评测批次后显示逐条 diff。
      </p>
    ) : (
      <div className="overflow-x-auto">
        <table className="w-full min-w-[860px] border-collapse text-left text-[11px]">
          <thead>
            <tr className="border-b border-border bg-muted/40 text-[10px] text-muted-foreground">
              <th className="px-2 py-2 font-medium">编号</th>
              <th className="px-2 py-2 font-medium">真值</th>
              <th className="px-2 py-2 font-medium">基线</th>
              <th className="px-2 py-2 font-medium">候选</th>
              <th className="px-2 py-2 font-medium">变化</th>
              <th className="px-2 py-2 font-medium">问题</th>
              <th className="px-2 py-2 font-medium">候选理由</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.seq} className="border-b border-border/60 last:border-0">
                <td className="tnum px-2 py-2">Q{row.seq}</td>
                <td className="px-2 py-2">
                  {GOLDEN_TRUTH_VERDICT_LABELS[row.truthVerdict]}
                </td>
                <td className="px-2 py-2 text-muted-foreground">
                  {verdictLabel(row.baselineVerdict)}
                </td>
                <td className="px-2 py-2">
                  {verdictLabel(row.compareVerdict)}
                </td>
                <td className={`px-2 py-2 font-medium ${changeClass(row.change)}`}>
                  {changeLabel(row.change)}
                </td>
                <td className="max-w-[280px] px-2 py-2 text-muted-foreground">
                  <span className="line-clamp-2">{row.question}</span>
                </td>
                <td className="max-w-[260px] px-2 py-2 text-muted-foreground">
                  <span className="line-clamp-2">{row.compareReason || '—'}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )}
    <p className="text-[10px] text-muted-foreground">
      冻结集（{GOLDEN_SPLIT_LABELS.holdout}）不参与 Prompt 调参；仅用于最终不退化判断。
    </p>
  </section>
);

export default GoldenDiffTable;
