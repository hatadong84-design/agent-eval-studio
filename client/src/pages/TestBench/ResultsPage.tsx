import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, RefreshCw } from 'lucide-react';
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
  caseStatusTone,
  formatTime,
  verdictTone,
} from '@client/src/lib/test-bench-format';
import { useTestCases } from '@client/src/hooks/use-test-bench';
import {
  TEST_CASE_STATUSES,
  TEST_CASE_STATUS_LABELS,
  TEST_RISK_LEVELS,
  TEST_VERDICT_LABELS,
  type TestCase,
  type TestRiskLevel,
} from '@shared/api.interface';
import CaseFilterBar, {
  type CaseFilterSelect,
} from './components/CaseFilterBar';
import StatusPill from './components/StatusPill';
import TablePager from './components/TablePager';

const latestReason = (
  item: TestCase,
): { source: string; text: string; rule: string } => {
  if (item.lastFinalSource === 'ai') {
    return {
      source: 'AI 主判',
      text: item.lastFinalReason || 'AI 已主判，未留下复核理由',
      rule: item.lastAutoRule || '',
    };
  }
  if (item.lastFinalSource === 'manual') {
    return {
      source: '人工改判',
      text: item.lastManualReason || item.lastFinalReason || '未填写人工理由',
      rule: item.lastAutoRule || '',
    };
  }
  return {
    source: '规则判定',
    text: item.lastFinalReason || item.lastAutoReason || '—',
    rule: item.lastAutoRule || '',
  };
};

