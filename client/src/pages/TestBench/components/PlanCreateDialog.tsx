import { useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, Gauge, Play } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@client/src/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@client/src/components/ui/dialog';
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
import { getApiErrorMessage } from '@client/src/lib/api-error';
import {
  MEM_SOURCE_LABELS,
  formatMb,
} from '@client/src/lib/test-bench-format';
import {
  useCreateTestPlan,
  useTestCapacity,
} from '@client/src/hooks/use-test-bench';
import {
  TEST_BATCH_SCOPES,
  TEST_BATCH_SCOPE_LABELS,
  type StartTestPlanRequest,
} from '@shared/api.interface';

type PlanScope = NonNullable<StartTestPlanRequest['scope']>;

interface PlanCreateDialogProps {
  trigger?: ReactNode;
}

const SEGMENT_SIZE_OPTIONS = [1, 2, 3, 4, 5];

const clampSegmentSize = (value: number | undefined): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 3;
  return Math.min(5, Math.max(1, Math.round(value)));
};

const PlanCreateDialog = ({ trigger }: PlanCreateDialogProps) => {
  const navigate = useNavigate();
  const capacityQuery = useTestCapacity();
  const createPlan = useCreateTestPlan();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [scope, setScope] = useState<PlanScope>('all');
  const [rangeStart, setRangeStart] = useState('1');
  const [rangeEnd, setRangeEnd] = useState('5');
  const [segmentSizeText, setSegmentSizeText] = useState<string | null>(null);
  const [roundsText, setRoundsText] = useState('1');
  const [maxAutoResumeText, setMaxAutoResumeText] = useState('2');

  const capacity = capacityQuery.data ?? null;
  const recommendedSegmentSize = clampSegmentSize(
    capacity?.recommendedSegmentSize,
  );
  const segmentSize = clampSegmentSize(
    Number(segmentSizeText ?? recommendedSegmentSize),
  );

  const customSeqs = useMemo(() => {
    if (scope !== 'custom') return null;
    const start = Number(rangeStart);
    const end = Number(rangeEnd);
    if (!Number.isInteger(start) || !Number.isInteger(end)) {
      return { seqs: [] as number[], error: '自定义范围要填整数序号' };
    }
    if (start < 1 || end < 1) {
      return { seqs: [] as number[], error: '序号必须大于 0' };
    }
    if (start > end) {
      return { seqs: [] as number[], error: '起始序号不能大于结束序号' };
    }
    const seqs: number[] = [];
    for (let seq = start; seq <= end; seq += 1) {
      seqs.push(seq);
    }
    return { seqs, error: '' };
  }, [scope, rangeStart, rangeEnd]);

  const handleSubmit = (): void => {
    const rounds = Number(roundsText);
    const maxAutoResume = Number(maxAutoResumeText);
    if (!Number.isInteger(rounds) || rounds < 1) {
      toast.error('轮数至少为 1');
      return;
    }
    if (!Number.isInteger(maxAutoResume) || maxAutoResume < 0) {
      toast.error('自动续跑次数不能为负数');
      return;
    }
    if (scope === 'custom') {
      if (!customSeqs || customSeqs.error) {
        toast.error(customSeqs?.error || '自定义范围不合法');
        return;
      }
      if (customSeqs.seqs.length === 0) {
        toast.error('自定义范围没有可用序号');
        return;
      }
      if (customSeqs.seqs.length > 500) {
        toast.error('自定义范围最多 500 条');
        return;
      }
    }

    const body: StartTestPlanRequest = {
      name: name.trim() ? name.trim() : undefined,
      scope,
      caseSeqs: scope === 'custom' ? customSeqs?.seqs : undefined,
      segmentSize,
      rounds,
      maxAutoResume,
    };

    createPlan.mutate(body, {
      onSuccess: (data) => {
        toast.success(`长跑计划已创建：${data.plan.name}`);
        setOpen(false);
        setName('');
        navigate(`/plans/${data.plan.id}`);
      },
      onError: (error) =>
        toast.error(getApiErrorMessage(error, '发起长跑计划失败')),
    });
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {trigger ?? (
          <Button size="sm" variant="outline" data-ai-section-type="button">
            <Play className="h-3.5 w-3.5" aria-hidden />
            发起长跑计划
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="sm:max-w-[600px]">
        <DialogHeader>
          <DialogTitle>发起长跑计划</DialogTitle>
          <DialogDescription>
            计划按段切出独立批次连续执行：实例更换或内存止损只影响当前段，已完成条目不重跑。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="plan-name">计划名称</Label>
            <Input
              id="plan-name"
              value={name}
              placeholder="留空则自动生成，例如「长跑 11-27 14:00」"
              onChange={(event) => setName(event.target.value)}
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="plan-scope">执行范围</Label>
              <Select
                value={scope}
                onValueChange={(value) => setScope(value as PlanScope)}
              >
                <SelectTrigger id="plan-scope" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TEST_BATCH_SCOPES.filter((item) => item !== 'module').map((item) => (
                    <SelectItem key={item} value={item}>
                      {TEST_BATCH_SCOPE_LABELS[item]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="plan-segment">每段条数</Label>
              <Select
                value={String(segmentSize)}
                onValueChange={(value) => setSegmentSizeText(value)}
              >
                <SelectTrigger id="plan-segment" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SEGMENT_SIZE_OPTIONS.map((item) => (
                    <SelectItem key={item} value={String(item)}>
                      {item} 条
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                推荐 {recommendedSegmentSize} 条
                {capacity?.reason ? `：${capacity.reason}` : ''}
              </p>
            </div>
          </div>

          {scope === 'custom' ? (
            <div className="space-y-1.5">
              <Label>连续序号区间</Label>
              <div className="flex items-center gap-2">
                <Input
                  type="number"
                  min={1}
                  value={rangeStart}
                  aria-label="起始序号"
                  onChange={(event) => setRangeStart(event.target.value)}
                />
                <span className="text-[12px] text-muted-foreground">至</span>
                <Input
                  type="number"
                  min={1}
                  value={rangeEnd}
                  aria-label="结束序号"
                  onChange={(event) => setRangeEnd(event.target.value)}
                />
              </div>
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                {customSeqs?.error
                  ? customSeqs.error
                  : `将执行 seq ${rangeStart}–${rangeEnd}，共 ${customSeqs?.seqs.length ?? 0} 条；只接受连续序号。`}
              </p>
            </div>
          ) : null}

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="plan-rounds">轮数</Label>
              <Input
                id="plan-rounds"
                type="number"
                min={1}
                value={roundsText}
                onChange={(event) => setRoundsText(event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="plan-auto-resume">自动续跑次数</Label>
              <Input
                id="plan-auto-resume"
                type="number"
                min={0}
                value={maxAutoResumeText}
                onChange={(event) => setMaxAutoResumeText(event.target.value)}
              />
            </div>
          </div>

          <div className="space-y-2 rounded-md border border-border/70 bg-muted/20 px-3 py-2.5">
            <div className="flex flex-wrap items-center gap-2 text-[12px]">
              <Gauge className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
              <span className="font-medium">实例容量</span>
              <span className="tnum text-muted-foreground">
                {MEM_SOURCE_LABELS[capacity?.source ?? 'none'] ??
                  capacity?.source}
              </span>
            </div>

            {capacityQuery.isLoading && !capacity ? (
              <div className="space-y-2 pt-1">
                <Skeleton className="h-3 w-3/4" />
                <Skeleton className="h-3 w-1/2" />
              </div>
            ) : null}

            {capacityQuery.isError ? (
              <p className="flex items-center gap-2 text-[11px] leading-relaxed text-status-fail">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden />
                {getApiErrorMessage(capacityQuery.error, '容量读取失败')}
              </p>
            ) : null}

            {capacity ? (
              <>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
                  <span className="tnum">cgroup 上限 {formatMb(capacity.limitMb)}</span>
                  <span className="tnum">当前 {formatMb(capacity.currentMb)}</span>
                  <span className="tnum">匿名内存 {formatMb(capacity.anonMb)}</span>
                </div>
                {capacity.source === 'none' ? (
                  <p className="flex items-start gap-2 rounded-sm border border-status-running/40 bg-status-running/10 px-2 py-1.5 text-[11px] leading-relaxed">
                    <AlertTriangle
                      className="mt-0.5 h-3.5 w-3.5 shrink-0 text-status-running"
                      aria-hidden
                    />
                    <span>未读到 cgroup 上限，按保守值估算段大小。</span>
                  </p>
                ) : null}
                {capacity.samples.length > 0 ? (
                  <p className="tnum text-[11px] text-muted-foreground">
                    历史样本 {capacity.samples.length} 条 · 最近匿名内存峰值{' '}
                    {formatMb(capacity.samples[0].anonPeakMb)}
                  </p>
                ) : null}
              </>
            ) : null}
          </div>

        </div>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => setOpen(false)}
            disabled={createPlan.isPending}
          >
            取消
          </Button>
          <Button
            data-ai-section-type="button"
            onClick={handleSubmit}
            disabled={createPlan.isPending}
          >
            <Play className="h-3.5 w-3.5" aria-hidden />
            {createPlan.isPending ? '提交中' : '创建并开始'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default PlanCreateDialog;
