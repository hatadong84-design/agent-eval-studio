import { Timer } from 'lucide-react';
import type { TestEfficiencySummary } from '@shared/api.interface';
import { formatEfficiencySeconds } from '@shared/efficiency-metrics';

interface EfficiencySummaryBarProps {
  efficiency: TestEfficiencySummary | null;
}

const seqLabel = (seqs: number[]): string => {
  if (seqs.length === 0) return '未命中';
  const shown = seqs.slice(0, 8).map((seq) => `Q${seq}`).join('、');
  return seqs.length > 8 ? `${shown} 等 ${seqs.length} 题` : shown;
};

const EfficiencySummaryBar = ({
  efficiency,
}: EfficiencySummaryBarProps) => {
  if (!efficiency) return null;
  const zeroBloat = efficiency.bloatCount === 0;
  return (
    <div className="border-t border-border/60 pt-2.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="flex items-center gap-1.5 text-[11px] font-medium text-foreground/80">
          <Timer className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
          响应效率与精简度
        </p>
        <span className="text-[10px] text-muted-foreground">
          纯规则派生 · 不影响对错判定
        </span>
      </div>
      <div className="mt-1.5 grid grid-cols-2 gap-2 min-[961px]:grid-cols-4">
        <div className="min-w-0 rounded-md border border-border/60 bg-background/60 px-2.5 py-1.5">
          <span className="block text-[10px] text-muted-foreground">中位耗时</span>
          <strong className="tnum mt-0.5 block text-[15px] leading-tight">
            {formatEfficiencySeconds(efficiency.medianDurationMs)}
          </strong>
          <em className="mt-0.5 block text-[10px] break-words text-muted-foreground not-italic">
            P90 {formatEfficiencySeconds(efficiency.p90DurationMs)} · 达标{' '}
            {efficiency.speedPassCount}/{efficiency.reviewed}
          </em>
        </div>
        <div className="min-w-0 rounded-md border border-border/60 bg-background/60 px-2.5 py-1.5">
          <span className="block text-[10px] text-muted-foreground">平均字数</span>
          <strong className="tnum mt-0.5 block text-[15px] leading-tight">
            {efficiency.avgCharCount} 字
          </strong>
          <em className="mt-0.5 block text-[10px] break-words text-muted-foreground not-italic">
            中位数 {efficiency.medianCharCount} 字 · 精简{' '}
            {efficiency.concisePassCount}/{efficiency.reviewed}
          </em>
        </div>
        <div className="min-w-0 rounded-md border border-border/60 bg-background/60 px-2.5 py-1.5">
          <span className="block text-[10px] text-muted-foreground">
            冗余菜单/唠叨
          </span>
          <strong
            className={`tnum mt-0.5 block text-[15px] leading-tight ${
              zeroBloat ? 'text-status-pass' : 'text-status-running'
            }`}
          >
            {efficiency.bloatCount} 条
          </strong>
          <em className="mt-0.5 block text-[10px] break-words text-muted-foreground not-italic">
            {seqLabel(efficiency.bloatSeqs)}
          </em>
        </div>
        <div className="min-w-0 rounded-md border border-border/60 bg-background/60 px-2.5 py-1.5">
          <span className="block text-[10px] text-muted-foreground">
            平均工具调用
          </span>
          <strong className="tnum mt-0.5 block text-[15px] leading-tight">
            {efficiency.avgToolCalls === null
              ? '—'
              : efficiency.avgToolCalls.toFixed(1)}
          </strong>
          <em className="mt-0.5 block text-[10px] break-words text-muted-foreground not-italic">
            {efficiency.traceRunCount > 0
              ? `基于 ${efficiency.traceRunCount} 条 Trace`
              : '无 Trace'}
          </em>
        </div>
      </div>
    </div>
  );
};

export default EfficiencySummaryBar;
