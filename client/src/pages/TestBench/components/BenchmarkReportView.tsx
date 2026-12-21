import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, Download, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@client/src/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@client/src/components/ui/dialog';
import { Input } from '@client/src/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@client/src/components/ui/select';
import { Skeleton } from '@client/src/components/ui/skeleton';
import {
  fetchTestBenchmarkReportBlob,
} from '@client/src/api/test-bench';
import { getApiErrorMessage } from '@client/src/lib/api-error';
import {
  useRerunTestBenchmarkSlot,
  useTestBenchmarkDetail,
} from '@client/src/hooks/use-test-bench';
import type {
  TestBenchmarkDetail,
  TestBenchmarkResultCell,
  TestBenchmarkRow,
  TestBenchmarkSlot,
  TestBenchmarkSummary,
} from '@shared/api.interface';

interface BenchmarkReportViewProps {
  groups: TestBenchmarkSummary[];
  groupId: string | null;
  onGroupChange: (groupId: string) => void;
}

const fmt = (value: number, digits = 1): string =>
  Number.isFinite(value) ? value.toFixed(digits) : '—';

const statusLabel = (status: string): string => {
  if (status === 'completed') return '已完成';
  if (status === 'failed') return '失败';
  if (status === 'partial') return '部分完成';
  if (status === 'running') return '执行中';
  return '排队中';
};

const statusClass = (status: string): string => {
  if (status === 'completed') return 'bg-[#f0fdf4] text-[#15803d]';
  if (status === 'failed') return 'bg-[#fef2f2] text-[#dc2626]';
  if (status === 'partial' || status === 'running') {
    return 'bg-[#fffbeb] text-[#b45309]';
  }
  return 'bg-[#f3f4f6] text-[#4b5563]';
};

const recommendationClass = (label: string): string => {
  if (label === '综合推荐') return 'bg-[#eff6ff] text-[#2563eb]';
  if (label === '基准') return 'bg-[#f0fdf4] text-[#15803d]';
  if (label === '切换失败') return 'bg-[#fef2f2] text-[#dc2626]';
  if (label === '执行中') return 'bg-[#fffbeb] text-[#b45309]';
  return 'bg-[#f3f4f6] text-[#4b5563]';
};

const verdictDot = (verdict: string): string => {
  if (verdict === 'pass') return 'bg-[#15803d]';
  if (verdict === 'fail') return 'bg-[#dc2626]';
  if (verdict === 'unsupported' || verdict === 'not_applicable') {
    return 'bg-[#9ca3af]';
  }
  return 'bg-[#b45309]';
};

type ColumnCountStyle = React.CSSProperties & { '--col-cnt': number };

const matrixTableStyle = (count: number): ColumnCountStyle => ({
  '--col-cnt': count,
  minWidth: 'max(720px, calc(164px + var(--col-cnt, 4) * 208px))',
});

const diffTableStyle = (count: number): ColumnCountStyle => ({
  '--col-cnt': count,
  minWidth: 'max(760px, calc(320px + var(--col-cnt, 4) * 165px))',
});

