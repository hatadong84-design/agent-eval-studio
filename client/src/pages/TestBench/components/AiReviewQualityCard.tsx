import { useMemo, useState } from 'react';
import { Activity } from 'lucide-react';
import { cn } from '@client/src/lib/utils';
import {
  PIPELINE_TEAMS,
  PIPELINE_TEAM_LABELS,
  type BatchPipelineHealth,
  type BatchPipelineLayerSummary,
  type PipelinePriority,
  type PipelineTeam,
  type PipelineTone,
} from '@shared/pipeline-diagnostics';

interface AiReviewQualityCardProps {
  pipelineHealth: BatchPipelineHealth | null;
}

type TeamFilter = PipelineTeam | 'all';

const BAR_TONE: Record<PipelineTone, string> = {
  pass: 'bg-status-pass',
  warn: 'bg-status-running',
  risk: 'bg-status-fail',
  info: 'bg-primary',
  muted: 'bg-muted-foreground/60',
};

const CARD_TONE: Record<PipelineTone, string> = {
  pass: 'border-border/60',
  warn: 'border-status-running/35 bg-status-running/5',
  risk: 'border-status-fail/35 bg-status-fail/5',
  info: 'border-primary/25 bg-primary/5',
  muted: 'border-border/60',
};

const PRIORITY_TONE: Record<PipelinePriority, string> = {
  P0: 'border-status-fail/40 bg-status-fail/10 text-status-fail',
  P1: 'border-status-running/40 bg-status-running/10 text-status-running',
  P2: 'border-border bg-muted text-muted-foreground',
};

const seqLabel = (seqs: number[]): string => {
  if (seqs.length === 0) return '—';
  const shown = seqs.slice(0, 8).map((seq) => `Q${seq}`).join('、');
  return seqs.length > 8 ? `${shown} 等 ${seqs.length} 题` : shown;
};

const LayerCard = ({ layer }: { layer: BatchPipelineLayerSummary }) => {
  const ratio = Number.isFinite(layer.healthyRatio)
    ? Math.min(1, Math.max(0, layer.healthyRatio))
    : 0;
  const percent = Math.round(ratio * 100);
  return (
    <div className={cn('rounded-md border px-2.5 py-2', CARD_TONE[layer.tone])}>
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="tnum grid h-4 w-4 shrink-0 place-items-center rounded-full border border-border bg-card text-[9px] leading-none text-muted-foreground">
          {layer.index}
        </span>
        <span className="min-w-0 break-words text-[10px] leading-tight text-foreground/75">
          {layer.label}
        </span>
      </div>
      <p className="tnum mt-1.5 flex min-w-0 items-baseline gap-1 leading-none">
        <span className="text-[18px] font-semibold text-foreground">
          {layer.bigNumber}
        </span>
        <span className="min-w-0 break-words text-[10px] text-muted-foreground">
          {layer.unit}
        </span>
      </p>
      <p className="mt-1 text-[10px] leading-tight break-words text-muted-foreground">
        {layer.secondary}
      </p>
      <div
        className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-border/60"
        role="progressbar"
        aria-label={`${layer.label}非异常占比`}
        aria-valuenow={percent}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div
          className={cn('h-full rounded-full', BAR_TONE[layer.tone])}
          style={{ width: `${percent}%` }}
        />
      </div>
    </div>
  );
};

const AiReviewQualityCard = ({ pipelineHealth }: AiReviewQualityCardProps) => {
  const [team, setTeam] = useState<TeamFilter>('all');
  const actions = useMemo(() => pipelineHealth?.actions ?? [], [pipelineHealth]);
  const filtered = useMemo(
    () => (team === 'all' ? actions : actions.filter((item) => item.team === team)),
    [actions, team],
  );

  if (!pipelineHealth) return null;

  return (
    <section className="space-y-3 rounded-md border border-border/70 bg-muted/15 p-3">
      <header className="flex flex-wrap items-center gap-2">
        <Activity className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
        <h3 className="text-[12px] font-medium text-foreground/85">
          智能体全链路健康度
        </h3>
        <span className="tnum text-[10px] text-muted-foreground">
          基于 {pipelineHealth.reviewed} 条执行记录
        </span>
      </header>

      <div className="grid grid-cols-2 gap-2.5 min-[960px]:grid-cols-4">
        {pipelineHealth.layers.map((layer) => (
          <LayerCard key={layer.key} layer={layer} />
        ))}
      </div>

      <div className="space-y-2 border-t border-border/60 pt-2.5">
        <p className="text-[11px] font-medium text-foreground/80">
          分团队可执行整改清单
        </p>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            aria-pressed={team === 'all'}
            onClick={() => setTeam('all')}
            className={cn(
              'inline-flex items-center rounded-full border px-2 py-[2px] text-[10px] transition-colors',
              team === 'all'
                ? 'border-primary/40 bg-primary/10 text-primary'
                : 'border-border bg-card text-muted-foreground hover:border-primary/30',
            )}
          >
            全部团队
          </button>
          {PIPELINE_TEAMS.map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={team === key}
              onClick={() => setTeam(key)}
              className={cn(
                'inline-flex items-center rounded-full border px-2 py-[2px] text-[10px] transition-colors',
                team === key
                  ? 'border-primary/40 bg-primary/10 text-primary'
                  : 'border-border bg-card text-muted-foreground hover:border-primary/30',
              )}
            >
              {PIPELINE_TEAM_LABELS[key]}
            </button>
          ))}
        </div>

        {filtered.length > 0 ? (
          <div className="grid gap-2 min-[960px]:grid-cols-2">
            {filtered.map((action) => (
              <div
                key={action.key}
                className="space-y-1.5 rounded-md border border-border/60 bg-background/60 px-2.5 py-2"
              >
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <span
                    className={cn(
                      'tnum inline-flex shrink-0 items-center rounded-full border px-1.5 py-[1px] text-[10px] font-medium',
                      PRIORITY_TONE[action.priority],
                    )}
                  >
                    {action.priority}
                  </span>
                  <span className="min-w-0 flex-1 break-words text-[11px] font-medium text-foreground/85">
                    {action.title}
                  </span>
                </div>
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-[10px] text-muted-foreground">
                  <span className="tnum">命中 {action.count} 题</span>
                  <span className="tnum min-w-0 break-words text-foreground/70">
                    {seqLabel(action.seqs)}
                  </span>
                  <span className="ml-auto inline-flex shrink-0 items-center">
                    归属：{action.teamDisplayLabel || action.teamActionLabel || action.teamLabel}
                  </span>
                </div>
                <div className="rounded-[7px] border border-[#bbf7d0] bg-[#f0fdf4] px-2.5 py-[7px]">
                  <p className="text-[11px] leading-relaxed break-words text-foreground/80">
                    {action.suggestion || '—'}
                  </p>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-[11px] text-muted-foreground">
            该团队暂无需要整改的链路异常。
          </p>
        )}

        {pipelineHealth.legacyUpgradeCount > 0 ? (
          <p className="text-[10px] leading-relaxed text-muted-foreground">
            另有 {pipelineHealth.legacyUpgradeCount} 条旧版复核记录（未采集新明细）已排除出故障统计
          </p>
        ) : null}
      </div>
    </section>
  );
};

export default AiReviewQualityCard;
