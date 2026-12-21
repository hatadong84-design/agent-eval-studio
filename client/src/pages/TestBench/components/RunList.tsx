import { Link } from 'react-router-dom';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@client/src/components/ui/table';
import {
  formatDuration,
  runStatusTone,
  summarizeAnswer,
  verdictTone,
} from '@client/src/lib/test-bench-format';
import {
  TEST_RUN_STATUS_LABELS,
  TEST_VERDICT_LABELS,
  type TestRunSummary,
} from '@shared/api.interface';
import StatusPill from './StatusPill';

interface RunListProps {
  runs: TestRunSummary[];
}

const RunList = ({ runs }: RunListProps) => {
  if (runs.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-border bg-card px-5 py-8 text-center">
        <p className="text-[13px] text-muted-foreground">这个批次还没有产生运行记录</p>
        <p className="mt-1 text-[12px] text-muted-foreground/80">
          每条用例执行完会立即出现在这里，可点进去看回答与截图。
        </p>
      </div>
    );
  }

  return (
    <div className="overflow-hidden rounded-lg border border-border bg-card">
      <Table>
        <TableHeader>
          <TableRow className="bg-muted/40 hover:bg-muted/40">
            <TableHead className="w-14 px-3 py-2.5 text-[11px] font-medium text-muted-foreground">
              序号
            </TableHead>
            <TableHead className="px-3 py-2.5 text-[11px] font-medium text-muted-foreground">
              用例
            </TableHead>
            <TableHead className="w-20 px-3 py-2.5 text-[11px] font-medium text-muted-foreground">
              状态
            </TableHead>
            <TableHead className="w-24 px-3 py-2.5 text-[11px] font-medium text-muted-foreground">
              判定
            </TableHead>
            <TableHead className="w-20 px-3 py-2.5 text-[11px] font-medium text-muted-foreground">
              耗时
            </TableHead>
            <TableHead className="min-w-[200px] px-3 py-2.5 text-[11px] font-medium text-muted-foreground">
              answer 摘要
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {runs.map((run) => (
            <TableRow key={run.id} className="transition-colors hover:bg-muted/50">
              <TableCell className="tnum px-3 py-2.5 align-top text-[13px] text-foreground/80">
                <Link
                  to={`/test-runs/${run.id}`}
                  aria-label={`查看用例 ${run.seq} 的运行结果`}
                  className="hover:text-primary"
                >
                  {run.seq}
                </Link>
              </TableCell>
              <TableCell className="min-w-[200px] px-3 py-2.5 align-top text-[13px] leading-relaxed whitespace-normal">
                <Link
                  to={`/test-runs/${run.id}`}
                  className="block break-words hover:text-primary"
                >
                  {run.content}
                </Link>
              </TableCell>
              <TableCell className="px-3 py-2.5 align-top">
                <StatusPill
                  label={TEST_RUN_STATUS_LABELS[run.status]}
                  tone={runStatusTone(run.status)}
                />
              </TableCell>
              <TableCell className="px-3 py-2.5 align-top">
                {run.judgment ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <StatusPill
                      label={TEST_VERDICT_LABELS[run.judgment.finalVerdict]}
                      tone={verdictTone(run.judgment.finalVerdict)}
                    />
                    {run.judgment.manualVerdict ? (
                      <span className="rounded-full border border-primary/30 bg-primary/5 px-1.5 py-0.5 text-[10px] text-primary">
                        人工
                      </span>
                    ) : null}
                  </div>
                ) : (
                  <span className="text-[12px] text-muted-foreground">未判定</span>
                )}
              </TableCell>
              <TableCell className="tnum px-3 py-2.5 align-top text-[12px] text-muted-foreground">
                {run.durationMs > 0 || run.answerMs > 0
                  ? formatDuration(run.durationMs || run.answerMs)
                  : '—'}
              </TableCell>
              <TableCell className="min-w-[240px] px-3 py-2.5 align-top text-[12px] leading-relaxed break-words whitespace-normal text-muted-foreground">
                {summarizeAnswer(run.answer, 90)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
};

export default RunList;
