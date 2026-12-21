import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Download, Loader2, RefreshCw, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@client/src/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@client/src/components/ui/dialog';
import { Label } from '@client/src/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@client/src/components/ui/select';
import { Skeleton } from '@client/src/components/ui/skeleton';
import { fetchGoldenExportBlob } from '@client/src/api/test-bench';
import {
  useGoldenAgreement,
  useGoldenEvalRuns,
  useGoldenEvidenceStart,
  useGoldenEvidenceStep,
  useGoldenItem,
  useGoldenItems,
  useGoldenMetrics,
  useGoldenReset,
  useGoldenSample,
} from '@client/src/hooks/use-test-bench';
import { getApiErrorMessage } from '@client/src/lib/api-error';
import {
  GOLDEN_EVAL_SCOPE_LABELS,
  GOLDEN_LABEL_MODE_LABELS,
  GOLDEN_SPLITS,
  GOLDEN_SPLIT_LABELS,
  GOLDEN_STRATA,
  GOLDEN_STRATUM_LABELS,
  GOLDEN_ITEM_STATUSES,
  GOLDEN_ITEM_STATUS_LABELS,
  GOLDEN_EVIDENCE_STATUS_LABELS,
  GOLDEN_TRUTH_VERDICT_LABELS,
  TEST_CASE_MODULES,
  TEST_CASE_MODULE_LABELS,
  type GoldenEvidenceSummary,
  type GoldenItem,
  type GoldenItemStatus,
} from '@shared/api.interface';
import GoldenDiffTable from './components/GoldenDiffTable';
import GoldenEvalProgress from './components/GoldenEvalProgress';
import GoldenEvidenceView from './components/GoldenEvidenceView';
import GoldenLabelForm from './components/GoldenLabelForm';
import GoldenMetricsCard from './components/GoldenMetricsCard';

const EMPTY_ITEMS: GoldenItem[] = [];
const EMPTY_RUNS = [];

const percent = (value: number | null): string =>
  value === null ? '—' : `${(value * 100).toFixed(1)}%`;

const statusTone = (status: GoldenItemStatus): string => {
  if (status === 'adjudicated') return 'border-status-pass/40 bg-status-pass/10 text-status-pass';
  if (status === 'labeled') return 'border-status-running/40 bg-status-running/10 text-status-running';
  if (status === 'partial') return 'border-status-error/40 bg-status-error/10 text-status-error';
  return 'border-border bg-muted text-muted-foreground';
};

