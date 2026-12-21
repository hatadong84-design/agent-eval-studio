import { useState } from 'react';
import { Loader2, Play, RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@client/src/components/ui/button';
import { Input } from '@client/src/components/ui/input';
import { Label } from '@client/src/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@client/src/components/ui/select';
import { Skeleton } from '@client/src/components/ui/skeleton';
import {
  GOLDEN_EVAL_ENGINE_LABELS,
  GOLDEN_EVAL_ENGINES,
  GOLDEN_EVAL_SCOPE_LABELS,
  GOLDEN_EVAL_SCOPES,
  type GoldenEvalEngineMode,
  type GoldenEvalRun,
  type GoldenEvalScope,
} from '@shared/api.interface';
import {
  useGoldenEvalRetry,
  useGoldenEvalStart,
  useGoldenEvalStep,
  useGoldenPromptSnapshot,
} from '@client/src/hooks/use-test-bench';
import { getApiErrorMessage } from '@client/src/lib/api-error';

interface GoldenEvalProgressProps {
  runs: GoldenEvalRun[];
  selectedRunId: string | null;
  onSelectRun: (id: string) => void;
  onChanged: () => void;
  filteredItemIds: string[];
}

const GoldenEvalProgress = ({
  runs,
  selectedRunId,
  onSelectRun,
  onChanged,
  filteredItemIds,
}: GoldenEvalProgressProps) => {
  const [promptVersion, setPromptVersion] = useState('v2-diag-ucause');
  const [scope, setScope] = useState<GoldenEvalScope>('dev');
  const [engines, setEngines] = useState<GoldenEvalEngineMode>('both');
  const [busy, setBusy] = useState(false);
  const [failedSeqs, setFailedSeqs] = useState<number[]>([]);
  const snapshot = useGoldenPromptSnapshot();
  const start = useGoldenEvalStart();
  const step = useGoldenEvalStep();
  const retry = useGoldenEvalRetry();
  const selectedRun = runs.find((run) => run.id === selectedRunId) ?? null;
  const progress =
    selectedRun && selectedRun.total > 0
      ? Math.round((selectedRun.done / selectedRun.total) * 100)
      : 0;

  const advance = async (runId: string): Promise<void> => {
    let guard = 0;
    let currentFailed: number[] = [];
    while (guard < 100) {
      guard += 1;
      const result = await step.mutateAsync({
        runId,
        body: { limit: 4 },
      });
      if (result.failedSeqs.length > 0) {
        currentFailed = Array.from(new Set([...currentFailed, ...result.failedSeqs]));
        setFailedSeqs(currentFailed);
      }
      if (result.done) {
        toast.success('分片评测完成');
        break;
      }
      if (result.processed === 0) {
        toast.error('评测没有推进，请重试或检查条目状态');
        break;
      }
    }
    onChanged();
  };

  const handleStart = async (): Promise<void> => {
    if (scope === 'items' && filteredItemIds.length === 0) {
      toast.error('当前筛选没有可评测条目');
      return;
    }
    setBusy(true);
    setFailedSeqs([]);
    try {
      const result = await start.mutateAsync({
        promptVersion: promptVersion.trim(),
        scope,
        engines,
        ...(scope === 'items' ? { itemIds: filteredItemIds } : {}),
      });
      onSelectRun(result.runId);
      await advance(result.runId);
    } catch (error) {
      toast.error(getApiErrorMessage(error, '启动评测失败'));
    } finally {
      setBusy(false);
    }
  };

  const handleContinue = async (): Promise<void> => {
    if (!selectedRun) return;
    setBusy(true);
    try {
      await advance(selectedRun.id);
    } catch (error) {
      toast.error(getApiErrorMessage(error, '继续评测失败'));
    } finally {
      setBusy(false);
    }
  };

  const handleRetry = async (): Promise<void> => {
    if (!selectedRun || failedSeqs.length === 0) return;
    setBusy(true);
    try {
      await retry.mutateAsync({ runId: selectedRun.id, seqs: failedSeqs });
      setFailedSeqs([]);
      await advance(selectedRun.id);
    } catch (error) {
      toast.error(getApiErrorMessage(error, '重试失败条目失败'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-4 rounded-lg border border-border bg-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-display text-[16px] font-semibold">分片评测</h2>
          <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
            每轮最多 4 条，前端驱动，避免单次请求超时；中断后可继续。
          </p>
        </div>
        {snapshot.data ? (
          <p className="tnum max-w-[380px] text-right text-[10px] leading-relaxed text-muted-foreground">
            prompt {snapshot.data.promptVersion} · sha{' '}
            {snapshot.data.promptSha256.slice(0, 12)}…
          </p>
        ) : null}
      </div>

      {snapshot.isLoading ? <Skeleton className="h-4 w-48" /> : null}
      {snapshot.isError ? (
        <p className="text-[11px] text-status-fail">
          {getApiErrorMessage(snapshot.error, 'Prompt 快照读取失败')}
        </p>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-3">
        <div className="space-y-1.5">
          <Label htmlFor="golden-prompt-version">Prompt 版本</Label>
          <Input
            id="golden-prompt-version"
            value={promptVersion}
            onChange={(event) => setPromptVersion(event.target.value)}
            className="h-9 text-[12px]"
            placeholder="v1 / v2"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="golden-scope">评测范围</Label>
          <Select
            value={scope}
            onValueChange={(value) => setScope(value as GoldenEvalScope)}
          >
            <SelectTrigger id="golden-scope">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {GOLDEN_EVAL_SCOPES.map((value) => (
                <SelectItem key={value} value={value}>
                  {GOLDEN_EVAL_SCOPE_LABELS[value]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="golden-engines">引擎</Label>
          <Select
            value={engines}
            onValueChange={(value) => setEngines(value as GoldenEvalEngineMode)}
          >
            <SelectTrigger id="golden-engines">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {GOLDEN_EVAL_ENGINES.map((value) => (
                <SelectItem key={value} value={value}>
                  {GOLDEN_EVAL_ENGINE_LABELS[value]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => void handleStart()} disabled={busy}>
          {busy ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Play className="h-3.5 w-3.5" />
          )}
          开始新评测
        </Button>
        <Select
          value={selectedRunId ?? undefined}
          onValueChange={onSelectRun}
        >
          <SelectTrigger className="h-8 w-[250px] text-[12px]" aria-label="选择评测批次">
            <SelectValue placeholder="选择评测批次" />
          </SelectTrigger>
          <SelectContent>
            {runs.map((run) => (
              <SelectItem key={run.id} value={run.id}>
                {run.promptVersion} · {run.scope} · {run.status} · {run.done}/
                {run.total}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {selectedRun?.status === 'running' ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => void handleContinue()}
            disabled={busy}
          >
            继续推进
          </Button>
        ) : null}
        {failedSeqs.length > 0 ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => void handleRetry()}
            disabled={busy}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            重试失败项
          </Button>
        ) : null}
      </div>

      {selectedRun ? (
        <div className="space-y-2">
          <div className="flex items-center justify-between text-[11px] text-muted-foreground">
            <span>
              {selectedRun.status === 'done' ? '已完成' : '进行中'} · {selectedRun.done}/
              {selectedRun.total}
            </span>
            <span className="tnum">{progress}%</span>
          </div>
          <div
            className="h-1.5 overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-label="金标准评测进度"
            aria-valuemin={0}
            aria-valuemax={selectedRun.total}
            aria-valuenow={selectedRun.done}
          >
            <div
              className="h-full rounded-full bg-primary transition-all"
              style={{ width: `${progress}%` }}
            />
          </div>
          {selectedRun.failed > 0 ? (
            <p className="text-[11px] text-status-fail">
              {selectedRun.failed} 个引擎结果失败；可重试，指标会从分母中剔除。
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
};

export default GoldenEvalProgress;
