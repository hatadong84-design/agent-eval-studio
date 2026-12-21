import type { TestRunEfficiency } from '@shared/api.interface';
import {
  EFFICIENCY_BLOAT_FLAG_LABELS,
  EFFICIENCY_LIMITS,
  formatEfficiencySeconds,
} from '@shared/efficiency-metrics';

interface EfficiencyDetailBarProps {
  efficiency: TestRunEfficiency;
}

const EfficiencyDetailBar = ({ efficiency }: EfficiencyDetailBarProps) => {
  const limits = EFFICIENCY_LIMITS[efficiency.tier];
  const tierLabel = efficiency.tier === 'simple' ? '简单' : '复杂';
  const badges: string[] = [];
  if (!efficiency.speedOk) badges.push('偏慢');
  if (!efficiency.conciseOk) badges.push('偏长');
  for (const flag of efficiency.bloatFlags) {
    badges.push(EFFICIENCY_BLOAT_FLAG_LABELS[flag]);
  }

  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 rounded-md border border-[#e2e8f0] bg-[#f8fafc] px-3 py-2 text-[12px] leading-[1.5]">
      <strong className="shrink-0 text-[12px] font-semibold text-foreground/85">
        效率与篇幅
      </strong>
      <span className="tnum break-words text-muted-foreground">
        耗时 {formatEfficiencySeconds(efficiency.durationMs)}（{tierLabel}≤
        {limits.durationMs / 1000}s）
      </span>
      <span className="tnum break-words text-muted-foreground">
        字数 {efficiency.charCount} 字（≤{limits.charCount}）
      </span>
      {efficiency.hasTrace ? (
        <span className="tnum break-words text-muted-foreground">
          工具调用 {efficiency.toolCallCount} 次
        </span>
      ) : null}
      {badges.length === 0 ? (
        <span className="font-medium text-status-pass">全部达标</span>
      ) : (
        <span className="flex flex-wrap items-center gap-1.5">
          {badges.map((badge) => (
            <span
              key={badge}
              className="rounded-full border border-status-running/30 bg-status-running/10 px-2 py-[1px] text-[10px] leading-[1.5] text-status-running"
            >
              {badge}
            </span>
          ))}
        </span>
      )}
    </div>
  );
};

export default EfficiencyDetailBar;
