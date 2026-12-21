import { Link, useParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react';
import { Badge } from '@client/src/components/ui/badge';
import { Button } from '@client/src/components/ui/button';
import { Skeleton } from '@client/src/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@client/src/components/ui/table';
import { getApiErrorMessage } from '@client/src/lib/api-error';
import {
  batchStatusTone,
  formatTime,
  runStatusTone,
  shortId,
  summarizeAnswer,
  verdictTone,
} from '@client/src/lib/test-bench-format';
import { useTestCaseHistory } from '@client/src/hooks/use-test-bench';
import {
  TEST_BATCH_STATUS_LABELS,
  TEST_RUN_STATUS_LABELS,
  TEST_VERDICT_LABELS,
  type TestCaseHistoryItem,
} from '@shared/api.interface';
import { useState } from 'react';
import StatusPill from './components/StatusPill';

const CaseHistoryPage = () => {
  const { seq } = useParams<{ seq: string }>();
  const seqNumber = Number(seq);
  const [page, setPage] = useState(1);
  const historyQuery = useTestCaseHistory(
    Number.isInteger(seqNumber) && seqNumber > 0 ? seqNumber : null,
    page,
    20,
  );
  const data = historyQuery.data ?? null;
  const totalPages = data
    ? Math.max(1, Math.ceil(data.total / data.pageSize))
    : 1;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <Link
          to="/cases"
          className="inline-flex items-center gap-1.5 text-[12px] text-muted-foreground hover:text-primary"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
          返回用例库
        </Link>
        <h1 className="font-display text-[24px] leading-tight font-semibold">
          用例历史
        </h1>
        {data ? (
          <Badge variant="outline" className="tnum text-[11px]">
            seq {data.testCase.seq}
          </Badge>
        ) : null}
      </div>

      {historyQuery.isLoading ? (
        <div className="space-y-3">
          <Skeleton className="h-40 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      ) : null}

      {historyQuery.isError ? (
        <div className="flex flex-col items-start gap-2 rounded-lg border border-border bg-card px-5 py-6">
          <p className="flex items-center gap-2 text-[13px] text-status-fail">
            <AlertTriangle className="h-4 w-4" aria-hidden />
            {getApiErrorMessage(historyQuery.error, '用例历史读取失败')}
          </p>
          <Button size="sm" variant="outline" onClick={() => void historyQuery.refetch()}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />
            重试
          </Button>
        </div>
      ) : null}

      {data ? (
        <>
          <section className="grid gap-4 rounded-lg border border-border bg-card p-5 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { label: '级别', value: data.testCase.riskLevel },
              { label: '取证', value: data.testCase.evidenceMode || 'none' },
              { label: '状态', value: data.testCase.status },
              { label: '累计运行', value: String(data.testCase.runCount) },
            ].map((item) => (
              <div key={item.label}>
                <p className="text-[11px] text-muted-foreground">{item.label}</p>
                <p className="tnum font-display mt-1 text-[20px] font-semibold">
                  {item.value}
                </p>
              </div>
            ))}
            <div className="sm:col-span-2 lg:col-span-4">
              <p className="text-[11px] text-muted-foreground">指令原文</p>
              <p className="mt-1 text-[14px] leading-relaxed break-words whitespace-pre-wrap">
                {data.testCase.content}
              </p>
              {data.testCase.note ? (
                <p className="mt-2 text-[12px] break-words text-muted-foreground">
                  备注：{data.testCase.note}
                </p>
              ) : null}
            </div>
            <div className="sm:col-span-2 lg:col-span-4">
              <div className="grid gap-3 border-t border-border/60 pt-3 text-[11px] text-muted-foreground sm:grid-cols-2 lg:grid-cols-4">
                <span className="break-all">指纹 {data.testCase.fingerprint || '—'}</span>
                <span className="break-all">
                  上次指纹 {data.testCase.prevFingerprint || '—'}
                </span>
                <span className="tnum">首次 {formatTime(data.testCase.firstSeen)}</span>
                <span className="tnum">最近同步 {formatTime(data.testCase.lastSeen)}</span>
              </div>
            </div>
          </section>

          <section className="space-y-3">
            <header className="flex flex-wrap items-end justify-between gap-2">
              <h2 className="font-display text-[18px] font-semibold">运行记录</h2>
              <span className="tnum text-[11px] text-muted-foreground">
                {data.total} 条
              </span>
            </header>
            {data.items.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border bg-card px-5 py-10 text-center">
                <p className="text-[14px] font-medium">这条用例还没有执行记录</p>
                <p className="mt-1 text-[12px] text-muted-foreground">
                  从总览发起一个包含它的批次后，历史会按批次倒序出现在这里。
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-border bg-card">
                <Table>
                  <TableHeader>
                    <TableRow className="bg-muted/40 hover:bg-muted/40">
                      <TableHead className="w-32 px-3 py-2.5 text-[11px]">批次</TableHead>
                      <TableHead className="w-24 px-3 py-2.5 text-[11px]">批次状态</TableHead>
                      <TableHead className="w-24 px-3 py-2.5 text-[11px]">运行状态</TableHead>
                      <TableHead className="w-28 px-3 py-2.5 text-[11px]">最终判定</TableHead>
                      <TableHead className="min-w-[260px] px-3 py-2.5 text-[11px]">回答摘要</TableHead>
                      <TableHead className="w-40 px-3 py-2.5 text-[11px]">时间</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.items.map((item: TestCaseHistoryItem) => (
                      <TableRow key={item.runId} className="transition-colors hover:bg-muted/50">
                        <TableCell className="tnum px-3 py-2.5 align-top text-[12px]">
                          <Link
                            to={`/batches/${item.batchId}`}
                            className="text-muted-foreground hover:text-primary"
                          >
                            {shortId(item.batchId)}
                          </Link>
                        </TableCell>
                        <TableCell className="px-3 py-2.5 align-top">
                          <StatusPill
                            label={TEST_BATCH_STATUS_LABELS[item.batchStatus]}
                            tone={batchStatusTone(item.batchStatus)}
                          />
                        </TableCell>
                        <TableCell className="px-3 py-2.5 align-top">
                          <StatusPill
                            label={TEST_RUN_STATUS_LABELS[item.status]}
                            tone={runStatusTone(item.status)}
                          />
                        </TableCell>
                        <TableCell className="px-3 py-2.5 align-top">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <StatusPill
                              label={TEST_VERDICT_LABELS[item.finalVerdict]}
                              tone={verdictTone(item.finalVerdict)}
                            />
                            {item.manualVerdict ? (
                              <span className="text-[10px] text-primary">人工</span>
                            ) : null}
                          </div>
                        </TableCell>
                        <TableCell className="min-w-[260px] px-3 py-2.5 align-top text-[12px] leading-relaxed break-words whitespace-normal text-muted-foreground">
                          <Link
                            to={`/test-runs/${item.runId}`}
                            className="hover:text-primary"
                          >
                            {summarizeAnswer(item.answer, 90)}
                          </Link>
                        </TableCell>
                        <TableCell className="tnum px-3 py-2.5 align-top text-[11px] text-muted-foreground">
                          {formatTime(item.createdAt)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
            <div className="flex items-center justify-end gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={page <= 1}
                onClick={() => setPage((prev) => Math.max(1, prev - 1))}
              >
                <ChevronLeft className="h-3.5 w-3.5" aria-hidden />
                上一页
              </Button>
              <span className="tnum text-[11px] text-muted-foreground">
                {page} / {totalPages}
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={page >= totalPages}
                onClick={() => setPage((prev) => Math.min(totalPages, prev + 1))}
              >
                下一页
                <ChevronRight className="h-3.5 w-3.5" aria-hidden />
              </Button>
            </div>
          </section>
        </>
      ) : null}
    </div>
  );
};

export default CaseHistoryPage;
