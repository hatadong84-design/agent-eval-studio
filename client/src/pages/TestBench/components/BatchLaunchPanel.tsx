import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type Ref,
} from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ChevronDown,
  ShieldAlert,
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
import { Button } from '@client/src/components/ui/button';
import { Checkbox } from '@client/src/components/ui/checkbox';
import { Input } from '@client/src/components/ui/input';
import { Label } from '@client/src/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@client/src/components/ui/select';
import { getApiErrorMessage } from '@client/src/lib/api-error';
import {
  useStartTestBatch,
  useStartTestBenchmark,
  useTestCaseGroups,
  useTestBenchmarkDetail,
  useTestBenchmarks,
  useTestCases,
} from '@client/src/hooks/use-test-bench';
import {
  TEST_BATCH_MODEL_PRESETS,
  TEST_BATCH_SCOPES,
  TEST_BATCH_SCOPE_LABELS,
  TEST_REASONING_EFFORT_LABELS,
  TEST_REASONING_EFFORTS,
  TEST_SAFETY_LABELS,
  TEST_SAFETY_LEVELS,
  isTestALevel,
  type TestBatchScope,
  type TestBenchmarkCombo,
  type TestCase,
  type TestReasoningEffort,
  type TestSafety,
} from '@shared/api.interface';

interface ParsedCaseSeqText {
  seqs: number[];
  invalid: string[];
}

const parseCaseSeqText = (value: string): ParsedCaseSeqText => {
  const tokens = value
    .split(/[,，\s]+/)
    .map((item) => item.trim())
    .filter(Boolean);
  const seqs: number[] = [];
  const invalid: string[] = [];
  for (const token of tokens) {
    const match = /^(\d+)(?:-(\d+))?$/.exec(token);
    if (!match) {
      invalid.push(token);
      continue;
    }
    const start = Number(match[1]);
    const end = match[2] ? Number(match[2]) : start;
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 1 ||
      end < 1 ||
      start > end
    ) {
      invalid.push(token);
      continue;
    }
    for (let seq = start; seq <= end; seq += 1) seqs.push(seq);
  }
  return {
    seqs: Array.from(new Set(seqs)).sort((left, right) => left - right),
    invalid,
  };
};

type ModelTone = 'default' | 'warning' | 'danger';

interface ModelRow {
  id: number;
  model: string;
  effort: '' | TestReasoningEffort;
}

const MAX_MODEL_ROWS = 6;
const DEFAULT_MULTI_EFFORT: TestReasoningEffort = 'medium';

const modelToneBoxStyles: Record<ModelTone, CSSProperties | undefined> = {
  default: undefined,
  warning: { borderColor: '#f59e0b', backgroundColor: '#fffdf7' },
  danger: { borderColor: '#dc2626', backgroundColor: '#fffafa' },
};

const modelDangerBoxStyle: CSSProperties = {
  borderColor: '#dc2626',
  backgroundColor: '#fffafa',
};

const modelToneMessageColors: Record<ModelTone, string | undefined> = {
  default: undefined,
  warning: '#b45309',
  danger: '#dc2626',
};

let modelRowIdSeed = 1;

const nextModelRowId = (): number => {
  modelRowIdSeed += 1;
  return modelRowIdSeed;
};

const modelDuplicateKey = (row: ModelRow): string => {
  const model = row.model.trim().toLowerCase();
  if (!model || !row.effort) return '';
  return `${model}|${row.effort}`;
};

const modelOptionClass = (active: boolean): string =>
  `block w-full break-words px-3 py-1.5 text-left text-[12px] ${
    active ? 'bg-[#eff6ff] text-[#1e40af]' : 'text-foreground'
  }`;

interface ModelComboboxProps {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  ariaLabel: string;
  inputId?: string;
  allowDefault?: boolean;
  tone?: ModelTone;
  message?: string;
  inputRef?: Ref<HTMLInputElement>;
}

