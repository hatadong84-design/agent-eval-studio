import { useMemo, useState } from 'react';
import {
  Archive,
  CheckCircle2,
  Database,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@client/src/components/ui/alert-dialog';
import { Badge } from '@client/src/components/ui/badge';
import { Button } from '@client/src/components/ui/button';
import { Checkbox } from '@client/src/components/ui/checkbox';
import { Skeleton } from '@client/src/components/ui/skeleton';
import { getApiErrorMessage } from '@client/src/lib/api-error';
import { formatTime, shortId } from '@client/src/lib/test-bench-format';
import {
  useBulkMarkDevTest,
  useExecuteTestArchive,
  useSuspectedDevBatches,
  useTestArchivePreview,
} from '@client/src/hooks/use-test-bench';
import type { TestBatch } from '@shared/api.interface';

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
};

const DataLifecycleCard = () => {
  const suspectsQuery = useSuspectedDevBatches();
  const preview = useTestArchivePreview();
  const execute = useExecuteTestArchive();
  const bulkMark = useBulkMarkDevTest();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [lastResult, setLastResult] = useState<string | null>(null);
  const suspects: TestBatch[] = suspectsQuery.data?.items ?? [];
  const plan = preview.data ?? null;
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const toggleSuspect = (id: string, checked: boolean): void => {
    setSelectedIds((current) =>
      checked
        ? Array.from(new Set([...current, id]))
        : current.filter((item) => item !== id),
    );
  };

  const handlePreview = (): void => {
    preview.mutate(undefined, {
      onError: (error) =>
        toast.error(getApiErrorMessage(error, '归档预演失败')),
    });
  };

  const handleExecute = (): void => {
    if (!plan) return;
    execute.mutate(
      { planHash: plan.planHash, limit: 20 },
      {
        onSuccess: (data) => {
          setConfirmOpen(false);
          setLastResult(
            `已归档 ${data.processedBatchCount} 批，释放 ${formatBytes(data.releasedBytes)}`,
          );
          toast.success(
            `已归档 ${data.processedBatchCount} 批，释放 ${formatBytes(data.releasedBytes)}`,
          );
          preview.mutate(undefined, {
            onError: (error) =>
              toast.error(getApiErrorMessage(error, '刷新预演失败')),
          });
        },
        onError: (error) => {
          setConfirmOpen(false);
          toast.error(getApiErrorMessage(error, '归档执行失败'));
        },
      },
    );
  };

  const handleBulkMark = (): void => {
    if (selectedIds.length === 0) return;
    bulkMark.mutate(selectedIds, {
      onSuccess: (data) => {
        setSelectedIds([]);
        toast.success(`已把 ${data.updated} 个历史小批次标记为开发自测`);
      },
      onError: (error) =>
        toast.error(getApiErrorMessage(error, '批量标记失败')),
    });
  };

  return (
    <section className="space-y-4">
      <header className="space-y-1">
        <div className="flex items-center gap-2">
          <Database className="h-4 w-4 text-muted-foreground" aria-hidden />
          <h2 className="font-display text-[18px] font-semibold">数据生命周期</h2>
        </div>
        <p className="text-[12px] leading-relaxed text-muted-foreground">
          正式回归批次保留 30 天，开发自测保留 7 天；只清理数据库内联截图与报告正文，不删除批次、判定和统计摘要。平台文件对象保留不删；定时归档默认关闭。
        </p>
      </header>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="space-y-3 rounded-lg border border-border bg-card p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Archive className="h-4 w-4 text-muted-foreground" aria-hidden />
              <h3 className="text-[13px] font-medium">冷数据预演与归档</h3>
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={handlePreview}
              disabled={preview.isPending}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${preview.isPending ? 'animate-spin' : ''}`}
                aria-hidden
              />
              {preview.isPending ? '预演中' : '预演可归档批次'}
            </Button>
          </div>

          {lastResult ? (
            <p className="rounded-md border border-status-pass/30 bg-status-pass/5 px-3 py-2 text-[11px] text-status-pass">
              {lastResult}
            </p>
          ) : null}

          {preview.isError ? (
            <p className="text-[12px] text-status-fail">
              {getApiErrorMessage(preview.error, '归档预演失败')}
            </p>
          ) : null}

          {plan ? (
            <>
              <div className="grid grid-cols-2 gap-2 text-[12px] sm:grid-cols-4">
                <div className="rounded-md bg-muted/30 px-2.5 py-2">
                  <p className="text-[10px] text-muted-foreground">候选批次</p>
                  <p className="tnum mt-0.5 font-medium">{plan.candidateBatchCount}</p>
                </div>
                <div className="rounded-md bg-muted/30 px-2.5 py-2">
                  <p className="text-[10px] text-muted-foreground">预计释放</p>
                  <p className="tnum mt-0.5 font-medium">{plan.estimatedMb} MB</p>
                </div>
                <div className="rounded-md bg-muted/30 px-2.5 py-2">
                  <p className="text-[10px] text-muted-foreground">内联截图</p>
                  <p className="tnum mt-0.5 font-medium">{plan.inlineArtifactCount}</p>
                </div>
                <div className="rounded-md bg-muted/30 px-2.5 py-2">
                  <p className="text-[10px] text-muted-foreground">报告正文</p>
                  <p className="tnum mt-0.5 font-medium">{plan.reportCount}</p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                <Badge variant="outline" className="text-[10px]">
                  最近 {plan.policy.keepRecentOfficial} 批正式批次保护
                </Badge>
                <Badge variant="outline" className="text-[10px]">
                  <ShieldCheck className="mr-1 h-3 w-3" aria-hidden />
                  金标准保护 {plan.goldenProtectedBatchCount} 批 /{' '}
                  {plan.goldenProtectedArtifactCount} 张
                </Badge>
                <span>单次最多 {plan.policy.maxBatchesPerRun} 批</span>
              </div>

              {plan.candidateBatchCount > 0 ? (
                <Button
                  size="sm"
                  variant="destructive"
                  onClick={() => setConfirmOpen(true)}
                  disabled={execute.isPending}
                >
                  <Archive className="h-3.5 w-3.5" aria-hidden />
                  {execute.isPending
                    ? '归档中'
                    : `执行归档（最多 ${plan.policy.maxBatchesPerRun} 批）`}
                </Button>
              ) : (
                <p className="rounded-md border border-dashed border-border px-3 py-2 text-[12px] text-muted-foreground">
                  当前没有满足 30 / 7 天条件且可释放内联载荷的批次。
                </p>
              )}

              {plan.items.length > 0 ? (
                <ul className="max-h-48 space-y-1 overflow-auto pr-1 text-[11px]">
                  {plan.items.slice(0, 10).map((item) => (
                    <li
                      key={item.batchId}
                      className="flex items-center gap-2 rounded-md border border-border/70 px-2 py-1.5"
                    >
                      <span className="tnum text-muted-foreground">
                        {item.batchLabel || shortId(item.batchId)}
                      </span>
                      <span className="text-muted-foreground">
                        {item.runType === 'dev_test' ? '自测' : '正式'} ·{' '}
                        {item.ageDays} 天
                      </span>
                      <span className="tnum ml-auto">{formatBytes(item.estimatedBytes)}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </>
          ) : (
            <p className="rounded-md border border-dashed border-border px-3 py-2 text-[12px] text-muted-foreground">
              先做一次只读预演；预演不会修改任何批次或截图。
            </p>
          )}
        </section>

        <section className="space-y-3 rounded-lg border border-border bg-card p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-muted-foreground" aria-hidden />
              <h3 className="text-[13px] font-medium">疑似自测小批次</h3>
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={handleBulkMark}
              disabled={selectedIds.length === 0 || bulkMark.isPending}
            >
              {bulkMark.isPending
                ? '标记中'
                : `批量标记为自测（${selectedIds.length}）`}
            </Button>
          </div>
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            仅列出正式回归中总条数不超过 3 的历史终态批次；勾选后才会写入，不会自动改写任何历史数据。
          </p>

          {suspectsQuery.isLoading ? (
            <div className="space-y-2">
              {Array.from({ length: 3 }).map((_, index) => (
                <Skeleton key={index} className="h-9 w-full" />
              ))}
            </div>
          ) : null}
          {suspectsQuery.isError ? (
            <p className="text-[12px] text-status-fail">
              {getApiErrorMessage(suspectsQuery.error, '疑似批次读取失败')}
            </p>
          ) : null}
          {!suspectsQuery.isLoading && suspects.length === 0 ? (
            <p className="rounded-md border border-dashed border-border px-3 py-2 text-[12px] text-muted-foreground">
              没有可标记的疑似小批次。
            </p>
          ) : null}
          {suspects.length > 0 ? (
            <ul className="max-h-52 space-y-1 overflow-auto pr-1">
              {suspects.map((batch) => (
                <li
                  key={batch.id}
                  className="flex items-center gap-2 rounded-md border border-border/70 px-2.5 py-2 text-[11px]"
                >
                  <Checkbox
                    checked={selectedSet.has(batch.id)}
                    onCheckedChange={(checked) =>
                      toggleSuspect(batch.id, checked === true)
                    }
                    aria-label={`选择疑似自测批次 ${batch.id}`}
                  />
                  <span className="tnum min-w-0 flex-1 truncate text-muted-foreground">
                    {batch.batchLabel || shortId(batch.id)} · {batch.total} 条 ·{' '}
                    {formatTime(batch.createdAt)}
                  </span>
                  <Badge variant="outline" className="text-[10px]">
                    {batch.origin === 'row' ? '单条运行' : '小批次'}
                  </Badge>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      </div>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认执行冷数据归档？</AlertDialogTitle>
            <AlertDialogDescription>
              将清理最多 {plan?.policy.maxBatchesPerRun ?? 20} 个批次的数据库内联截图与报告正文，
              保留批次、判定、回答和统计摘要。平台文件对象不会被删除，归档后批次只读。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={execute.isPending}>取消</AlertDialogCancel>
            <Button
              variant="destructive"
              onClick={handleExecute}
              disabled={execute.isPending}
            >
              {execute.isPending ? '归档中' : '确认归档'}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
};

export default DataLifecycleCard;