const GoldenPage = () => {
  const itemsQuery = useGoldenItems();
  const agreementQuery = useGoldenAgreement();
  const evalRunsQuery = useGoldenEvalRuns();
  const evidenceStart = useGoldenEvidenceStart();
  const evidenceStep = useGoldenEvidenceStep();
  const sample = useGoldenSample();
  const reset = useGoldenReset();
  const [scanSummary, setScanSummary] = useState<GoldenEvidenceSummary | null>(
    null,
  );
  const [scanBusy, setScanBusy] = useState(false);
  const [split, setSplit] = useState('all');
  const [stratum, setStratum] = useState('all');
  const [status, setStatus] = useState('all');
  const [module, setModule] = useState('all');
  const [labelMode, setLabelMode] = useState('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [compareRunId, setCompareRunId] = useState<string | null>(null);
  const itemQuery = useGoldenItem(selectedId);
  const runs = evalRunsQuery.data?.items ?? EMPTY_RUNS;
  const metricsQuery = useGoldenMetrics(selectedRunId, compareRunId);
  const items = itemsQuery.data?.items ?? EMPTY_ITEMS;
  const progress = itemsQuery.data?.progress;
  const agreement = agreementQuery.data;
  const filteredItems = useMemo(
    () =>
      items.filter((item) => {
        if (split !== 'all' && item.split !== split) return false;
        if (stratum !== 'all' && item.stratum !== stratum) return false;
        if (status !== 'all' && item.status !== status) return false;
        if (module !== 'all' && item.module !== module) return false;
        if (labelMode !== 'all' && item.labelMode !== labelMode) return false;
        return true;
      }),
    [items, split, stratum, status, module, labelMode],
  );

  useEffect(() => {
    if (!selectedRunId && runs.length > 0) {
      setSelectedRunId(runs[0].id);
    }
  }, [runs, selectedRunId]);

  const runEvidenceScan = async (): Promise<void> => {
    setScanBusy(true);
    try {
      const started = await evidenceStart.mutateAsync();
      setScanSummary(started.summary);
      let checked = started.checked;
      let pending = started.pending;
      while (pending > 0) {
        const step = await evidenceStep.mutateAsync();
        setScanSummary(step.summary);
        if (step.checked <= checked) {
          toast.error('截图核实没有推进，请稍后重试');
          break;
        }
        checked = step.checked;
        if (step.done) break;
        pending = step.total - step.checked;
      }
      toast.success('截图凭据核实完成');
      void itemsQuery.refetch();
    } catch (error) {
      toast.error(getApiErrorMessage(error, '截图核实失败'));
    } finally {
      setScanBusy(false);
    }
  };

  const handleSample = async (): Promise<void> => {
    try {
      const result = await sample.mutateAsync();
      toast.success(`已生成 ${result.created} 条样本`);
      void itemsQuery.refetch();
      void agreementQuery.refetch();
    } catch (error) {
      toast.error(getApiErrorMessage(error, '抽样失败'));
    }
  };

  const handleReset = async (): Promise<void> => {
    if (!selectedId) return;
    try {
      await reset.mutateAsync(selectedId);
      toast.success('已清除标注');
      setConfirmReset(false);
      void itemsQuery.refetch();
      void agreementQuery.refetch();
      void itemQuery.refetch();
    } catch (error) {
      toast.error(getApiErrorMessage(error, '清除标注失败'));
    }
  };

  const downloadCsv = async (): Promise<void> => {
    try {
      const blob = await fetchGoldenExportBlob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'golden-set.csv';
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      toast.error(getApiErrorMessage(error, '导出 CSV 失败'));
    }
  };

  const clearFilters = (): void => {
    setSplit('all');
    setStratum('all');
    setStatus('all');
    setModule('all');
    setLabelMode('all');
  };

  const detail = itemQuery.data;

  return (
    <div className="space-y-5">
      <header className="space-y-1.5">
        <h1 className="font-display text-[24px] leading-tight font-semibold">
          金标准校准
        </h1>
        <p className="max-w-[82ch] text-[13px] leading-relaxed text-muted-foreground">
          冻结 40 条真实运行快照，先盲标，再仲裁出唯一真值；在同一个快照上比较规则与 LLM
          复核，所有指标都带 n/N 与 Wilson 区间。
        </p>
      </header>

      <section className="space-y-3 rounded-lg border border-border bg-card p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-display text-[16px] font-semibold">样本与证据</h2>
            <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
              先核实截图实存，再抽样；缺证据的取证用例不进入 40 条，纯文本 Q 级问答可仅凭回答标注。
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => void runEvidenceScan()}
              disabled={scanBusy}
            >
              {scanBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <ShieldCheck className="h-3.5 w-3.5" />
              )}
              核实截图凭据
            </Button>
            <Button
              size="sm"
              onClick={() => void handleSample()}
              disabled={Boolean(sample.isPending) || items.length > 0}
            >
              {sample.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : null}
              生成 40 条快照
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void downloadCsv()}>
              <Download className="h-3.5 w-3.5" />
              导出 CSV
            </Button>
          </div>
        </div>

        {scanSummary ? (
          <div className="grid gap-2 text-[11px] sm:grid-cols-5">
            {[
              ['全部', scanSummary.total],
              ['完整', scanSummary.full],
              ['部分', scanSummary.partial],
              ['纯文本', scanSummary.text_only],
              ['缺失', scanSummary.missing],
            ].map(([label, value]) => (
              <div key={label} className="rounded-md border border-border px-3 py-2">
                <p className="text-muted-foreground">{label}</p>
                <p className="tnum mt-1 text-[18px] font-semibold">{value}</p>
              </div>
            ))}
          </div>
        ) : null}

        {progress ? (
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-border pt-3 text-[11px] text-muted-foreground">
            <span className="tnum">
              已定标 <b className="text-foreground">{progress.adjudicated}</b>/
              {progress.total}
            </span>
            <span className="tnum">异人双标 {progress.dual}</span>
            <span className="tnum">单人定标 {progress.single}</span>
            <span className="tnum">同人双标 {progress.samePersonDual}</span>
            <span className="tnum">κ {percent(agreement?.kappa ?? progress.kappa)}</span>
            {progress.total > 0 ? (
              <div className="min-w-[160px] flex-1">
                <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full rounded-full bg-primary"
                    style={{
                      width: `${(progress.adjudicated / progress.total) * 100}%`,
                    }}
                  />
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {items.length === 0 ? (
          <p className="rounded-md border border-dashed border-border px-3 py-5 text-[12px] text-muted-foreground">
            还没有金标准样本。先运行截图核实，再生成 40 条快照；样本生成后会锁定，重建仅在全未标注时允许。
          </p>
        ) : null}

        <details className="rounded-md border border-border bg-muted/20 p-3 text-[11px] leading-relaxed text-muted-foreground">
          <summary className="cursor-pointer font-medium text-foreground">
            标注指南（五要素）
          </summary>
          <ol className="mt-2 list-decimal space-y-1 pl-5">
            <li>先从问题拆出对象、指标/状态、范围、清单和时长要求。</li>
            <li>证据组合：完整/部分截图；纯文本 Q 级可只看回答；强取证缺失才可判不支持。</li>
            <li>Pass：要求项都有具体信息且无矛盾；Fail：答非所问、空话、明确未完成。</li>
            <li>Fail 原因：答非所问、空话、关键项缺失、自相矛盾、其他。</li>
            <li>第三标签：系统能力不支持，或取证缺失；不要用“猜不到”代替证据判断。</li>
          </ol>
        </details>
      </section>

      {itemsQuery.isLoading ? (
        <div className="space-y-2 rounded-lg border border-border bg-card p-4">
          {Array.from({ length: 6 }).map((_, index) => (
            <Skeleton key={index} className="h-10 w-full" />
          ))}
        </div>
      ) : null}
      {itemsQuery.isError ? (
        <div className="flex items-center gap-2 rounded-lg border border-border bg-card px-4 py-5 text-[12px] text-status-fail">
          <AlertTriangle className="h-4 w-4" />
          {getApiErrorMessage(itemsQuery.error, '金标准列表读取失败')}
          <Button size="sm" variant="ghost" onClick={() => void itemsQuery.refetch()}>
            重试
          </Button>
        </div>
      ) : null}

      {items.length > 0 ? (
        <section className="space-y-3">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <h2 className="font-display text-[16px] font-semibold">样本工作区</h2>
              <p className="mt-1 text-[11px] text-muted-foreground">
                当前筛选 {filteredItems.length}/{items.length} 条；点击问题或标注按钮打开证据与标注面板。
              </p>
            </div>
            <Button size="sm" variant="ghost" onClick={clearFilters}>
              清除筛选
            </Button>
          </div>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
            <FilterSelect
              label="数据集"
              value={split}
              onChange={setSplit}
              options={[
                { value: 'all', label: '全部数据集' },
                ...GOLDEN_SPLITS.map((value) => ({
                  value,
                  label: GOLDEN_SPLIT_LABELS[value],
                })),
              ]}
            />
            <FilterSelect
              label="分层"
              value={stratum}
              onChange={setStratum}
              options={[
                { value: 'all', label: '全部分层' },
                ...GOLDEN_STRATA.map((value) => ({
                  value,
                  label: GOLDEN_STRATUM_LABELS[value],
                })),
              ]}
            />
            <FilterSelect
              label="状态"
              value={status}
              onChange={setStatus}
              options={[
                { value: 'all', label: '全部状态' },
                ...GOLDEN_ITEM_STATUSES.map((value) => ({
                  value,
                  label: GOLDEN_ITEM_STATUS_LABELS[value],
                })),
              ]}
            />
            <FilterSelect
              label="模块"
              value={module}
              onChange={setModule}
              options={[
                { value: 'all', label: '全部模块' },
                ...TEST_CASE_MODULES.map((value) => ({
                  value,
                  label: TEST_CASE_MODULE_LABELS[value],
                })),
              ]}
            />
            <FilterSelect
              label="标注方式"
              value={labelMode}
              onChange={setLabelMode}
              options={[
                { value: 'all', label: '全部方式' },
                { value: 'dual', label: GOLDEN_LABEL_MODE_LABELS.dual },
                { value: 'single', label: GOLDEN_LABEL_MODE_LABELS.single },
              ]}
            />
          </div>

          <div className="overflow-x-auto rounded-lg border border-border bg-card">
            <table className="w-full min-w-[880px] border-collapse text-left text-[12px]">
              <thead>
                <tr className="border-b border-border bg-muted/40 text-[11px] text-muted-foreground">
                  <th className="px-3 py-2.5 font-medium">编号</th>
                  <th className="px-3 py-2.5 font-medium">问题</th>
                  <th className="px-3 py-2.5 font-medium">分层 / 集</th>
                  <th className="px-3 py-2.5 font-medium">证据</th>
                  <th className="px-3 py-2.5 font-medium">状态</th>
                  <th className="px-3 py-2.5 font-medium">真值</th>
                  <th className="px-3 py-2.5 font-medium">操作</th>
                </tr>
              </thead>
              <tbody>
                {filteredItems.map((item) => (
                  <tr key={item.id} className="border-b border-border/60 last:border-0">
                    <td className="tnum px-3 py-2.5">Q{item.seq}</td>
                    <td className="max-w-[380px] px-3 py-2.5">
                      <button
                        type="button"
                        className="line-clamp-2 text-left hover:text-primary"
                        onClick={() => setSelectedId(item.id)}
                      >
                        {item.question}
                      </button>
                    </td>
                    <td className="px-3 py-2.5 text-[11px] text-muted-foreground">
                      {GOLDEN_STRATUM_LABELS[item.stratum]} ·{' '}
                      {GOLDEN_SPLIT_LABELS[item.split]}
                    </td>
                    <td className="px-3 py-2.5 text-[11px] text-muted-foreground">
                      {GOLDEN_EVIDENCE_STATUS_LABELS[item.evidenceStatus]}
                      {item.artifactCount > 0 ? ` · ${item.artifactCount} 张` : ''}
                    </td>
                    <td className="px-3 py-2.5">
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] ${statusTone(item.status)}`}
                      >
                        {GOLDEN_ITEM_STATUS_LABELS[item.status]}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-[11px]">
                      {item.truthVerdict
                        ? GOLDEN_TRUTH_VERDICT_LABELS[item.truthVerdict]
                        : '—'}
                    </td>
                    <td className="px-3 py-2.5">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setSelectedId(item.id)}
                      >
                        标注 / 查看
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {filteredItems.length === 0 ? (
              <p className="px-4 py-6 text-center text-[12px] text-muted-foreground">
                没有匹配当前筛选的样本。
              </p>
            ) : null}
          </div>
        </section>
      ) : null}

      {items.length > 0 ? (
        <>
          <GoldenEvalProgress
            runs={runs}
            selectedRunId={selectedRunId}
            onSelectRun={setSelectedRunId}
            onChanged={() => {
              void evalRunsQuery.refetch();
              void metricsQuery.refetch();
            }}
            filteredItemIds={filteredItems.map((item) => item.id)}
          />
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <h2 className="font-display text-[16px] font-semibold">评测看板</h2>
              <p className="mt-1 text-[11px] text-muted-foreground">
                AI 与规则共用同一批冻结真值；置信区间按 Wilson 95%，不把 review/error 混入二分类分母。
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Select
                value={compareRunId ?? 'none'}
                onValueChange={(value) =>
                  setCompareRunId(value === 'none' ? null : value)
                }
              >
                <SelectTrigger className="h-8 w-[240px] text-[12px]" aria-label="选择对照评测批次">
                  <SelectValue placeholder="选择对照批次" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">不对比</SelectItem>
                  {runs
                    .filter((run) => run.id !== selectedRunId)
                    .map((run) => (
                      <SelectItem key={run.id} value={run.id}>
                        {run.promptVersion} · {GOLDEN_EVAL_SCOPE_LABELS[run.scope]} ·{' '}
                        {run.done}/{run.total}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
              <Button
                size="sm"
                variant="outline"
                onClick={() => void metricsQuery.refetch()}
              >
                <RefreshCw className="h-3.5 w-3.5" />
                刷新
              </Button>
            </div>
          </div>
          {!selectedRunId ? (
            <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-[12px] text-muted-foreground">
              先发起一次分片评测，或从上方选择一个已有评测批次。
            </p>
          ) : null}
          {metricsQuery.isLoading ? (
            <div className="space-y-2 rounded-lg border border-border bg-card p-4">
              <Skeleton className="h-8 w-1/3" />
              <Skeleton className="h-40 w-full" />
            </div>
          ) : null}
          {metricsQuery.isError ? (
            <p className="rounded-lg border border-border bg-card px-4 py-5 text-[12px] text-status-fail">
              {getApiErrorMessage(metricsQuery.error, '评测指标读取失败')}
            </p>
          ) : null}
          {metricsQuery.data ? (
            <>
              <GoldenMetricsCard
                metrics={metricsQuery.data.metrics}
                title={`${metricsQuery.data.run.promptVersion} · ${GOLDEN_EVAL_SCOPE_LABELS[metricsQuery.data.run.scope]}`}
              />
              <GoldenDiffTable
                rows={metricsQuery.data.diff}
                fixed={metricsQuery.data.fixed}
                broken={metricsQuery.data.broken}
                holdoutRegression={metricsQuery.data.holdoutRegression}
              />
            </>
          ) : null}
        </>
      ) : null}

      <Dialog open={Boolean(selectedId)} onOpenChange={(open) => !open && setSelectedId(null)}>
        <DialogContent className="max-h-[92vh] w-[min(1120px,94vw)] max-w-none overflow-hidden p-0">
          <div className="flex max-h-[92vh] flex-col">
            <DialogHeader className="border-b border-border px-5 py-4 text-left">
              <DialogTitle className="text-[16px]">
                {detail ? `Q${detail.seq} · 样本证据与标注` : '样本详情'}
              </DialogTitle>
              <DialogDescription>
                左侧看提问、完整回答和凭据；右侧提交标签。盲标门禁会在提交后揭示引擎结论。
              </DialogDescription>
            </DialogHeader>
            <div className="min-h-0 flex-1 overflow-y-auto p-5">
              {itemQuery.isLoading ? (
                <div className="space-y-3">
                  <Skeleton className="h-6 w-2/3" />
                  <Skeleton className="h-48 w-full" />
                </div>
              ) : null}
              {itemQuery.isError ? (
                <p className="text-[12px] text-status-fail">
                  {getApiErrorMessage(itemQuery.error, '样本详情读取失败')}
                </p>
              ) : null}
              {detail ? (
                <div className="grid gap-6 lg:grid-cols-[1.25fr_0.75fr]">
                  <GoldenEvidenceView item={detail} />
                  <div className="space-y-4">
                    <GoldenLabelForm
                      key={detail.id}
                      item={detail}
                      onChanged={() => {
                        void itemQuery.refetch();
                        void itemsQuery.refetch();
                        void agreementQuery.refetch();
                      }}
                    />
                    <div className="border-t border-border pt-3">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setConfirmReset(true)}
                      >
                        清除标注
                      </Button>
                    </div>
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmReset} onOpenChange={setConfirmReset}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>清除这条样本的标注？</DialogTitle>
            <DialogDescription>
              会清空 A/B 标签与唯一真值，样本回到待标注状态。正式盲标开始后请勿用于已定标结果。
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setConfirmReset(false)}>
              取消
            </Button>
            <Button
              variant="destructive"
              onClick={() => void handleReset()}
              disabled={reset.isPending}
            >
              {reset.isPending ? '清除中' : '确认清除'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
};

const FilterSelect = ({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: Array<{ value: string; label: string }>;
}) => (
  <div className="space-y-1">
    <Label className="text-[11px] text-muted-foreground">{label}</Label>
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="h-8 text-[12px]" aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  </div>
);

export default GoldenPage;
