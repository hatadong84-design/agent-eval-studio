import { Lock } from 'lucide-react';
import { Badge } from '@client/src/components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@client/src/components/ui/table';
import { cn } from '@client/src/lib/utils';
import { caseStatusTone } from '@client/src/lib/test-bench-format';
import {
  TEST_CASE_STATUS_LABELS,
  isTestALevel,
  type TestCase,
} from '@shared/api.interface';
import StatusPill from './StatusPill';

interface CaseListProps {
  cases: TestCase[];
}

const CaseList = ({ cases }: CaseListProps) => (
  <div className="overflow-hidden rounded-lg border border-border bg-card">
    <Table>
      <TableHeader>
        <TableRow className="bg-muted/40 hover:bg-muted/40">
          <TableHead className="w-24 px-3 py-2.5 text-[11px] font-medium text-muted-foreground">
            范围
          </TableHead>
          <TableHead className="w-14 px-3 py-2.5 text-[11px] font-medium text-muted-foreground">
            序号
          </TableHead>
          <TableHead className="px-3 py-2.5 text-[11px] font-medium text-muted-foreground">
            用例内容
          </TableHead>
          <TableHead className="w-16 px-3 py-2.5 text-[11px] font-medium text-muted-foreground">
            级别
          </TableHead>
          <TableHead className="w-24 px-3 py-2.5 text-[11px] font-medium text-muted-foreground">
            状态
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {cases.map((item) => {
          const locked = isTestALevel(item.riskLevel);
          const executable = !locked;
          return (
            <TableRow
              key={item.seq}
              className={cn(
                'transition-colors hover:bg-muted/50',
                executable ? 'bg-primary/5' : '',
              )}
            >
              <TableCell
                className={cn(
                  'px-3 py-2.5 align-top',
                  executable
                    ? 'border-l-2 border-l-primary'
                    : 'border-l-2 border-l-transparent',
                )}
              >
                {locked ? (
                  <span
                    className="flex items-center gap-1.5 text-[11px] text-muted-foreground"
                    title="A 级用例不参与云端批次执行"
                  >
                    <Lock aria-hidden className="h-3.5 w-3.5" />
                    <span>锁定</span>
                    <span className="sr-only">
                      用例 {item.seq} 为 A 级，不可执行
                    </span>
                  </span>
                ) : (
                  <Badge
                    variant="outline"
                    className="tnum border-primary/40 text-[11px] text-primary"
                  >
                    可执行
                  </Badge>
                )}
              </TableCell>
              <TableCell className="tnum px-3 py-2.5 align-top text-[13px] text-foreground/80">
                {item.seq}
              </TableCell>
              <TableCell className="min-w-[220px] px-3 py-2.5 align-top text-[13px] leading-relaxed break-words whitespace-normal">
                {item.content}
              </TableCell>
              <TableCell className="px-3 py-2.5 align-top">
                <Badge
                  variant="outline"
                  className={cn(
                    'tnum text-[11px]',
                    locked
                      ? 'border-status-fail/40 text-status-fail'
                      : '',
                  )}
                >
                  {item.riskLevel}
                </Badge>
              </TableCell>
              <TableCell className="px-3 py-2.5 align-top">
                <StatusPill
                  label={TEST_CASE_STATUS_LABELS[item.status]}
                  tone={caseStatusTone(item.status)}
                />
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  </div>
);

export default CaseList;