const ModelCombobox = ({
  value,
  onChange,
  placeholder,
  ariaLabel,
  inputId,
  allowDefault = false,
  tone = 'default',
  message,
  inputRef,
}: ModelComboboxProps) => {
  const listboxId = useId();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);

  const query = value.trim().toLowerCase();
  const matchedModels = TEST_BATCH_MODEL_PRESETS.filter((item) =>
    query ? item.toLowerCase().includes(query) : true,
  );
  const optionCount = matchedModels.length + (allowDefault ? 1 : 0);
  const totalOptions = optionCount + (query ? 1 : 0);

  useEffect(() => {
    if (!open) return undefined;
    const handlePointerDown = (event: MouseEvent): void => {
      const target = event.target;
      if (target instanceof Node && containerRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [open]);

  const commitValue = (next: string): void => {
    onChange(next);
    setOpen(false);
    setActiveIndex(-1);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (totalOptions === 0) return;
      event.preventDefault();
      setOpen(true);
      setActiveIndex((index) => {
        if (index < 0) {
          return event.key === 'ArrowDown' ? 0 : totalOptions - 1;
        }
        const step = event.key === 'ArrowDown' ? 1 : -1;
        return (index + step + totalOptions) % totalOptions;
      });
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (open && activeIndex >= 0 && activeIndex < optionCount) {
        if (allowDefault && activeIndex === 0) {
          commitValue('');
          return;
        }
        const target =
          matchedModels[allowDefault ? activeIndex - 1 : activeIndex];
        if (target) commitValue(target);
        return;
      }
      if (query) {
        commitValue(value.trim());
        return;
      }
      setOpen(false);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      setOpen(false);
      setActiveIndex(-1);
    }
  };

  return (
    <div ref={containerRef} className="relative w-full">
      <Input
        id={inputId}
        ref={inputRef}
        role="combobox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-autocomplete="list"
        aria-label={ariaLabel}
        autoComplete="off"
        className="h-[35px] text-[12px]"
        style={modelToneBoxStyles[tone]}
        value={value}
        placeholder={placeholder}
        onChange={(event) => {
          onChange(event.target.value);
          setOpen(true);
        }}
        onClick={() => setOpen(true)}
        onKeyDown={handleKeyDown}
      />
      {message ? (
        <p
          className="mt-1 text-[11.5px] leading-snug"
          style={{ color: modelToneMessageColors[tone] }}
        >
          {message}
        </p>
      ) : null}
      <div
        id={listboxId}
        role="listbox"
        aria-label={`${ariaLabel}候选`}
        className={`absolute left-0 right-0 top-[calc(100%+4px)] z-[80] origin-top-left overflow-hidden rounded-md border border-border bg-popover shadow-md transition duration-150 ease-out motion-reduce:transform-none motion-reduce:transition-none ${
          open ? 'visible scale-100 opacity-100' : 'invisible scale-95 opacity-0'
        }`}
      >
        <div className="max-h-[200px] overflow-y-auto py-1">
          {allowDefault ? (
            <button
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={value === ''}
              className={modelOptionClass(activeIndex === 0)}
              onMouseDown={(event) => {
                event.preventDefault();
                commitValue('');
              }}
            >
              沿用页面默认（空值）
            </button>
          ) : null}
          {matchedModels.map((item, index) => {
            const itemIndex = allowDefault ? index + 1 : index;
            return (
              <button
                key={item}
                type="button"
                role="option"
                tabIndex={-1}
                aria-selected={value === item}
                className={modelOptionClass(activeIndex === itemIndex)}
                onMouseDown={(event) => {
                  event.preventDefault();
                  commitValue(item);
                }}
              >
                {item}
              </button>
            );
          })}
        </div>
        {query ? (
          <button
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={activeIndex === optionCount}
            className={`${modelOptionClass(
              activeIndex === optionCount,
            )} border-t border-border/60 text-[#2563eb]`}
            onMouseDown={(event) => {
              event.preventDefault();
              commitValue(value.trim());
            }}
          >
            使用手填模型：{value.trim()} · 回车确认
          </button>
        ) : null}
      </div>
    </div>
  );
};

interface BatchLaunchPanelProps {
  workerMode?: boolean;
  workerOnline?: boolean;
  queuedCount?: number;
  canStop?: boolean;
  stopping?: boolean;
  onStop?: () => void;
  canResume?: boolean;
  resuming?: boolean;
  onResume?: () => void;
  onOpenReport?: () => void;
}

const BatchLaunchPanel = ({
  workerMode = false,
  workerOnline = true,
  queuedCount = 0,
  canStop = false,
  stopping = false,
  onStop,
  canResume = false,
  resuming = false,
  onResume,
  onOpenReport,
}: BatchLaunchPanelProps) => {
  const navigate = useNavigate();
  const casesQuery = useTestCases({ pageSize: 200 });
  const groupsQuery = useTestCaseGroups();
  const startBatch = useStartTestBatch();
  const startBenchmark = useStartTestBenchmark();
  const benchmarksQuery = useTestBenchmarks();
  const activeBenchmark = (benchmarksQuery.data?.items ?? []).find(
    (group) => group.status === 'running' || group.status === 'queued',
  );
  const activeBenchmarkDetail = useTestBenchmarkDetail(
    activeBenchmark?.groupId ?? null,
  );
  const activeBenchmarkSlot = activeBenchmarkDetail.data?.slots.find(
    (slot) => slot.status === 'running',
  );
  const location = useLocation();
  const [scope, setScope] = useState<TestBatchScope>('all');
  const [limitMode, setLimitMode] = useState<'0' | '10' | '30' | 'custom' | 'seqs' | 'group'>('0');
  const [caseSeqText, setCaseSeqText] = useState('');
  const [groupId, setGroupId] = useState<string | null>(null);
  const [limitText, setLimitText] = useState<string | null>(null);
  const [safety, setSafety] = useState<TestSafety>('readonly');
  const [dialogOpen, setDialogOpen] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [modelConfigOpen, setModelConfigOpen] = useState(false);
  const [modelRows, setModelRows] = useState<ModelRow[]>([
    { id: 1, model: '', effort: '' },
  ]);
  const [focusRowId, setFocusRowId] = useState<number | null>(null);
  const modelInputRefs = useRef<Map<number, HTMLInputElement>>(new Map());

  useEffect(() => {
    if (new URLSearchParams(location.search).get('benchmark') !== '1') return;
    setModelConfigOpen(true);
    setModelRows((rows) => {
      if (rows.length >= 2) return rows;
      const [first] = rows;
      const head: ModelRow = {
        id: first?.id ?? 1,
        model: first?.model ?? '',
        effort:
          first && first.effort !== '' ? first.effort : DEFAULT_MULTI_EFFORT,
      };
      return [
        head,
        { id: nextModelRowId(), model: '', effort: DEFAULT_MULTI_EFFORT },
      ];
    });
  }, [location.search]);

  const cases = casesQuery.data?.items ?? [];
  const groups = groupsQuery.data?.items ?? [];
  const executableCases = useMemo(
    () => cases.filter((item) => !isTestALevel(item.riskLevel)),
    [cases],
  );
  const contiguousCases = useMemo(() => {
    if (executableCases.length === 0) return [];
    const ordered = [...executableCases].sort((left, right) => left.seq - right.seq);
    const block = [ordered[0]];
    for (const item of ordered.slice(1)) {
      if (item.seq !== block[block.length - 1].seq + 1) break;
      block.push(item);
    }
    return block;
  }, [executableCases]);
  const groupCases = useMemo(
    () => (groupId ? cases.filter((item) => item.groupId === groupId) : []),
    [cases, groupId],
  );
  const groupExecutableCases = useMemo(
    () =>
      groupCases.filter(
        (item) => safety === 'controlled' || !isTestALevel(item.riskLevel),
      ),
    [groupCases, safety],
  );
  const parsedCaseSeqs = useMemo(
    () => parseCaseSeqText(caseSeqText),
    [caseSeqText],
  );
  const customCases = useMemo(() => {
    if (scope !== 'custom') return [] as TestCase[];
    const bySeq = new Map(cases.map((item) => [item.seq, item] as const));
    return parsedCaseSeqs.seqs
      .map((seq) => bySeq.get(seq))
      .filter((item): item is TestCase => item !== undefined);
  }, [cases, parsedCaseSeqs.seqs, scope]);
  const missingSeqs = useMemo(() => {
    if (scope !== 'custom') return [] as number[];
    const existing = new Set(cases.map((item) => item.seq));
    return parsedCaseSeqs.seqs.filter((seq) => !existing.has(seq));
  }, [cases, parsedCaseSeqs.seqs, scope]);
  const selected = useMemo(() => {
    if (scope === 'custom') return customCases;
    if (scope === 'group') {
      return [...groupExecutableCases].sort((left, right) => left.seq - right.seq);
    }
    if (scope === 'all') return contiguousCases;
    if (scope === 'pending') {
      return contiguousCases.filter((item) => item.status === 'pending');
    }
    return contiguousCases.filter((item) =>
      scope === 'review'
        ? item.lastVerdict === 'review'
        : item.lastVerdict === 'fail',
    );
  }, [contiguousCases, customCases, groupExecutableCases, scope]);
  const limit = Math.max(
    1,
    limitText === null ? selected.length : Number(limitText) || 1,
  );
  const runCount = scope === 'custom'
    ? selected.length
    : Math.min(limit, selected.length);
  const displayedLimit = limitText ?? String(Math.max(1, selected.length));
  const blockedCount = executableCases.length - contiguousCases.length;
  const scopeTotal = scope === 'custom'
    ? customCases.length
    : scope === 'group'
      ? groupExecutableCases.length
      : executableCases.length;
  const groupMissing = scope === 'group' && !groupId;
  const hasA = selected
    .slice(0, runCount)
    .some((item) => isTestALevel(item.riskLevel));
  const workerBlocked = workerMode && !workerOnline;
  let launchHint = `已纳入 ${runCount} 条`;
  if (casesQuery.isLoading) {
    launchHint = '正在读取用例库…';
  } else if (groupMissing) {
    launchHint = '先选择用例批次';
  } else if (scope === 'custom' && parsedCaseSeqs.invalid.length > 0) {
    launchHint = `序号格式无效：${parsedCaseSeqs.invalid.slice(0, 3).join('、')}`;
  } else if (scope === 'custom' && parsedCaseSeqs.seqs.length === 0) {
    launchHint = '填写要执行的用例序号';
  } else if (scope === 'custom' && missingSeqs.length > 0) {
    launchHint = `未找到序号：${missingSeqs.slice(0, 5).join('、')}`;
  }

  const singleRow = modelRows[0];
  const isMultiModel = modelRows.length >= 2;
  const incompleteRowCount = modelRows.filter(
    (row) => !row.model.trim() || !row.effort,
  ).length;
  const duplicateMap = useMemo(() => {
    const buckets = new Map<string, number[]>();
    modelRows.forEach((row, index) => {
      const key = modelDuplicateKey(row);
      if (!key) return;
      const existing = buckets.get(key);
      if (existing) existing.push(index);
      else buckets.set(key, [index]);
    });
    const map = new Map<number, number>();
    buckets.forEach((indexes) => {
      if (indexes.length < 2) return;
      indexes.forEach((index) => {
        const partner = indexes.find((candidate) => candidate !== index);
        if (partner !== undefined) map.set(index, partner);
      });
    });
    return map;
  }, [modelRows]);
  const hasDuplicateRows = duplicateMap.size > 0;
  const multiModelReady =
    isMultiModel && incompleteRowCount === 0 && !hasDuplicateRows;

  let modelSummary = '沿用页面默认';
  if (isMultiModel) {
    modelSummary = multiModelReady
      ? `多模型横评：已选 ${modelRows.length} 组（串行）`
      : `多模型横评：${modelRows.length} 组（待完善）`;
  } else {
    const [row] = modelRows;
    if (row && (row.model.trim() || row.effort !== '')) {
      const effortLabel =
        row.effort === ''
          ? '默认强度'
          : TEST_REASONING_EFFORT_LABELS[row.effort];
      modelSummary = `单模型：${row.model.trim() || '默认模型'} · ${effortLabel}`;
    }
  }

  let primaryLabel = '开始执行';
  let primaryHint = launchHint;
  if (isMultiModel) {
    if (hasDuplicateRows) {
      primaryLabel = '存在重复组合';
      primaryHint = '两行模型与推理强度完全一致，请改成不同组合';
    } else if (incompleteRowCount > 0) {
      primaryLabel = `请完善模型（缺 ${incompleteRowCount} 组）`;
      primaryHint = `还有 ${incompleteRowCount} 组待完善`;
    } else {
      primaryLabel = `开始横评（${modelRows.length} 组）`;
      primaryHint = `将串行执行 ${modelRows.length} 组 × ${runCount} 条`;
    }
  }

  let addRowLabel = '+ 添加对比模型';
  if (modelRows.length >= MAX_MODEL_ROWS) {
    addRowLabel = '已达上限（6/6）';
  } else if (isMultiModel) {
    addRowLabel = `+ 添加对比模型（${modelRows.length}/6）`;
  }

  const updateModelRow = (id: number, patch: Partial<ModelRow>): void => {
    setModelRows((rows) =>
      rows.map((row) => (row.id === id ? { ...row, ...patch } : row)),
    );
  };

  const addModelRow = (): void => {
    if (modelRows.length >= MAX_MODEL_ROWS) return;
    const row: ModelRow = {
      id: nextModelRowId(),
      model: '',
      effort: DEFAULT_MULTI_EFFORT,
    };
    setModelRows((rows) => {
      if (rows.length !== 1) return [...rows, row];
      const [first] = rows;
      if (!first || first.effort !== '') return [...rows, row];
      return [{ ...first, effort: DEFAULT_MULTI_EFFORT }, row];
    });
    setFocusRowId(row.id);
  };

  const removeModelRow = (id: number): void => {
    setModelRows((rows) =>
      rows.length <= 1 ? rows : rows.filter((row) => row.id !== id),
    );
    modelInputRefs.current.delete(id);
  };

  useEffect(() => {
    if (focusRowId === null) return;
    const input = modelInputRefs.current.get(focusRowId);
    if (input) input.focus();
    setFocusRowId(null);
  }, [focusRowId]);

  const validateModelRows = (): boolean => {
    if (!isMultiModel) return true;
    const missingRows = modelRows
      .map((row, index) => (row.model.trim() ? -1 : index + 1))
      .filter((index) => index > 0);
    if (missingRows.length > 0) {
      toast.error(`第 ${missingRows.join('、')} 组还没填目标模型，请选择或手填`);
      return false;
    }
    if (incompleteRowCount > 0) {
      toast.error('每组都要选推理强度（轻量 / 均衡 / 深度）');
      return false;
    }
    if (hasDuplicateRows) {
      const entries = Array.from(duplicateMap.entries());
      const [index, partner] = entries[0] ?? [0, 0];
      toast.error(
        `第 ${index + 1} 组与第 ${partner + 1} 组模型与推理强度完全相同，请调整`,
      );
      return false;
    }
    return true;
  };

  const submit = (confirmedA: boolean): void => {
    if (!validateModelRows()) return;
    const common = {
      scope,
      limit: scope === 'custom' ? parsedCaseSeqs.seqs.length : runCount,
      caseSeqs: scope === 'custom' ? parsedCaseSeqs.seqs : undefined,
      safety,
      confirmedA,
      groupId: scope === 'group' && groupId ? groupId : undefined,
    };
    if (isMultiModel) {
      const combos: TestBenchmarkCombo[] = modelRows.map((row) => ({
        modelId: row.model.trim(),
        reasoningEffort: row.effort === '' ? DEFAULT_MULTI_EFFORT : row.effort,
      }));
      startBenchmark.mutate(
        { ...common, combos },
        {
          onSuccess: (data) => {
            toast.success(`横评已创建：${data.groupId}`);
            navigate(
              `/reports?view=benchmark&groupId=${encodeURIComponent(
                data.groupId,
              )}`,
            );
          },
          onError: (error) =>
            toast.error(getApiErrorMessage(error, '发起横评失败')),
        },
      );
      return;
    }
    startBatch.mutate(
      {
        ...common,
        targetModel: singleRow?.model.trim() || undefined,
        targetReasoningEffort: singleRow?.effort || undefined,
      },
      {
        onSuccess: (data) => {
          toast.success(`批次已创建：${data.batchId.slice(0, 8)}`);
          navigate(`/batches/${data.batchId}`);
        },
        onError: (error) => toast.error(getApiErrorMessage(error, '发起批次失败')),
      },
    );
  };

  const handleStart = (): void => {
    if (casesQuery.isLoading) return;
    if (groupMissing) {
      toast.error('请先选择要执行的用例批次；没有批次请先在「用例库」创建');
      return;
    }
    if (workerBlocked) {
      toast.error('Worker 不在线，请先启动本地 Worker 后再发起批次');
      return;
    }
    if (scope === 'custom') {
      if (parsedCaseSeqs.invalid.length > 0) {
        toast.error(`序号格式无效：${parsedCaseSeqs.invalid.slice(0, 5).join('、')}`);
        return;
      }
      if (parsedCaseSeqs.seqs.length === 0) {
        toast.error('先填写要执行的用例序号，如 72,74,82-86');
        return;
      }
      if (parsedCaseSeqs.seqs.length > 500) {
        toast.error('指定序号最多 500 条');
        return;
      }
      if (missingSeqs.length > 0) {
        toast.error(`用例库中不存在序号：${missingSeqs.slice(0, 5).join('、')}`);
        return;
      }
    }
    if (runCount === 0) {
      toast.error(
        scope === 'group'
          ? '该批次下没有可执行用例，换个批次或先把用例归入批次'
          : '当前范围内没有可执行用例，先同步用例库或调整范围',
      );
      return;
    }
    if (hasA && safety !== 'controlled') {
      toast.error('本次范围含 A 级用例，请先把安全级别切到“含 A 级操作”');
      return;
    }
    if (hasA && !confirmed) {
      setConfirmed(false);
      setDialogOpen(true);
      return;
    }
    submit(hasA);
  };

  const confirmA = (): void => {
    if (!confirmed) return;
    setDialogOpen(false);
    submit(true);
  };

  const aCountInPlan = selected
    .slice(0, runCount)
    .filter((item) => isTestALevel(item.riskLevel)).length;

  const handleLimitModeChange = (value: string): void => {
    const mode = value as '0' | '10' | '30' | 'custom' | 'seqs' | 'group';
    setLimitMode(mode);
    if (mode === 'seqs') {
      setScope('custom');
      return;
    }
    if (mode === 'group') {
      setScope('group');
      setLimitText(null);
      return;
    }
    if (scope === 'custom' || scope === 'group') {
      setScope('all');
    }
    if (mode === '0') setLimitText(null);
    else if (mode === '10') setLimitText('10');
    else if (mode === '30') setLimitText('30');
    else setLimitText(limitText ?? String(Math.max(1, selected.length)));
  };

  return (
    <section className="rounded-[12px] border border-[#E2E8F0] bg-white px-6 py-[10px] shadow-[0_1px_2px_rgba(15,23,42,0.06)]">
      {/* 第 1 行：4 列紧凑配置（对齐原控制台 .config-grid） */}
      <div className="grid grid-cols-1 items-start gap-[10px_16px] sm:grid-cols-2 lg:grid-cols-[1.1fr_1.15fr_1fr_0.9fr]">
        <div className="flex min-w-0 flex-col gap-1">
          <Label
            htmlFor="launch-limit-mode"
            className="text-[13px] font-normal text-[#64748B]"
          >
            测试条数 / 方式
          </Label>
          <Select value={limitMode} onValueChange={handleLimitModeChange}>
            <SelectTrigger
              id="launch-limit-mode"
              className="h-[36px] w-full rounded-[8px] border-[#E2E8F0] bg-white px-[10px] text-[14px] text-[#1E293B]"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="0">
                全部条数（可执行 {executableCases.length} / 共 {cases.length} 条）
              </SelectItem>
              <SelectItem value="10">10 条</SelectItem>
              <SelectItem value="30">30 条</SelectItem>
              <SelectItem value="custom">自定义…</SelectItem>
              <SelectItem value="seqs">指定序号…</SelectItem>
              <SelectItem value="group">指定用例批次…</SelectItem>
            </SelectContent>
          </Select>
          {limitMode === 'custom' ? (
            <div className="mt-1 flex items-center gap-2">
              <Input
                id="launch-limit"
                type="number"
                className="tnum h-[34px] flex-1 rounded-[8px] border-[#E2E8F0] text-[14px]"
                min={1}
                max={500}
                value={displayedLimit}
                onChange={(event) => setLimitText(event.target.value)}
                placeholder="1-500"
                aria-label="自定义测试条数"
              />
              <span className="shrink-0 text-[13px] text-[#64748B]">条</span>
            </div>
          ) : null}
        </div>

        <div className="flex min-w-0 flex-col gap-1">
          {limitMode === 'seqs' ? (
            <>
              <Label
                htmlFor="launch-case-seqs"
                className="text-[13px] font-normal text-[#64748B]"
              >
                指定序号
              </Label>
              <Input
                id="launch-case-seqs"
                className="h-[36px] rounded-[8px] border-[#E2E8F0] px-[10px] text-[14px] text-[#1E293B]"
                value={caseSeqText}
                onChange={(event) => setCaseSeqText(event.target.value)}
                placeholder="如 1,2,4-6（最多 500 条）"
                aria-label="指定要执行的用例序号"
              />
            </>
          ) : limitMode === 'group' ? (
            <>
              <Label
                htmlFor="launch-group"
                className="text-[13px] font-normal text-[#64748B]"
              >
                选择用例批次
              </Label>
              <Select
                value={groupId ?? undefined}
                onValueChange={(value) => {
                  setGroupId(value);
                  setLimitText(null);
                }}
                disabled={groupsQuery.isLoading || groups.length === 0}
              >
                <SelectTrigger
                  id="launch-group"
                  className="h-[36px] w-full rounded-[8px] border-[#E2E8F0] bg-white px-[10px] text-[14px] text-[#1E293B]"
                  aria-label="选择要执行的用例批次"
                >
                  <SelectValue placeholder="选择用例批次" />
                </SelectTrigger>
                <SelectContent>
                  {groups.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.name}（{item.caseCount} 条）
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </>
          ) : (
            <>
              <Label
                htmlFor="launch-scope"
                className="text-[13px] font-normal text-[#64748B]"
              >
                测试范围
              </Label>
              <Select
                value={scope === 'custom' || scope === 'group' ? 'all' : scope}
                onValueChange={(value) => setScope(value as TestBatchScope)}
              >
                <SelectTrigger
                  id="launch-scope"
                  className="h-[36px] w-full rounded-[8px] border-[#E2E8F0] bg-white px-[10px] text-[14px] text-[#1E293B]"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="pending">待测（从游标起）</SelectItem>
                  <SelectItem value="all">全部重跑（从 1 起）</SelectItem>
                  <SelectItem value="review">仅重跑待复核</SelectItem>
                  <SelectItem value="fail">仅重跑失败</SelectItem>
                </SelectContent>
              </Select>
            </>
          )}
        </div>

        <div className="flex min-w-0 flex-col gap-1">
          <Label
            htmlFor="launch-safety"
            className="text-[13px] font-normal text-[#64748B]"
          >
            安全级别
          </Label>
          <Select
            value={safety}
            onValueChange={(value) => {
              const next = value as TestSafety;
              setSafety(next);
              if (next !== 'controlled') setConfirmed(false);
            }}
          >
            <SelectTrigger
              id="launch-safety"
              className="h-[36px] w-full rounded-[8px] border-[#E2E8F0] bg-white px-[10px] text-[14px] text-[#1E293B]"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="readonly">只读（遇 A 级前停）</SelectItem>
              <SelectItem value="controlled">含操作类</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-[13px] font-normal text-[#64748B]">
            A 级确认
          </span>
          <label
            className={`flex h-[36px] items-center gap-2 text-[14px] ${
              safety === 'controlled'
                ? 'cursor-pointer text-[#1E293B]'
                : 'cursor-not-allowed text-[#64748B] opacity-60'
            }`}
          >
            <Checkbox
              checked={confirmed}
              disabled={safety !== 'controlled'}
              onCheckedChange={(value) => setConfirmed(value === true)}
              aria-label="我确认含 A 级，会真实下发操作"
            />
            <span className="truncate">我确认含 A 级，会真实下发操作</span>
          </label>
        </div>
      </div>

      {/* 第 2 行：全宽折叠行（对齐原控制台 .model-collapse-row，无顶线、无右侧箭头） */}
      <div className="mt-[6px] flex flex-wrap items-center justify-between gap-[10px]">
        <button
          type="button"
          className="inline-flex cursor-pointer items-center gap-[7px] border-0 bg-transparent px-[1px] py-[2px] text-[12.5px] font-semibold text-[#334155] transition-colors hover:text-[#2563EB]"
          aria-expanded={modelConfigOpen}
          aria-controls="launch-model-config"
          onClick={() => setModelConfigOpen((open) => !open)}
        >
          <span
            className="inline-flex h-[16px] w-[16px] shrink-0 items-center justify-center rounded-[4px] border border-[#d1d5db] bg-[#f8fafc] text-[12px] leading-none font-bold text-[#475569]"
            aria-hidden
          >
            {modelConfigOpen ? '−' : '+'}
          </span>
          <span>模型与推理（可选）</span>
        </button>
        <span
          className={`min-w-0 truncate text-[12px] leading-[1.4] ${
            isMultiModel
              ? 'font-semibold text-[#2563EB]'
              : 'text-[#64748B]'
          }`}
        >
          {modelSummary}
        </span>
      </div>

      <div className="overflow-visible">
        {modelConfigOpen ? (
          <div
            id="launch-model-config"
            className="mt-2 space-y-2.5 overflow-visible rounded-[10px] border border-[#e5e7eb] bg-[#f8fafc] px-4 py-[14px]"
          >
            {isMultiModel ? (
              <div className="space-y-2.5 overflow-visible">
                <div className="hidden grid-cols-[68px_1.45fr_0.85fr_34px] items-start gap-[10px] text-[11px] text-muted-foreground min-[681px]:grid">
                  <span className="pl-1">序号</span>
                  <span>目标模型（必填，可下拉或手填）</span>
                  <span>推理强度（必选）</span>
                  <span aria-hidden />
                </div>
                {modelRows.map((row, index) => {
                  const partner = duplicateMap.get(index);
                  const duplicate = partner !== undefined;
                  let tone: ModelTone = 'default';
                  let message: string | undefined;
                  if (partner !== undefined) {
                    tone = 'danger';
                    message = `与模型 ${partner + 1} 重复（模型与推理强度完全一致）`;
                  } else if (!row.model.trim()) {
                    tone = 'warning';
                    message = '请选择或手填目标模型';
                  }
                  return (
                    <div
                      key={row.id}
                      className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 rounded-[9px] border border-[#e5e7eb] bg-card p-2.5 min-[681px]:grid-cols-[68px_1.45fr_0.85fr_34px] min-[681px]:items-start min-[681px]:gap-[10px] min-[681px]:rounded-none min-[681px]:border-0 min-[681px]:bg-transparent min-[681px]:p-0"
                    >
                      <span className="col-start-1 row-start-1 inline-flex h-[35px] min-w-[56px] items-center justify-center rounded-[8px] border border-[#bfdbfe] bg-[#eff6ff] px-2 text-[12px] font-semibold text-[#2563eb] min-[681px]:min-w-0 min-[681px]:px-0">
                        模型 {index + 1}
                      </span>
                      <div className="col-span-2 row-start-2 min-w-0 min-[681px]:col-span-1 min-[681px]:col-start-2 min-[681px]:row-start-1">
                        <ModelCombobox
                          value={row.model}
                          onChange={(value) =>
                            updateModelRow(row.id, { model: value })
                          }
                          placeholder="选择或手填模型 ID，如 eval-fast"
                          ariaLabel={`第 ${index + 1} 组目标模型`}
                          tone={tone}
                          message={message}
                          inputRef={(element) => {
                            if (element) {
                              modelInputRefs.current.set(row.id, element);
                            } else {
                              modelInputRefs.current.delete(row.id);
                            }
                          }}
                        />
                      </div>
                      <div className="col-span-2 row-start-3 min-w-0 min-[681px]:col-span-1 min-[681px]:col-start-3 min-[681px]:row-start-1">
                        <Select
                          value={row.effort === '' ? undefined : row.effort}
                          onValueChange={(value) =>
                            updateModelRow(row.id, {
                              effort: value as TestReasoningEffort,
                            })
                          }
                        >
                          <SelectTrigger
                            className="w-full text-[12px]"
                            style={{
                              height: 35,
                              ...(duplicate ? modelDangerBoxStyle : {}),
                            }}
                            aria-label={`第 ${index + 1} 组推理强度`}
                          >
                            <SelectValue placeholder="选择强度" />
                          </SelectTrigger>
                          <SelectContent>
                            {TEST_REASONING_EFFORTS.map((item) => (
                              <SelectItem key={item} value={item}>
                                {TEST_REASONING_EFFORT_LABELS[item]}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      {modelRows.length > 1 ? (
                        <button
                          type="button"
                          className="col-start-2 row-start-1 h-[35px] w-[34px] justify-self-end rounded-[8px] border border-[#e5e7eb] bg-white text-[15px] leading-none text-[#9ca3af] transition active:scale-95 min-[681px]:col-start-4 min-[681px]:justify-self-stretch [@media(hover:hover)_and_(pointer:fine)]:hover:border-[#fecaca] [@media(hover:hover)_and_(pointer:fine)]:hover:bg-[#fef2f2] [@media(hover:hover)_and_(pointer:fine)]:hover:text-[#dc2626]"
                          aria-label={`删除第 ${index + 1} 组模型`}
                          onClick={() => removeModelRow(row.id)}
                        >
                          ×
                        </button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="grid gap-3 min-[961px]:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="launch-target-model">目标模型（可选）</Label>
                  <ModelCombobox
                    inputId="launch-target-model"
                    value={singleRow?.model ?? ''}
                    onChange={(value) => {
                      if (singleRow) {
                        updateModelRow(singleRow.id, { model: value });
                      }
                    }}
                    placeholder="沿用页面默认"
                    ariaLabel="选择目标模型"
                    allowDefault
                  />
                  <p className="text-[11px] text-muted-foreground">
                    可下拉选或手填新模型；首条请求前切换并核对
                  </p>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="launch-target-reasoning">推理强度（可选）</Label>
                  <Select
                    value={
                      singleRow?.effort === ''
                        ? 'default'
                        : singleRow?.effort ?? 'default'
                    }
                    onValueChange={(value) => {
                      if (!singleRow) return;
                      updateModelRow(singleRow.id, {
                        effort:
                          value === 'default'
                            ? ''
                            : (value as TestReasoningEffort),
                      });
                    }}
                  >
                    <SelectTrigger
                      id="launch-target-reasoning"
                      className="w-full"
                      aria-label="选择目标推理强度"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="default">沿用页面默认</SelectItem>
                      {TEST_REASONING_EFFORTS.map((item) => (
                        <SelectItem key={item} value={item}>
                          {TEST_REASONING_EFFORT_LABELS[item]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="text-[11px] text-muted-foreground">
                    默认不点击切换，只回读实际请求值
                  </p>
                </div>
              </div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5">
              <button
                type="button"
                className="h-[31px] rounded-[8px] border border-dashed border-[#bfdbfe] bg-white px-2.5 text-[11px] font-medium text-[#2563eb] transition active:scale-[0.97] disabled:cursor-not-allowed disabled:border-[#cbd5e1] disabled:text-[#94a3b8] disabled:active:scale-100 [@media(hover:hover)_and_(pointer:fine)]:enabled:hover:border-solid [@media(hover:hover)_and_(pointer:fine)]:enabled:hover:border-[#2563eb] [@media(hover:hover)_and_(pointer:fine)]:enabled:hover:bg-[#eff6ff]"
                disabled={modelRows.length >= MAX_MODEL_ROWS}
                onClick={addModelRow}
              >
                {addRowLabel}
              </button>
              <span className="text-[12px] leading-relaxed text-muted-foreground">
                {isMultiModel
                  ? '按序号串行执行；任一组切换失败仅标红该列，自动继续下一组'
                  : '添加第 2 组自动进入多模型横评（最多 6 组，按顺序串行执行）'}
              </span>
            </div>
          </div>
        ) : null}
      </div>

      {scope === 'group' ? (
        <div className="space-y-1.5">
          <Label htmlFor="launch-group">用例批次</Label>
          <Select
            value={groupId ?? undefined}
            onValueChange={(value) => {
              setGroupId(value);
              setLimitText(null);
            }}
            disabled={groupsQuery.isLoading || groups.length === 0}
          >
            <SelectTrigger
              id="launch-group"
              className="w-full sm:max-w-[420px]"
              aria-label="选择要执行的用例批次"
            >
              <SelectValue placeholder="选择要执行的用例批次" />
            </SelectTrigger>
            <SelectContent>
              {groups.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {item.name}（{item.caseCount} 条 · A 级 {item.aLevelCount}）
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {groupsQuery.isLoading ? (
            <p className="text-[11px] text-muted-foreground">正在读取用例批次…</p>
          ) : null}
          {groupsQuery.isError ? (
            <p className="text-[11px] text-status-fail">
              {getApiErrorMessage(groupsQuery.error, '用例批次读取失败')}
            </p>
          ) : null}
          {!groupsQuery.isLoading && !groupsQuery.isError && groups.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">
              还没有用例批次：请先在「用例库」创建批次并把用例归入批次。
            </p>
          ) : null}
          {groups.length > 0 ? (
            <p className="text-[11px] text-muted-foreground">
              本批只执行所选批次内的用例，不含其它批次与未分批用例。
            </p>
          ) : null}
        </div>
      ) : null}

      {/* 第 3 行：计划摘要条（对齐原控制台 .run-summary） */}
      <div className="mt-[10px] flex min-h-[36px] flex-wrap items-center justify-between gap-x-3 gap-y-1.5 rounded-[8px] border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-1 text-[13px]">
        <div className="flex min-w-0 flex-wrap items-center gap-[10px]">
          <span className="tnum shrink-0 rounded-full bg-[#EFF6FF] px-2 py-[2px] text-[12px] font-semibold whitespace-nowrap text-[#2563EB]">
            {isMultiModel ? '多模型横评' : `可执行 ${runCount} 条`}
          </span>
          {isMultiModel ? (
            <span className="tnum text-[#64748B]">
              {modelRows.length} 组 × {runCount} 条 = 共 {modelRows.length * runCount} 次对话（串行）
            </span>
          ) : (
            <span className="tnum text-[#64748B]">
              从序号 1 起，按顺序执行 · 范围内 {selected.length} 条 · 可执行 {scopeTotal} 条
              {blockedCount > 0 ? ` · A 级 ${blockedCount} 锁定` : ` · A 级 ${aCountInPlan} 条`}
            </span>
          )}
        </div>
        <span className="tnum shrink-0 text-[13px] font-semibold whitespace-nowrap text-[#1E293B]">
          {isMultiModel ? `共排 ${modelRows.length} 组` : `本次计划 ${runCount} 条`}
        </span>
      </div>

      {hasA ? (
        <div className="mt-2 flex items-start gap-2 rounded-[8px] border border-[#FCD34D] bg-[#FFFBEB] px-[13px] py-[9px] text-[13px] leading-relaxed text-[#92400E]">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#D97706]" aria-hidden />
          <span>
            本次包含 A 级受控写操作，将真实下发指令并在结束后执行状态回读与复原校验。
          </span>
        </div>
      ) : null}

      {groupMissing ? (
        <p className="mt-2 text-[12px] leading-relaxed text-[#B45309]">
          请先选择要执行的用例批次；没有批次时先在「用例库」创建并归入用例。
        </p>
      ) : null}

      {workerBlocked ? (
        <div className="mt-2 flex items-start gap-2 rounded-[8px] border border-[#FCA5A5] bg-[#FEF2F2] px-3 py-2 text-[13px] leading-relaxed text-[#991B1B]">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <span>Worker 不在线，批次不会开始。请先启动本地 Worker 后刷新本页。</span>
        </div>
      ) : null}

      {/* 第 4 行：执行控制操作按钮行（对齐原控制台 .config-actions） */}
      <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-[#E2E8F0] pt-2">
        <button
          type="button"
          data-ai-section-type="button"
          onClick={handleStart}
          disabled={
            startBatch.isPending ||
            startBenchmark.isPending ||
            casesQuery.isLoading ||
            runCount === 0 ||
            workerBlocked ||
            groupMissing ||
            (isMultiModel && !multiModelReady)
          }
          className="h-[36px] cursor-pointer rounded-[8px] border border-transparent bg-[#2563EB] px-[15px] text-[14px] font-medium whitespace-nowrap text-white transition active:scale-[0.97] hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {startBatch.isPending || startBenchmark.isPending
            ? '正在提交'
            : primaryLabel}
        </button>
        <button
          type="button"
          disabled={!canStop || stopping}
          onClick={onStop}
          className="h-[36px] cursor-pointer rounded-[8px] border border-transparent bg-[#DC2626] px-[15px] text-[14px] font-medium whitespace-nowrap text-white transition active:scale-[0.97] hover:brightness-105 disabled:cursor-not-allowed disabled:border-[#E2E8F0] disabled:bg-[#F8FAFC] disabled:text-[#94A3B8] disabled:opacity-100"
        >
          {stopping ? '停止中' : '停止'}
        </button>
        <button
          type="button"
          disabled={!canResume || resuming}
          onClick={onResume}
          className="h-[36px] cursor-pointer rounded-[8px] border border-[#E2E8F0] bg-white px-[15px] text-[14px] font-normal whitespace-nowrap text-[#1E293B] transition active:scale-[0.97] hover:bg-[#F1F5F9] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {resuming ? '续跑中' : '续跑本批'}
        </button>
        <button
          type="button"
          onClick={onOpenReport}
          className="h-[36px] cursor-pointer rounded-[8px] border border-[#E2E8F0] bg-white px-[15px] text-[14px] font-normal whitespace-nowrap text-[#1E293B] transition active:scale-[0.97] hover:bg-[#F1F5F9]"
        >
          生成报告
        </button>

        <div className="ml-auto flex items-center gap-[6px] text-[13px] whitespace-nowrap text-[#64748B]">
          <span
            className={`h-[7px] w-[7px] rounded-full ${
              workerBlocked ? 'bg-[#DC2626]' : 'bg-[#16A34A]'
            }`}
            aria-hidden
          />
          <strong className="font-semibold text-[#1E293B]">
            {workerMode ? '外部 Worker' : '本地执行端'}
          </strong>
          <span className="text-[#94A3B8]">·</span>
          <span className={workerBlocked ? 'text-[#B91C1C]' : 'text-[#15803D]'}>
            {workerBlocked ? '离线' : '就绪'}
          </span>
          <span className="mx-1 text-[#CBD5E1]">|</span>
          <span className="tnum">排队 {queuedCount}</span>
        </div>
      </div>

      {activeBenchmark ? (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-[#bfdbfe] bg-[#eff6ff] px-3 py-2 text-[12px]">
          <span className="rounded-full bg-[#2563eb] px-2 py-0.5 text-[10px] font-semibold text-white">
            多模型横评
          </span>
          <span className="text-[#1e3a8a]">
            {activeBenchmark.status === 'queued'
              ? `排队中 · 第 1 / ${activeBenchmark.totalSlots} 组`
              : `正在串行执行第 ${
                  activeBenchmark.runningSlot ??
                  activeBenchmark.completedSlots + 1
                } / ${activeBenchmark.totalSlots} 组${
                  activeBenchmarkSlot
                    ? `（${activeBenchmarkSlot.modelLabel}）`
                    : ''
                } · 已成 ${activeBenchmark.completedSlots} · 失败已跳过 ${
                  activeBenchmark.failedSlots
                }`}
          </span>
          <span className="h-1.5 w-[110px] overflow-hidden rounded-full bg-[#dbeafe]">
            <span
              className="block h-full rounded-full bg-[#2563eb] transition-all duration-200"
              style={{
                width: `${Math.round(
                  ((activeBenchmark.completedSlots +
                    activeBenchmark.failedSlots) /
                    Math.max(1, activeBenchmark.totalSlots)) *
                    100,
                )}%`,
              }}
            />
          </span>
          <button
            type="button"
            className="ml-auto text-[11px] font-medium text-[#2563eb] hover:underline"
            onClick={() =>
              navigate(
                `/reports?view=benchmark&groupId=${encodeURIComponent(
                  activeBenchmark.groupId,
                )}`,
              )
            }
          >
            去报告页看横评矩阵 →
          </button>
        </div>
      ) : null}

      {casesQuery.isError ? (
        <p className="flex items-center gap-2 text-[12px] text-status-fail">
          <AlertTriangle className="h-3.5 w-3.5" aria-hidden />
          {getApiErrorMessage(casesQuery.error, '用例库读取失败')}
        </p>
      ) : null}

      <AlertDialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认执行 A 级操作</AlertDialogTitle>
            <AlertDialogDescription>
              本批包含 {selected.slice(0, runCount).filter((item) => isTestALevel(item.riskLevel)).length}{' '}
              条 A 级用例，会真实下发设备指令，可能改变现场设备状态。确认已获授权并了解影响后再继续。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <label className="flex items-start gap-2 rounded-md border border-border p-3 text-[12px] leading-relaxed">
            <Checkbox
              checked={confirmed}
              onCheckedChange={(value) => setConfirmed(value === true)}
              aria-label="确认已获授权执行 A 级操作"
            />
            <span>我确认已获授权，并接受 A 级操作的真实副作用。</span>
          </label>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={!confirmed || startBatch.isPending}
              onClick={confirmA}
            >
              确认并发起
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
};

export default BatchLaunchPanel;
