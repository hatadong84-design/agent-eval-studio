import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Download, FileText, RefreshCw, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@client/src/components/ui/badge';
import { Button } from '@client/src/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@client/src/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@client/src/components/ui/select';
import { Skeleton } from '@client/src/components/ui/skeleton';
import { Switch } from '@client/src/components/ui/switch';
import { resolveAppUrl, UniversalLink } from '@client/src/lib/http-client';
import { fetchTestReportBlob } from '@client/src/api/test-bench';
import { getApiErrorMessage } from '@client/src/lib/api-error';
import {
  batchStatusTone,
  formatTime,
  shortId,
} from '@client/src/lib/test-bench-format';
import {
  useDeleteTestReport,
  useGenerateTestReport,
  useTestBatches,
  useTestBenchmarks,
  useTestReports,
} from '@client/src/hooks/use-test-bench';
import {
  formatBatchModelBadge,
  TEST_BATCH_STATUS_LABELS,
  TEST_REPORT_KIND_LABELS,
  type TestBatch,
  type TestReport,
} from '@shared/api.interface';
import BenchmarkReportView from './components/BenchmarkReportView';
import StatusPill from './components/StatusPill';
import TablePager from './components/TablePager';

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
};

const ReportsPage = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const [includeDev, setIncludeDev] = useState(false);
  const batchesQuery = useTestBatches(50, includeDev);
  const benchmarksQuery = useTestBenchmarks();
  const [view, setView] = useState<'single' | 'benchmark'>(
    searchParams.get('view') === 'benchmark' ? 'benchmark' : 'single',
  );
  const [batchFilter, setBatchFilter] = useState<string>(
    searchParams.get('batchId') ?? 'all',
  );
  const [benchmarkGroupId, setBenchmarkGroupId] = useState<string | null>(
    searchParams.get('groupId'),
  );
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [pendingDelete, setPendingDelete] = useState<TestReport | null>(null);
  const [modelFilter, setModelFilter] = useState('');
  const reportsQuery = useTestReports(
    batchFilter === 'all' ? undefined : batchFilter,
    includeDev,
    modelFilter,
  );
  const generateReport = useGenerateTestReport();
  const deleteReport = useDeleteTestReport();
  const [generating, setGenerating] = useState<string | null>(null);
  const [busyReportId, setBusyReportId] = useState<string | null>(null);
  const batches: TestBatch[] = batchesQuery.data?.items ?? [];
  const benchmarkGroups = benchmarksQuery.data?.items ?? [];
  const activeBenchmarkGroupId =
    benchmarkGroupId ?? benchmarkGroups[0]?.groupId ?? null;
  const reports: TestReport[] = reportsQuery.data?.items ?? [];
  const modelOptions = reportsQuery.data?.modelOptions ?? [];
  const totalPages = Math.max(1, Math.ceil(reports.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  useEffect(() => {
    const batchId = searchParams.get('batchId');
    if (batchId) setBatchFilter(batchId);
    setView(
      searchParams.get('view') === 'benchmark' ? 'benchmark' : 'single',
    );
    const groupId = searchParams.get('groupId');
    if (groupId) setBenchmarkGroupId(groupId);
  }, [searchParams]);

  const switchView = (next: 'single' | 'benchmark'): void => {
    setView(next);
    const params = new URLSearchParams(searchParams);
    params.set('view', next);
    if (next === 'benchmark' && activeBenchmarkGroupId) {
      params.set('groupId', activeBenchmarkGroupId);
    } else {
      params.delete('groupId');
    }
    setSearchParams(params, { replace: true });
  };

  const changeBenchmarkGroup = (groupId: string): void => {
    setBenchmarkGroupId(groupId);
    const params = new URLSearchParams(searchParams);
    params.set('view', 'benchmark');
    params.set('groupId', groupId);
    setSearchParams(params, { replace: true });
  };

  const visibleReports = useMemo(
    () =>
      reports.slice(
        (currentPage - 1) * pageSize,
        currentPage * pageSize,
      ),
    [reports, currentPage, pageSize],
  );

  const handleGenerate = (batchId: string): void => {
    setGenerating(batchId);
    generateReport.mutate(
      { batchId, body: { kind: 'light' } },
      {
        onSuccess: (data) => {
          toast.success(`已生成 ${data.report.fileName}`);
        },
        onError: (error) => toast.error(getApiErrorMessage(error, '生成报告失败')),
        onSettled: () => setGenerating(null),
      },
    );
  };

  const openReport = async (report: TestReport): Promise<void> => {
    if (report.archivedAt) {
      toast.info('报告正文已按冷数据策略归档，判定与统计摘要仍可查看');
      return;
    }
    setBusyReportId(report.id);
    try {
      const blob = await fetchTestReportBlob(report.id);
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank', 'noopener');
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (error) {
      toast.error(getApiErrorMessage(error, '打开报告失败'));
    } finally {
      setBusyReportId(null);
    }
  };

  const downloadReport = async (report: TestReport): Promise<void> => {
    if (report.archivedAt) {
      toast.info('报告正文已按冷数据策略归档，无法下载 HTML');
      return;
    }
    setBusyReportId(report.id);
    try {
      const blob = await fetchTestReportBlob(report.id);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = report.fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
    } catch (error) {
      toast.error(getApiErrorMessage(error, '下载报告失败'));
    } finally {
      setBusyReportId(null);
    }
  };

  const handleDelete = (): void => {
    if (!pendingDelete) return;
    deleteReport.mutate(pendingDelete.id, {
      onSuccess: () => {
        toast.success('已删除报告');
        setPendingDelete(null);
      },
      onError: (error) =>
        toast.error(getApiErrorMessage(error, '删除报告失败')),
    });
  };

  return (
    <div className="space-y-5">
      <header className="space-y-1.5">
        <h1 className="font-display text-[24px] leading-tight font-semibold">报告</h1>
        <p className="max-w-[76ch] text-[13px] leading-relaxed text-muted-foreground">
          报告从批次真实落库结果生成，包含四类证据摘要、判定与人工改判。HTML 可直接下载，
          CSV 供表格工具继续处理。
        </p>
      </header>

      <div className="flex flex-wrap items-center gap-1 rounded-lg border border-border bg-muted/30 p-1">
        <button
          type="button"
          className={`rounded-md px-3 py-1.5 text-[12px] font-medium ${
            view === 'single'
              ? 'bg-card text-foreground shadow-sm'
              : 'text-muted-foreground'
          }`}
          onClick={() => switchView('single')}
        >
          单批报告
        </button>
        <button
          type="button"
          className={`rounded-md px-3 py-1.5 text-[12px] font-medium ${
            view === 'benchmark'
              ? 'bg-card text-foreground shadow-sm'
              : 'text-muted-foreground'
          }`}
          onClick={() => switchView('benchmark')}
        >
          多模型横评（{benchmarkGroups.length} 组）
        </button>
      </div>

      {view === 'single' ? (
      <>
      <section className="space-y-3">
        <header className="flex flex-wrap items-end justify-between gap-2">
          <h2 className="font-display text-[18px] font-semibold">生成与下载</h2>
          <span className="tnum text-[11px] text-muted-foreground">
            最近批次 {batches.length} 条
          </span>
        </header>

        {batchesQuery.isLoading ? (
          <div className="space-y-2 rounded-lg border border-border bg-card p-4">
            {Array.from({ length: 4 }).map((_, index) => (
              <Skeleton key={index} className="h-12 w-full" />
            ))}
          </div>
        ) : null}

        {batchesQuery.isError ? (
          <div className="rounded-lg border border-border bg-card px-5 py-4">
            <p className="text-[13px] text-status-fail">
              {getApiErrorMessage(batchesQuery.error, '批次列表读取失败')}
            </p>
          </div>
        ) : null}

        {batches.length > 0 ? (
          <div className="overflow-x-auto rounded-lg border border-border bg-card">
            <table className="w-full min-w-[820px] border-collapse text-left text-[12px]">
              <thead>
                <tr className="border-b border-border bg-muted/40 text-[11px] text-muted-foreground">
                  <th className="px-3 py-2.5 font-medium">用例批次</th>
                  <th className="px-3 py-2.5 font-medium">状态</th>
                  <th className="px-3 py-2.5 font-medium">进度</th>
                  <th className="px-3 py-2.5 font-medium">创建</th>
                  <th className="px-3 py-2.5 font-medium">操作</th>
                </tr>
              </thead>
              <tbody>
                {batches.map((batch) => (
                  <tr key={batch.id} className="border-b border-border/60 last:border-b-0">
                    <td className="px-3 py-3">
                      <Link
                        to={`/batches/${batch.id}`}
                        className="tnum text-primary hover:underline"
                      >
                        {batch.batchLabel || shortId(batch.id)}
                      </Link>
                      {batch.runType === 'dev_test' ? (
                        <Badge variant="outline" className="ml-2 text-[10px] text-muted-foreground">
                          自测
                        </Badge>
                      ) : null}
                    </td>
                    <td className="px-3 py-3">
                      <StatusPill
                        label={TEST_BATCH_STATUS_LABELS[batch.status]}
                        tone={batchStatusTone(batch.status)}
                      />
                    </td>
                    <td className="tnum px-3 py-3 text-muted-foreground">
                      {batch.completedCount}/{batch.total} 完成 · {batch.failedCount} 失败
                    </td>
                    <td className="tnum px-3 py-3 text-muted-foreground">
                      {formatTime(batch.createdAt)}
                    </td>
                    <td className="px-3 py-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={
                            generating === batch.id || Boolean(batch.archivedAt)
                          }
                          onClick={() => handleGenerate(batch.id)}
                        >
                          <FileText className="h-3.5 w-3.5" aria-hidden />
                          {batch.archivedAt
                            ? '已归档'
                            : generating === batch.id
                              ? '生成中'
                              : '生成轻量报告'}
                        </Button>
                        <Button size="sm" variant="ghost" asChild>
                          <UniversalLink
                            to={resolveAppUrl(
                              `/api/test/reports/table?batchId=${encodeURIComponent(batch.id)}`,
                            )}
                          >
                            <Download className="h-3.5 w-3.5" aria-hidden />
                            CSV
                          </UniversalLink>
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>

      <section className="space-y-3">
        <header className="flex flex-wrap items-end justify-between gap-2">
            <h2 className="font-display text-[18px] font-semibold">已生成报告</h2>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 text-[11px] text-muted-foreground">
              <Switch
                checked={includeDev}
                onCheckedChange={(checked) => {
                  setIncludeDev(checked);
                  setPage(1);
                }}
                aria-label="包含自测批次报告"
              />
              包含自测批次
            </label>
            <div className="flex items-center gap-2">
              <span className="whitespace-nowrap text-[11px] text-muted-foreground">
                按模型筛选
              </span>
              <Select
                value={modelFilter || 'all'}
                onValueChange={(value: string) => {
                  setModelFilter(value === 'all' ? '' : value);
                  setPage(1);
                }}
              >
                <SelectTrigger
                  className="h-8 w-[150px] text-[12px]"
                  aria-label="按模型筛选报告"
                >
                  <SelectValue placeholder="全部模型" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部模型</SelectItem>
                  {modelOptions.map((model) => (
                    <SelectItem key={model} value={model}>
                      {model}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Select
              value={batchFilter}
              onValueChange={(value: string) => {
                setBatchFilter(value);
                setPage(1);
              }}
            >
              <SelectTrigger
                className="h-8 w-[240px] text-[12px]"
                aria-label="按用例批次筛选报告"
              >
                <SelectValue placeholder="全部批次" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部批次（最近 100 条）</SelectItem>
                {batches.map((batch) => (
                  <SelectItem key={batch.id} value={batch.id}>
                    {batch.batchLabel || shortId(batch.id)} · {formatTime(batch.createdAt)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void reportsQuery.refetch()}
              disabled={reportsQuery.isFetching}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${reportsQuery.isFetching ? 'animate-spin' : ''}`}
                aria-hidden
              />
              刷新
            </Button>
          </div>
        </header>

        {reportsQuery.isLoading ? (
          <div className="space-y-2">
            {Array.from({ length: 3 }).map((_, index) => (
              <Skeleton key={index} className="h-16 w-full" />
            ))}
          </div>
        ) : null}

        {!reportsQuery.isLoading && reports.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border bg-card px-5 py-10 text-center">
            <FileText className="mx-auto h-6 w-6 text-muted-foreground" aria-hidden />
            <p className="mt-2 text-[14px] font-medium">
              {batchFilter === 'all' ? '还没有生成报告' : '该批次还没有报告'}
            </p>
            <p className="mt-1 text-[12px] text-muted-foreground">
              在上方批次行点“生成轻量报告”；报告会保留在控制面，可随时下载。
            </p>
          </div>
        ) : null}

        {reports.length > 0 ? (
          <ul className="space-y-2" data-ai-section-type="card-list">
            {visibleReports.map((report) => {
              const modelBadge = formatBatchModelBadge(report.modelMeta);
              return (
              <li
                key={report.id}
                className="relative flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card px-4 py-3 transition-colors hover:border-primary/40"
              >
                <FileText className="h-4 w-4 text-muted-foreground" aria-hidden />
                <div className="min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={() => void openReport(report)}
                    aria-label={`打开报告 ${report.batchLabel || report.fileName}`}
                    className="block max-w-full truncate text-left text-[13px] font-medium after:absolute after:inset-0 after:content-[''] focus-visible:outline-none focus-visible:underline"
                  >
                    {report.fileName}
                  </button>
                  <p className="tnum mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11px] text-muted-foreground">
                    <span>
                      批次 {report.batchLabel || shortId(report.batchId)} ·{' '}
                      {TEST_REPORT_KIND_LABELS[report.kind]} ·{' '}
                      {formatBytes(report.sizeBytes)} · {formatTime(report.createdAt)}
                      {report.runType === 'dev_test' ? ' · 自测' : ''}
                      {report.archivedAt ? ' · 已归档' : ''}
                    </span>
                    {modelBadge ? (
                      <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">
                        {modelBadge}
                      </span>
                    ) : null}
                  </p>
                </div>
                <div className="relative z-10 flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busyReportId === report.id || Boolean(report.archivedAt)}
                    onClick={() => void downloadReport(report)}
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden />
                    {report.archivedAt
                      ? '正文已归档'
                      : busyReportId === report.id
                        ? '处理中'
                        : '下载 HTML'}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`删除报告 ${report.fileName}`}
                    onClick={() => setPendingDelete(report)}
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden />
                    删除
                  </Button>
                </div>
              </li>
              );
            })}
          </ul>
        ) : null}

        {reports.length > 0 ? (
          <TablePager
            page={currentPage}
            pageSize={pageSize}
            total={reports.length}
            onPageChange={setPage}
            onPageSizeChange={(value: number) => {
              setPageSize(value);
              setPage(1);
            }}
          />
        ) : null}

        {batchFilter === 'all' && reports.length >= 100 ? (
          <p className="text-[11px] text-muted-foreground">
            仅展示最近 100 条；选择批次可查看更早的报告。
          </p>
        ) : null}
      </section>
      </>
      ) : (
        <BenchmarkReportView
          groups={benchmarkGroups}
          groupId={activeBenchmarkGroupId}
          onGroupChange={changeBenchmarkGroup}
        />
      )}

      <Dialog
        open={pendingDelete !== null}
        onOpenChange={(open: boolean) => {
          if (!open) setPendingDelete(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>删除报告</DialogTitle>
            <DialogDescription>
              删除后该报告文件从控制面移除；批次、运行记录与判定不受影响，可随时重新生成。
            </DialogDescription>
          </DialogHeader>
          <p className="tnum break-all rounded-md border border-border bg-muted/40 px-3 py-2 text-[12px]">
            {pendingDelete?.fileName}
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPendingDelete(null)}>
              取消
            </Button>
            <Button
              variant="destructive"
              disabled={deleteReport.isPending}
              onClick={handleDelete}
            >
              {deleteReport.isPending ? '删除中…' : '删除报告'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default ReportsPage;
