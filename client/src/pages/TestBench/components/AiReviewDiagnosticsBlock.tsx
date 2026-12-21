import { useState } from 'react';
import { Activity } from 'lucide-react';
import { Button } from '@client/src/components/ui/button';
import { cn } from '@client/src/lib/utils';
import {
  TEST_TRACE_EVIDENCE_LABELS,
  type TestRunTrace,
} from '@shared/api.interface';
import type {
  PipelineLayerKey,
  PipelineTone,
  RunPipelineHealth,
} from '@shared/pipeline-diagnostics';
import TracePanel from './TracePanel';

interface AiReviewDiagnosticsBlockProps {
  health: RunPipelineHealth;
  trace?: TestRunTrace | null;
  onUpgrade?: () => void;
  upgrading?: boolean;
}

const DOT_TONE: Record<PipelineTone, string> = {
  pass: 'bg-status-pass',
  warn: 'bg-status-running',
  risk: 'bg-status-fail',
  info: 'bg-primary',
  muted: 'bg-muted-foreground/50',
};

const NODE_TONE: Record<PipelineTone, string> = {
  pass: 'border-border/70 bg-background/60',
  warn: 'border-status-running/40 bg-status-running/5',
  risk: 'border-status-fail/40 bg-status-fail/5',
  info: 'border-primary/25 bg-primary/5',
  muted: 'border-border/70 bg-background/40',
};

const STATUS_TONE: Record<PipelineTone, string> = {
  pass: 'text-status-pass',
  warn: 'text-status-running',
  risk: 'text-status-fail',
  info: 'text-primary',
  muted: 'text-muted-foreground',
};

const headlineClass = (
  status: RunPipelineHealth['overallStatus'],
): string => {
  if (status === 'healthy') {
    return 'border-status-pass/25 bg-status-pass/10 text-status-pass';
  }
  if (status === 'legacy') {
    return 'border-border bg-muted text-muted-foreground';
  }
  return 'border-primary/30 bg-primary/5 text-primary';
};

const headlineText = (health: RunPipelineHealth): string => {
  if (health.overallStatus === 'healthy') return '全链路正常';
  if (health.overallStatus === 'legacy') return '旧版复核 · 缺具体明细';
  return health.headline;
};

