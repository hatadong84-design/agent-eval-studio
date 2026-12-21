import {
  EFFICIENCY_BLOAT_FLAG_LABELS,
  formatEfficiencySeconds,
  type TestRunEfficiency,
} from '@shared/api.interface';

interface EfficiencyInlineProps {
  efficiency: TestRunEfficiency;
}

const EfficiencyInline = ({ efficiency }: EfficiencyInlineProps) => {
  const warnings: string[] = [];
  if (!efficiency.speedOk) warnings.push('偏慢');
  if (!efficiency.conciseOk) warnings.push('偏长');
  const flags = efficiency.bloatFlags
    .map((flag) => EFFICIENCY_BLOAT_FLAG_LABELS[flag])
    .join('、');
  const hasIssue = warnings.length > 0 || flags.length > 0;
  return (
    <span
      className={`tnum text-[11px] ${
        hasIssue ? 'text-status-running' : 'text-muted-foreground'
      }`}
      title={`${efficiency.tier === 'simple' ? '简单查询' : '复杂场景'} · 耗时 ${formatEfficiencySeconds(
        efficiency.durationMs,
      )} · ${efficiency.charCount} 字`}
    >
      耗时 {formatEfficiencySeconds(efficiency.durationMs)}
      {efficiency.speedOk ? '' : '（偏慢）'} · {efficiency.charCount} 字
      {efficiency.conciseOk ? '' : '（偏长）'}
      {flags ? ` · 含${flags}` : ''}
    </span>
  );
};

export default EfficiencyInline;