const metricValue = (
  slot: TestBenchmarkSlot,
  row: number,
  onOpenBatch: (batchId: string) => void,
): React.ReactNode => {
  if (slot.status === 'failed') return null;
  if (slot.status !== 'completed' || !slot.metrics) {
    return <span className="text-[12px] text-[#b45309]">执行中</span>;
  }
  const metrics = slot.metrics;
  if (row === 0) {
    return (
      <div>
        <div className="flex items-center gap-2">
          <strong className="text-[17px]">{fmt(metrics.validPassRate)}%</strong>
          {slot.best.accuracy ? <BestTag>最准</BestTag> : null}
        </div>
        <p className="mt-1 whitespace-nowrap text-[11px] text-[#6b7280]">
          通过 {metrics.pass} · 未通过 {metrics.fail} · 不支持{' '}
          {metrics.unsupported}
        </p>
      </div>
    );
  }
  if (row === 1) {
    return (
      <div>
        <div className="flex items-center gap-2">
          <strong className="text-[17px]">
            {fmt(metrics.medianDurationSec)}s
          </strong>
          {slot.best.speed ? <BestTag>最快</BestTag> : null}
        </div>
        <p className="mt-1 whitespace-nowrap text-[11px] text-[#6b7280]">
          P90 {fmt(metrics.p90DurationSec)}s
          {metrics.speedupPercent !== null &&
          metrics.speedupPercent > 0 ? (
            <span className="ml-2 font-semibold text-[#15803d]">
              较基准 +{fmt(metrics.speedupPercent)}%
            </span>
          ) : null}
        </p>
      </div>
    );
  }
  if (row === 2) {
    return (
      <div>
        <div className="flex items-center gap-2">
          <strong className="text-[17px]">{metrics.avgChars} 字</strong>
          {slot.best.concise ? <BestTag>最精简</BestTag> : null}
        </div>
        <p className="mt-1 whitespace-nowrap text-[11px] text-[#6b7280]">
          冗余 {metrics.redundantCount} 条
        </p>
      </div>
    );
  }
  if (row === 3) {
    return (
      <div>
        <div className="flex items-center gap-2">
          <strong className="text-[17px]">
            {fmt(metrics.avgToolCalls)} 次/题
          </strong>
          {slot.best.tools ? <BestTag>最省</BestTag> : null}
        </div>
        <p className="mt-1 whitespace-nowrap text-[11px] text-[#6b7280]">
          知识命中 {fmt(metrics.knowledgeHitRate)}% · 均分{' '}
          {metrics.avgRecallScore === null
            ? '—'
            : metrics.avgRecallScore.toFixed(3)}
        </p>
      </div>
    );
  }
  if (row === 4) {
    return (
      <div className="font-mono text-[11px] text-[#374151]">
        ① {metrics.fourLayerShortfalls.prompt_output ?? 0} · ②{' '}
        {metrics.fourLayerShortfalls.knowledge_rag ?? 0} · ③{' '}
        {metrics.fourLayerShortfalls.tool_api ?? 0} · ④{' '}
        {metrics.fourLayerShortfalls.data_efficiency ?? 0}
      </div>
    );
  }
  return (
    <Button
      size="sm"
      variant="outline"
      onClick={() => onOpenBatch(slot.batchId)}
    >
      查看单批报告
    </Button>
  );
};

const BestTag = ({ children }: { children: React.ReactNode }) => (
  <span className="rounded-full bg-[#dbeafe] px-1.5 py-0.5 text-[10px] font-semibold text-[#2563eb]">
    {children}
  </span>
);