const ResultsPage = () => {
  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [risk, setRisk] = useState('all');
  const [status, setStatus] = useState('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const query = useMemo(
    () => ({
      page,
      pageSize,
      latestBatch: true,
      search: appliedSearch || undefined,
      risk: risk === 'all' ? undefined : risk,
      status: status === 'all' ? undefined : status,
      sort: 'lastRunAt' as const,
      order: 'desc' as const,
    }),
    [appliedSearch, page, pageSize, risk, status],
  );
  const casesQuery = useTestCases(query);
  const cases: TestCase[] = casesQuery.data?.items ?? [];
  const batchId = casesQuery.data?.batchId;
  const total = casesQuery.data?.total ?? 0;
  const batchSummary = casesQuery.data?.batchSummary;
  const filtered =
    Boolean(appliedSearch) || risk !== 'all' || status !== 'all';

  const resetPage = (action: () => void): void => {
    action();
    setPage(1);
  };

  const filterSelects: CaseFilterSelect[] = [
    {
      key: 'risk',
      value: risk,
      placeholder: '全部级别',
      ariaLabel: '按级别筛选',
      options: [
        { value: 'all', label: '全部级别' },
        ...TEST_RISK_LEVELS.map((item: TestRiskLevel) => ({
          value: item,
          label: item,
        })),
      ],
      onChange: (value: string) => resetPage(() => setRisk(value)),
    },
    {
      key: 'status',
      value: status,
      placeholder: '全部状态',
      ariaLabel: '按状态筛选',
      options: [
        { value: 'all', label: '全部状态' },
        ...TEST_CASE_STATUSES.map((item) => ({
          value: item,
          label: TEST_CASE_STATUS_LABELS[item],
        })),
      ],
      onChange: (value: string) => resetPage(() => setStatus(value)),
    },
  ];

  const clearFilters = (): void => {
    setSearch('');
    setAppliedSearch('');
    setRisk('all');
    setStatus('all');
    setPage(1);
  };

  const batchProgress =
    batchSummary && batchSummary.total > 0
      ? Math.round((batchSummary.completed / batchSummary.total) * 100)
      : 0;

  return (
    <div className="space-y-5">
      <header>
        <h1 className="font-display text-[24px] leading-tight font-semibold">
          运行结果
        </h1>
        <p className="mt-1 max-w-[76ch] text-[13px] leading-relaxed text-muted-foreground">
          每条用例最近一次执行的判定、次数与时间，按最近运行时间排序，未运行的排在最后。点序号查看该用例的全部批次结果。
        </p>
      </header>

      <CaseFilterBar
        searchValue={search}
        onSearchChange={setSearch}
        onSearch={() => resetPage(() => setAppliedSearch(search.trim()))}
        selects={filterSelects}
      />

      {batchSummary ? (
        <div className="rounded-lg border border-border bg-card px-4 py-3">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <div className="min-w-0">
              <p className="text-[11px] tracking-wide text-muted-foreground">
                当前批次
              </p>
              <p className="tnum mt-0.5 text-[13px] font-medium">
                {batchId ? batchId.slice(0, 8) : '最近批次'}
              </p>
            </div>
            <div className="min-w-[180px] flex-1">
              <div className="flex items-center justify-between text-[12px] text-muted-foreground">
                <span className="tnum">
                  已完成 {batchSummary.completed} / {batchSummary.total}
                </span>
                <span className="tnum">未执行 {batchSummary.pending}</span>
              </div>
              <div
                className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted"
                role="progressbar"
                aria-label="本批次完成进度"
                aria-valuemin={0}
                aria-valuemax={batchSummary.total}
                aria-valuenow={batchSummary.completed}
              >
                <div
                  className="h-full rounded-full bg-primary transition-all"
                  style={{ width: `${batchProgress}%` }}
                />
              </div>
            </div>
            {filtered ? (
              <button
                type="button"
                className="tnum rounded-full border border-border px-2.5 py-1 text-[12px] text-primary hover:bg-muted"
                onClick={clearFilters}
              >
                已筛选 {total} 条 · 清除
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {casesQuery.isLoading ? (
        <div className="space-y-2 rounded-lg border border-border bg-card p-4">
          {Array.from({ length: 8 }).map((_, index) => (
            <Skeleton key={index} className="h-10 w-full" />
          ))}
        </div>
      ) : null}

      {casesQuery.isError ? (
        <div className="flex flex-col items-start gap-2 rounded-lg border border-border bg-card px-5 py-6">
          <p className="flex items-center gap-2 text-[13px] text-status-fail">
            <AlertTriangle className="h-4 w-4" aria-hidden />
            {getApiErrorMessage(casesQuery.error, '运行结果读取失败')}
          </p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              void casesQuery.refetch();
            }}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />
            重试
          </Button>
        </div>
      ) : null}

      {!casesQuery.isLoading && !casesQuery.isError && !batchId && !batchSummary ? (
        <div className="rounded-lg border border-dashed border-border bg-card px-5 py-10 text-center">
          <p className="text-[14px] font-medium">还没有运行批次</p>
          <p className="mt-1 text-[12px] text-muted-foreground">
            去总览发起一批，运行结果会按本批次用例显示在这里。
          </p>
          <Button asChild size="sm" variant="outline" className="mt-3">
            <Link to="/console">去总览发起</Link>
          </Button>
        </div>
      ) : null}

      {batchSummary &&
      !casesQuery.isLoading &&
      !casesQuery.isError &&
      cases.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border bg-card px-5 py-10 text-center">
          <p className="text-[14px] font-medium">
            {filtered ? '当前筛选没有匹配用例' : '本批次还没有运行记录'}
          </p>
          <p className="mt-1 text-[12px] text-muted-foreground">
            {filtered
              ? '清除筛选后可以看本批次的全部用例。'
              : '去总览发起一批，跑完的判定会按最近运行时间排在这里。'}
          </p>
          {filtered ? (
            <Button
              size="sm"
              variant="outline"
              className="mt-3"
              onClick={clearFilters}
            >
              清除筛选
            </Button>
          ) : (
            <Button asChild size="sm" variant="outline" className="mt-3">
              <Link to="/console">去总览发起</Link>
            </Button>
          )}
        </div>
      ) : null}

      {batchId && cases.length > 0 ? (
        <>
          <div className="overflow-x-auto rounded-lg border border-border bg-card">
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/40 hover:bg-muted/40">
                  <TableHead className="w-14 px-3 py-2.5 text-[11px] text-muted-foreground">
                    seq
                  </TableHead>
                  <TableHead className="min-w-[260px] px-3 py-2.5 text-[11px] text-muted-foreground">
                    用例
                  </TableHead>
                  <TableHead className="w-16 px-3 py-2.5 text-[11px] text-muted-foreground">
                    级别
                  </TableHead>
                  <TableHead className="w-28 px-3 py-2.5 text-[11px] text-muted-foreground">
                    最近判定
                  </TableHead>
                  <TableHead className="min-w-[240px] px-3 py-2.5 text-[11px] text-muted-foreground">
                    依据
                  </TableHead>
                  <TableHead className="w-24 px-3 py-2.5 text-[11px] text-muted-foreground">
                    状态
                  </TableHead>
                  <TableHead className="w-20 px-3 py-2.5 text-right text-[11px] text-muted-foreground">
                    运行数
                  </TableHead>
                  <TableHead className="w-36 px-3 py-2.5 text-right text-[11px] text-muted-foreground">
                    最近运行
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {cases.map((item) => (
                  <TableRow
                    key={item.seq}
                    className="transition-colors hover:bg-muted/50"
                  >
                    <TableCell className="tnum px-3 py-2.5 text-[12px]">
                      <Link
                        to={`/cases/${item.seq}`}
                        className="text-primary hover:underline"
                        aria-label={`查看用例 ${item.seq} 的历史结果`}
                      >
                        {item.seq}
                      </Link>
                    </TableCell>
                    <TableCell className="min-w-[260px] px-3 py-2.5 text-[13px] leading-relaxed break-words whitespace-normal">
                      <Link
                        to={`/cases/${item.seq}`}
                        className="hover:text-primary"
                      >
                        {item.content}
                      </Link>
                      {!item.active ? (
                        <Badge
                          variant="outline"
                          className="ml-2 text-[10px] text-muted-foreground"
                        >
                          已下线
                        </Badge>
                      ) : null}
                    </TableCell>
                    <TableCell className="px-3 py-2.5">
                      <Badge variant="outline" className="tnum text-[11px]">
                        {item.riskLevel}
                      </Badge>
                    </TableCell>
                    <TableCell className="px-3 py-2.5">
                      {item.lastVerdict ? (
                        <StatusPill
                          label={
                            item.lastVerdict === 'unsupported'
                              ? '无法测试'
                              : TEST_VERDICT_LABELS[item.lastVerdict]
                          }
                          tone={verdictTone(item.lastVerdict)}
                        />
                      ) : (
                        <span className="text-[12px] text-muted-foreground">
                          {item.runCount > 0 ? '未判定' : '未运行'}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="min-w-[240px] max-w-[28rem] px-3 py-2.5 align-top text-[12px] leading-relaxed text-muted-foreground whitespace-normal break-words">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] font-medium text-foreground">
                          {latestReason(item).source}
                        </span>
                        {latestReason(item).rule ? (
                          <Badge
                            variant="outline"
                            className="tnum text-[10px] text-muted-foreground"
                          >
                            {latestReason(item).rule}
                          </Badge>
                        ) : null}
                      </div>
                      <p className="mt-1">{latestReason(item).text}</p>
                    </TableCell>
                    <TableCell className="px-3 py-2.5">
                      <StatusPill
                        label={TEST_CASE_STATUS_LABELS[item.status]}
                        tone={caseStatusTone(item.status)}
                      />
                    </TableCell>
                    <TableCell className="tnum px-3 py-2.5 text-right text-[12px]">
                      {item.runCount}
                    </TableCell>
                    <TableCell className="tnum px-3 py-2.5 text-right text-[12px] text-muted-foreground">
                      {formatTime(item.lastRunAt)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          <TablePager
            page={page}
            pageSize={pageSize}
            total={total}
            onPageChange={setPage}
            onPageSizeChange={(value: number) =>
              resetPage(() => setPageSize(value))
            }
          />
        </>
      ) : null}
    </div>
  );
};

export default ResultsPage;