const AiReviewDiagnosticsBlock = ({
  health,
  trace,
  onUpgrade,
  upgrading = false,
}: AiReviewDiagnosticsBlockProps) => {
  const [selected, setSelected] = useState<PipelineLayerKey | null>(null);
  const traceCount = trace
    ? (trace.toolCalls?.length ?? 0) +
      (trace.retrievalQueries?.length ?? 0) +
      (trace.retrievalContexts?.length ?? 0)
    : 0;

  const toggleLayer = (key: PipelineLayerKey, issue: boolean): void => {
    if (!issue) return;
    setSelected((prev) => (prev === key ? null : key));
  };

  return (
    <div className="mt-2 space-y-2.5 rounded-md border border-border/70 bg-muted/15 px-3 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 text-[12px] font-medium text-foreground/85">
            <Activity className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
            智能体全链路体检
          </span>
          <span
            className={cn(
              'inline-flex min-w-0 items-center rounded-full border px-2 py-[2px] text-[10px]',
              headlineClass(health.overallStatus),
            )}
            title={headlineText(health)}
          >
            {headlineText(health)}
          </span>
        </div>
        <span className="inline-flex shrink-0 items-center rounded-full border border-border bg-card px-2 py-[2px] text-[10px] text-muted-foreground">
          {TEST_TRACE_EVIDENCE_LABELS[health.evidence]}
        </span>
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)_16px_minmax(0,1fr)_16px_minmax(0,1fr)_16px_minmax(0,1fr)] gap-1 max-[660px]:grid-cols-2">
        {health.layers.map((node, index) => (
          <div key={node.key} className="contents">
            {index > 0 ? (
              <span
                className="flex items-center justify-center text-[10px] leading-none text-muted-foreground max-[660px]:hidden"
                aria-hidden
              >
                →
              </span>
            ) : null}
            <button
              type="button"
              aria-pressed={node.issue ? selected === node.key : false}
              aria-label={`${node.label}：${node.status}`}
              title={node.issue ? `${node.metric} · 点击查看整改建议` : node.metric}
              onClick={() => toggleLayer(node.key, node.issue)}
              className={cn(
                'flex min-w-0 flex-col items-start gap-1 rounded-md border px-2 py-1.5 text-left transition-colors',
                NODE_TONE[node.tone],
                node.issue ? 'cursor-pointer hover:border-primary/50' : 'cursor-default',
                node.issue && selected === node.key
                  ? 'border-primary ring-1 ring-inset ring-primary/60'
                  : undefined,
              )}
            >
              <span className="flex w-full min-w-0 items-center gap-1">
                <span className="tnum grid h-4 w-4 shrink-0 place-items-center rounded-full border border-border bg-card text-[9px] leading-none text-muted-foreground">
                  {node.index}
                </span>
                <span className="min-w-0 break-words text-[10px] leading-tight text-foreground/75">
                  {node.label}
                </span>
              </span>
              <span className="flex w-full min-w-0 items-center gap-1">
                <span
                  className={cn(
                    'h-1.5 w-1.5 shrink-0 rounded-full',
                    DOT_TONE[node.tone],
                  )}
                  aria-hidden
                />
                <span
                  className={cn(
                    'min-w-0 break-words text-[11px] leading-tight font-medium',
                    STATUS_TONE[node.tone],
                  )}
                >
                  {node.status}
                </span>
              </span>
              <span className="tnum block w-full min-w-0 break-words text-[10px] leading-tight text-muted-foreground">
                {node.metric}
              </span>
            </button>
          </div>
        ))}
      </div>

      {health.legacyUpgradeRequired ? (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/60 px-2.5 py-2">
          <span className="min-w-0 flex-1 text-[11px] leading-relaxed text-muted-foreground">
            这条是旧版复核记录，缺少四层归因明细；重新复核后可获得全链路体检结果。
          </span>
          {onUpgrade ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-ai-section-type="button"
              onClick={onUpgrade}
              disabled={upgrading}
            >
              {upgrading ? '复核中…' : '重新复核升级'}
            </Button>
          ) : null}
        </div>
      ) : null}

      {health.actions.length > 0 ? (
        <div className="space-y-1.5">
          {health.actions.map((action) => (
            <div
              key={action.key}
              className={cn(
                'space-y-1.5 rounded-md border bg-background/60 px-2.5 py-2',
                selected === action.layer
                  ? 'border-primary ring-1 ring-inset ring-primary/30'
                  : 'border-border/70',
              )}
            >
              <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
                <span className="min-w-0 break-words text-[11px] font-medium text-foreground/85">
                  {action.title}
                </span>
                <span className="inline-flex shrink-0 items-center rounded-full border border-border bg-card px-2 py-[2px] text-[10px] text-muted-foreground">
                  归属：{action.teamDisplayLabel || action.teamActionLabel || action.teamLabel}
                </span>
              </div>
              <div>
                <p className="text-[10px] text-muted-foreground">根因实证</p>
                <p className="text-[11px] leading-relaxed break-words text-foreground/75">
                  {action.evidence || '—'}
                </p>
              </div>
              <div className="rounded-[7px] border border-[#bbf7d0] bg-[#f0fdf4] px-2.5 py-[7px]">
                <p className="text-[10px] text-muted-foreground">优化建议</p>
                <p className="text-[11px] leading-relaxed break-words text-foreground/80">
                  {action.suggestion || '—'}
                </p>
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {trace && traceCount > 0 ? (
        <TracePanel trace={trace} showEvidence={false} className="mt-1" />
      ) : null}
    </div>
  );
};

export default AiReviewDiagnosticsBlock;
