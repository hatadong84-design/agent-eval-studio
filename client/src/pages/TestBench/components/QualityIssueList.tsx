import { Button } from '@client/src/components/ui/button';
import {
  AI_REVIEW_CAUSE_GROUP_LABELS,
  AI_REVIEW_SUB_CAUSE_LABELS,
  resolveAiReviewCause,
  type AiReviewDiagnostics,
  type TestRunTrace,
} from '@shared/api.interface';
import type { EfficiencyIssue } from '@shared/efficiency-metrics';

interface QualityIssueListProps {
  diagnostics: AiReviewDiagnostics;
  efficiencyIssues: EfficiencyIssue[];
  trace?: TestRunTrace | null;
  legacyIncomplete: boolean;
  onUpgrade?: () => void;
  upgrading?: boolean;
}

const QualityIssueList = ({
  diagnostics,
  efficiencyIssues,
  trace,
  legacyIncomplete,
  onUpgrade,
  upgrading = false,
}: QualityIssueListProps) => {
  const cause = resolveAiReviewCause(diagnostics);
  const showContentIssue = cause.causeGroup !== 'none' && !legacyIncomplete;
  const evidence = diagnostics.evidence ?? trace?.evidence ?? 'blackbox';
  const subLabel = cause.subCause
    ? AI_REVIEW_SUB_CAUSE_LABELS[cause.subCause]
    : evidence === 'trace'
      ? '旧版归因'
      : '历史黑盒';
  const causeLabel = `${AI_REVIEW_CAUSE_GROUP_LABELS[cause.causeGroup]} · ${subLabel}`;
  const shortcomings = diagnostics.shortcomings.filter(
    (item) => item.trim().length > 0,
  );
  const problemParts: string[] = [];
  if (shortcomings.length > 0) {
    problemParts.push(`具体不足：${shortcomings.join('；')}`);
  }
  if (diagnostics.basis) {
    problemParts.push(`依据：${diagnostics.basis}`);
  }
  const problem = problemParts.join('；') || '暂无具体不足说明';
  const suggestion = diagnostics.suggestion || '暂无明确优化建议';

  const hasIssues =
    legacyIncomplete || showContentIssue || efficiencyIssues.length > 0;
  if (!hasIssues) return null;

  return (
    <div className="mt-2 space-y-2">
      {legacyIncomplete ? (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-border/70 bg-muted/25 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
          <span className="min-w-0 flex-1 break-words">
            该条为旧版复核结果，尚未生成具体环节定位与优化建议
          </span>
          {onUpgrade ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-ai-section-type="button"
              className="h-7 shrink-0 px-2 text-[11px]"
              onClick={onUpgrade}
              disabled={upgrading}
            >
              {upgrading ? '重新复核中…' : '重新复核升级'}
            </Button>
          ) : null}
        </div>
      ) : null}

      {showContentIssue ? (
        <div className="rounded-md border border-border/60 bg-background/55 px-3 py-2 text-[11px] leading-relaxed">
          <p className="break-words font-medium text-foreground/85">
            {causeLabel}
          </p>
          <p className="mt-1 break-words text-muted-foreground">{problem}</p>
          <p className="mt-1 border-l-2 border-primary/50 pl-2 break-words text-foreground/75">
            {suggestion}
          </p>
        </div>
      ) : null}

      {efficiencyIssues.map((issue) => (
        <div
          key={issue.subCause}
          className="rounded-md border border-border/60 bg-background/55 px-3 py-2 text-[11px] leading-relaxed"
        >
          <p className="break-words font-medium text-foreground/85">
            {issue.label}
          </p>
          <p className="mt-1 break-words text-muted-foreground">
            {issue.evidence}
          </p>
          <p className="mt-1 border-l-2 border-primary/50 pl-2 break-words text-foreground/75">
            {issue.suggestion}
          </p>
        </div>
      ))}
    </div>
  );
};

export default QualityIssueList;