const Matrix = ({
  detail,
  onRerun,
  onOpenBatch,
}: {
  detail: TestBenchmarkDetail;
  onRerun: (slot: TestBenchmarkSlot) => void;
  onOpenBatch: (batchId: string) => void;
}) => {
  const rows = [
    '有效通过率',
    '响应速度（中位 / P90）',
    '精简度（字数 / 冗余）',
    '工具调用与知识库',
    '四层短板汇总',
    '单组合操作',
  ];
  return (
    <div className="overflow-x-auto rounded-[10px] border border-[#e5e7eb]">
      <table
        className="border-collapse text-left"
        style={matrixTableStyle(detail.slots.length)}
      >
        <thead>
          <tr>
            <th className="sticky left-0 z-[3] w-[180px] border-b border-r border-[#e5e7eb] bg-[#f8fafc] px-3 py-2.5 text-[12px] text-[#374151] shadow-[1px_0_0_#e5e7eb]">
              对比维度
            </th>
            {detail.slots.map((slot) => (
              <th
                key={slot.order}
                className="min-w-[190px] border-b border-r border-[#e5e7eb] bg-[#f8fafc] px-3 py-2.5 last:border-r-0"
              >
                <span className="block text-[13px] font-bold">
                  {slot.modelLabel}
                </span>
              </th>
            ))}
          </tr>
          <tr>
            <th className="sticky left-0 z-[3] w-[180px] border-b border-r border-[#e5e7eb] bg-[#f8fafc] px-3 py-2 text-[12px] text-[#374151] shadow-[1px_0_0_#e5e7eb]">
              状态 / 批次
            </th>
            {detail.slots.map((slot) => (
              <th
                key={slot.order}
                className="border-b border-r border-[#e5e7eb] bg-[#f8fafc] px-3 py-2 last:border-r-0"
              >
                <span
                  className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold ${recommendationClass(
                    slot.recommendationLabel,
                  )}`}
                >
                  {slot.recommendationLabel}
                </span>
                <span className="mt-1 block font-mono text-[11px] text-[#6b7280]">
                  批次 -{slot.batchShortId}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((label, rowIndex) => (
            <tr
              key={label}
              className={`group ${
                rowIndex % 2 === 1 ? 'bg-[#fcfcfd]' : 'bg-white'
              }`}
            >
              <th
                className={`sticky left-0 z-[2] border-b border-r border-[#e5e7eb] px-3 py-3 text-[12px] font-medium text-[#374151] shadow-[1px_0_0_#e5e7eb] group-hover:bg-[#f8fbff] ${
                  rowIndex % 2 === 1 ? 'bg-[#fcfcfd]' : 'bg-white'
                }`}
              >
                {label}
              </th>
              {detail.slots.map((slot) => {
                if (slot.status === 'failed') {
                  if (rowIndex !== 0) return null;
                  return (
                    <td
                      key={slot.order}
                      rowSpan={6}
                      className="border-b border-r border-[#e5e7eb] bg-[#fff8f8] px-3 py-3 align-middle text-[#dc2626] last:border-r-0"
                    >
                      <strong className="text-[13px]">切换失败</strong>
                      <p className="mt-1 text-[12px] leading-relaxed text-[#991b1b]">
                        {slot.errorMessage}
                      </p>
                      <code className="mt-1 inline-block rounded bg-[#fee2e2] px-1.5 py-0.5 font-mono text-[11px]">
                        {slot.errorCode}
                      </code>
                      <div className="mt-2">
                        <Button
                          size="sm"
                          variant="outline"
                          className="border-[#fecaca] text-[#dc2626] hover:bg-[#fef2f2]"
                          disabled={slot.status !== 'failed'}
                          onClick={() => onRerun(slot)}
                        >
                          <RefreshCw className="mr-1 h-3 w-3" aria-hidden />
                          重跑此组合
                        </Button>
                      </div>
                    </td>
                  );
                }
                return (
                  <td
                    key={slot.order}
                    className={`border-b border-r border-[#e5e7eb] px-3 py-3 align-top last:border-r-0 ${
                      slot.best[
                        (['accuracy', 'speed', 'concise', 'tools'][
                          rowIndex
                        ] ?? 'accuracy') as keyof TestBenchmarkSlot['best']
                      ] && rowIndex < 4
                        ? 'bg-[#f5f9ff]'
                        : ''
                    }`}
                  >
                    {metricValue(slot, rowIndex, onOpenBatch)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

const CompareModal = ({
  rows,
  slots,
  index,
  onIndexChange,
  onClose,
}: {
  rows: TestBenchmarkRow[];
  slots: TestBenchmarkSlot[];
  index: number | null;
  onIndexChange: (index: number) => void;
  onClose: () => void;
}) => {
  const row = index === null ? null : rows[index];
  return (
    <Dialog open={row !== undefined && row !== null} onOpenChange={(open) => {
      if (!open) onClose();
    }}>
      <DialogContent
        className="flex max-h-[86vh] flex-col gap-0 overflow-hidden p-0"
        style={{ width: 'min(980px, 100%)', maxWidth: 980 }}
      >
        <DialogHeader className="border-b border-[#e5e7eb] px-5 py-3.5">
          <DialogTitle className="text-left text-[15px]">
            {row ? `Q${row.seq} · ${row.moduleLabel}` : '同题多模型对照'}
          </DialogTitle>
          <p className="text-left text-[12px] leading-relaxed text-[#6b7280]">
            {row?.question || '—'}
          </p>
        </DialogHeader>
        <div className="overflow-auto px-5 py-4">
          {row ? (
            <div
              className="grid shrink-0 gap-3"
              style={{
                gridTemplateColumns:
                  'repeat(auto-fit, minmax(250px, 1fr))',
              }}
            >
              {row.cells.map((cell) => {
                const slot = slots.find((item) => item.order === cell.order);
                if (!slot) return null;
                return (
                  <div
                    key={cell.order}
                    className="min-w-0 rounded-[10px] border border-[#e5e7eb] bg-[#fcfdff] p-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <strong className="text-[13px]">{slot.modelLabel}</strong>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${recommendationClass(
                          slot.recommendationLabel,
                        )}`}
                      >
                        {slot.recommendationLabel}
                      </span>
                    </div>
                    <p className="mt-1.5 text-[11px] text-[#6b7280]">
                      {cell.verdictLabel} · {fmt(cell.durationSec)}s ·{' '}
                      {cell.charCount} 字 · {cell.toolCallCount} 次工具
                    </p>
                    <div className="mt-2 max-h-[180px] overflow-auto rounded-lg border border-[#eef2f7] bg-[#f8fafc] p-2.5 text-[12px] leading-relaxed text-[#374151]">
                      {cell.answerSummary || '暂无回答摘要'}
                    </div>
                    <div className="mt-2 space-y-1">
                      {cell.layers.map((layer) => (
                        <div
                          key={layer.key}
                          className="grid grid-cols-[76px_70px_1fr] items-baseline gap-1.5 text-[10px]"
                        >
                          <span className="font-semibold text-[#374151]">
                            {layer.label}
                          </span>
                          <span className={layer.issue ? 'font-semibold text-[#b45309]' : 'text-[#6b7280]'}>
                            {layer.status}
                          </span>
                          <span className="break-words text-[#6b7280]">
                            {layer.metric}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
        <div className="flex items-center justify-between gap-3 border-t border-[#e5e7eb] px-5 py-3 text-[12px] text-[#6b7280]">
          <span>
            第 {index === null ? 0 : index + 1} / {rows.length} 题
          </span>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={index === null || index <= 0}
              onClick={() => {
                if (index !== null) onIndexChange(index - 1);
              }}
            >
              上一题
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={index === null || index >= rows.length - 1}
              onClick={() => {
                if (index !== null) onIndexChange(index + 1);
              }}
            >
              下一题
            </Button>
            <Button size="sm" onClick={onClose}>
              关闭
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};

const BenchmarkReportView = ({
  groups,
  groupId,
  onGroupChange,
}: BenchmarkReportViewProps) => {
  const navigate = useNavigate();
  const detailQuery = useTestBenchmarkDetail(groupId);
  const rerun = useRerunTestBenchmarkSlot();
  const [mode, setMode] = useState<'diff' | 'all'>('diff');
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [exporting, setExporting] = useState(false);
  const detail = detailQuery.data ?? null;
  const rows = useMemo(() => {
    if (!detail) return [];
    const normalized = query.trim().toLowerCase();
    return detail.rows.filter((row) => {
      if (mode === 'diff' && !row.isDiff) return false;
      if (!normalized) return true;
      return [
        String(row.seq),
        `Q${row.seq}`,
        row.question,
        row.moduleLabel,
      ]
        .join(' ')
        .toLowerCase()
        .includes(normalized);
    });
  }, [detail, mode, query]);

  useEffect(() => {
    if (selectedIndex === null) return;
    const handler = (event: KeyboardEvent): void => {
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        setSelectedIndex((current) =>
          current === null ? null : Math.max(0, current - 1),
        );
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        setSelectedIndex((current) =>
          current === null ? null : Math.min(rows.length - 1, current + 1),
        );
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [selectedIndex, rows.length]);

  if (!groups.length) {
    return (
      <section className="rounded-lg border border-border bg-card p-10 text-center">
        <p className="text-[18px] font-semibold">还没有多模型横评</p>
        <p className="mt-2 text-[12px] text-muted-foreground">
          在总览发起 2–6 个模型组合，跑完后这里会自动生成横向对比矩阵。
        </p>
        <Button className="mt-4" onClick={() => navigate('/console?benchmark=1')}>
          前往总览发起横评
          <ArrowRight className="ml-1 h-3.5 w-3.5" aria-hidden />
        </Button>
      </section>
    );
  }

  const selectedGroup = groups.find((group) => group.groupId === groupId) ??
    groups[0];
  const detailForView = detail ?? {
    groupId: selectedGroup.groupId,
    title: selectedGroup.title,
    datasetName: selectedGroup.datasetName,
    createdAt: selectedGroup.createdAt,
    totalSlots: selectedGroup.totalSlots,
    completedSlots: selectedGroup.completedSlots,
    failedSlots: selectedGroup.failedSlots,
    runningSlot: selectedGroup.runningSlot,
    status: selectedGroup.status,
    aiReviewVersion: 'v4-trace',
    conclusion: '',
    recommendedOrder: null,
    slots: [],
    rows: [],
  } satisfies TestBenchmarkDetail;

  const completed = detailForView.slots.filter(
    (slot) => slot.status === 'completed',
  );
  const diffCount = detailForView.rows.filter((row) => row.isDiff).length;
  const allCount = detailForView.rows.length;

  const handleRerun = (slot: TestBenchmarkSlot): void => {
    rerun.mutate(
      { groupId: detailForView.groupId, body: { order: slot.order } },
      {
        onSuccess: () => {
          toast.success(`第 ${slot.order} 组已重新入队`);
          void detailQuery.refetch();
        },
        onError: (error) =>
          toast.error(getApiErrorMessage(error, '重跑组合失败')),
      },
    );
  };

  const handleExport = async (): Promise<void> => {
    setExporting(true);
    try {
      const blob = await fetchTestBenchmarkReportBlob(detailForView.groupId);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `benchmark-${detailForView.groupId}.html`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      toast.error(getApiErrorMessage(error, '导出横评报告失败'));
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-4">
      <section className="rounded-lg border border-border bg-card p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-[18px] font-semibold">
                {detailForView.title}
              </h2>
              <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${statusClass(detailForView.status)}`}>
                {statusLabel(detailForView.status)}
              </span>
              {detailForView.failedSlots > 0 ? (
                <span className="rounded-full bg-[#fef2f2] px-2 py-0.5 text-[11px] font-semibold text-[#dc2626]">
                  {detailForView.failedSlots} 组失败已跳过
                </span>
              ) : null}
            </div>
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
              <span>横评组 {detailForView.groupId}</span>
              <span>题库 {detailForView.datasetName}</span>
              <span>
                发起 {detailForView.createdAt.replace('T', ' ').slice(0, 19)}
              </span>
              <span>AI 复核 {detailForView.aiReviewVersion}</span>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={detailForView.groupId}
              onValueChange={onGroupChange}
            >
              <SelectTrigger className="w-[230px]" aria-label="切换横评组">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {groups.map((group) => (
                  <SelectItem key={group.groupId} value={group.groupId}>
                    {group.title} · {group.completedSlots}/{group.totalSlots}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button size="sm" onClick={() => void handleExport()} disabled={exporting}>
              <Download className="mr-1 h-3.5 w-3.5" aria-hidden />
              {exporting ? '导出中…' : '导出单文件 HTML 横评报告'}
            </Button>
          </div>
        </div>
        <div className="mt-3 rounded-[10px] border border-[#bfdbfe] bg-[#eff6ff] px-4 py-3 text-[13px] leading-relaxed text-[#1e3a8a]">
          <strong className="mr-1 text-[#1d4ed8]">选型建议</strong>
          {detailForView.conclusion || '暂无已完结组合，等待横评完成。'}
        </div>
      </section>

      {detailQuery.isLoading ? (
        <div className="space-y-3 rounded-lg border border-border bg-card p-5">
          <Skeleton className="h-5 w-48" />
          <Skeleton className="h-[220px] w-full" />
        </div>
      ) : detailQuery.isError ? (
        <div className="rounded-lg border border-border bg-card p-6 text-center text-[12px] text-status-fail">
          {getApiErrorMessage(detailQuery.error, '横评详情读取失败')}
          <Button className="ml-2" size="sm" variant="outline" onClick={() => void detailQuery.refetch()}>
            重试
          </Button>
        </div>
      ) : (
        <>
          <section className="rounded-lg border border-border bg-card p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-[15px] font-semibold">核心维度横向对比</h3>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  仅在已完结组合间标记最优值；失败组合整列隔离，不影响其余组统计。
                </p>
              </div>
            </div>
            <Matrix
              detail={detailForView}
              onRerun={handleRerun}
              onOpenBatch={(batchId) =>
                navigate(
                  `/reports?view=single&batchId=${encodeURIComponent(
                    batchId,
                  )}`,
                )
              }
            />
          </section>

          <section className="rounded-lg border border-border bg-card p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-[15px] font-semibold">
                  关键分歧题与耗时差异
                </h3>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  结论不同或同题耗时差 ≥5s 的题目优先展示。
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className={`rounded-full border px-3 py-1 text-[11px] font-medium ${
                    mode === 'diff'
                      ? 'border-[#2563eb] bg-[#eff6ff] text-[#2563eb]'
                      : 'border-border bg-card text-muted-foreground'
                  }`}
                  onClick={() => setMode('diff')}
                >
                  只看分歧 / 耗时差 ≥5s（{diffCount}）
                </button>
                <button
                  type="button"
                  className={`rounded-full border px-3 py-1 text-[11px] font-medium ${
                    mode === 'all'
                      ? 'border-[#2563eb] bg-[#eff6ff] text-[#2563eb]'
                      : 'border-border bg-card text-muted-foreground'
                  }`}
                  onClick={() => setMode('all')}
                >
                  全部题目（{allCount}）
                </button>
                <Input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="搜索题号、模块或问题"
                  className="w-[210px]"
                  aria-label="搜索逐题对照"
                />
              </div>
            </div>
            {rows.length === 0 ? (
              <p className="py-8 text-center text-[12px] text-muted-foreground">
                当前筛选条件下暂无题目。
              </p>
            ) : (
              <div className="mt-3 overflow-x-auto rounded-[10px] border border-border">
                <table
                  className="border-collapse text-left"
                  style={diffTableStyle(completed.length)}
                >
                  <thead>
                    <tr>
                      <th className="sticky left-0 z-[3] w-[64px] border-b border-r border-border bg-[#f8fafc] px-3 py-2 text-[12px] shadow-[1px_0_0_#e5e7eb]">
                        题号
                      </th>
                      <th className="border-b border-r border-border bg-[#f8fafc] px-3 py-2 text-[12px]">
                        测试问题与模块
                      </th>
                      {completed.map((slot) => (
                        <th
                          key={slot.order}
                          className="min-w-[150px] border-b border-r border-border bg-[#f8fafc] px-3 py-2 text-[12px] last:border-r-0"
                        >
                          {slot.modelLabel}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row, index) => (
                      <tr
                        key={row.seq}
                        className={`group cursor-pointer hover:bg-[#f8fbff] ${
                          index % 2 === 1 ? 'bg-[#fcfcfd]' : 'bg-white'
                        }`}
                        onClick={() => setSelectedIndex(index)}
                      >
                        <td
                          className={`sticky left-0 z-[2] border-b border-r border-border px-3 py-2 font-mono text-[12px] font-semibold text-[#2563eb] shadow-[1px_0_0_#e5e7eb] group-hover:bg-[#f8fbff] ${
                            index % 2 === 1 ? 'bg-[#fcfcfd]' : 'bg-white'
                          }`}
                        >
                          Q{row.seq}
                        </td>
                        <td className="border-b border-r border-border px-3 py-2">
                          <div className="text-[12px] font-medium">
                            {row.question || '—'}
                          </div>
                          <span className="text-[11px] text-muted-foreground">
                            {row.moduleLabel}
                          </span>
                        </td>
                        {completed.map((slot) => {
                          const cell = row.cells.find(
                            (item) => item.order === slot.order,
                          );
                          return (
                            <td
                              key={slot.order}
                              className="border-b border-r border-border px-3 py-2 last:border-r-0"
                            >
                              {cell ? (
                                <>
                                  <div className="flex items-center gap-1.5 text-[12px] font-medium">
                                    <span
                                      className={`h-1.5 w-1.5 rounded-full ${verdictDot(
                                        cell.verdict,
                                      )}`}
                                    />
                                    {cell.verdictLabel}
                                  </div>
                                  <div className="mt-1 flex flex-wrap gap-1">
                                    {cell.tags.slice(0, 2).map((tag) => (
                                      <span
                                        key={tag}
                                        className="rounded bg-[#f3f4f6] px-1 py-0.5 text-[10px] text-[#4b5563]"
                                      >
                                        {tag}
                                      </span>
                                    ))}
                                  </div>
                                  <div className="mt-1 text-[10px] text-muted-foreground">
                                    {fmt(cell.durationSec)}s · {cell.charCount} 字 ·{' '}
                                    {cell.toolCallCount} 次
                                  </div>
                                </>
                              ) : (
                                <span className="text-[11px] text-muted-foreground">
                                  —
                                </span>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}

      <CompareModal
        rows={rows}
        slots={completed}
        index={selectedIndex}
        onIndexChange={setSelectedIndex}
        onClose={() => setSelectedIndex(null)}
      />
    </div>
  );
};

export default BenchmarkReportView;
