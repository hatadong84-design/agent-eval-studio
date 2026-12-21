import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertTriangle, RefreshCw, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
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
import { caseStatusTone } from '@client/src/lib/test-bench-format';
import {
  useSyncTestCases,
  useTestCaseGroups,
  useTestCases,
} from '@client/src/hooks/use-test-bench';
import {
  TEST_CASE_ACCESS_MODE_LABELS,
  TEST_CASE_ACCESS_MODES,
  TEST_CASE_MODULES,
  TEST_CASE_MODULE_LABELS,
  TEST_CASE_STATUSES,
  TEST_CASE_STATUS_LABELS,
  type TestCase,
  type TestCaseAccessMode,
  type TestCaseGroup,
  type TestCaseModule,
} from '@shared/api.interface';
import CaseFilterBar, {
  type CaseFilterSelect,
} from './components/CaseFilterBar';
import CreateCaseDialog from './components/CreateCaseDialog';
import DatasetIoDialog from './components/DatasetIoDialog';
import StatusPill from './components/StatusPill';
import TablePager from './components/TablePager';

const CaseLibraryPage = () => {
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [evidence, setEvidence] = useState('all');
  const [access, setAccess] = useState('all');
  const [module, setModule] = useState('all');
  const [status, setStatus] = useState('all');
  const [group, setGroup] = useState('all');
  const [sort, setSort] = useState<'seq' | 'status' | 'updatedAt'>('seq');
  const [order, setOrder] = useState<'asc' | 'desc'>('asc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const syncCases = useSyncTestCases();
  const groupsQuery = useTestCaseGroups();
  const groups: TestCaseGroup[] = groupsQuery.data?.items ?? [];
  const ungroupedCount = groupsQuery.data?.ungroupedCount ?? 0;

  const query = useMemo(
    () => ({
      page,
      pageSize,
      search: appliedSearch || undefined,
      evidence: evidence === 'all' ? undefined : evidence,
      access: access === 'all' ? undefined : access,
      module: module === 'all' ? undefined : module,
      status: status === 'all' ? undefined : status,
      groupId: group !== 'all' && group !== 'ungrouped' ? group : undefined,
      ungrouped: group === 'ungrouped' ? true : undefined,
      sort,
      order,
    }),
    [
      access,
      appliedSearch,
      evidence,
      group,
      module,
      order,
      page,
      pageSize,
      sort,
      status,
    ],
  );
  const casesQuery = useTestCases(query);
  const cases: TestCase[] = casesQuery.data?.items ?? [];
  const total = casesQuery.data?.total ?? 0;

  const resetPage = (action: () => void): void => {
    action();
    setPage(1);
  };

  const handleSync = (): void => {
    syncCases.mutate(undefined, {
      onSuccess: (data) => {
        toast.success(
          `同步完成：新增 ${data.added}，变更 ${data.changed}，下线 ${data.removed}，未变 ${data.unchanged}`,
        );
      },
      onError: (error) => toast.error(getApiErrorMessage(error, '同步用例失败')),
    });
  };

  const filterSelects: CaseFilterSelect[] = [
    {
      key: 'group',
      value: group,
      placeholder: '全部批次',
      ariaLabel: '按用例批次筛选',
      options: [
        { value: 'all', label: '全部批次' },
        {
          value: 'ungrouped',
          label: ungroupedCount > 0 ? `未分批 · ${ungroupedCount}` : '未分批',
        },
        ...groups.map((item: TestCaseGroup) => ({
          value: item.id,
          label: `${item.name} · ${item.caseCount}`,
        })),
      ],
      onChange: (value: string) => resetPage(() => setGroup(value)),
    },
    {
      key: 'evidence',
      value: evidence,
      placeholder: '全部取证',
      ariaLabel: '按取证筛选',
      options: [
        { value: 'all', label: '全部取证' },
        { value: 'none', label: 'none' },
        { value: 'half', label: 'half' },
        { value: 'full', label: 'full' },
      ],
      onChange: (value: string) => resetPage(() => setEvidence(value)),
    },
    {
      key: 'access',
      value: access,
      placeholder: '全部类型',
      ariaLabel: '按类型筛选',
      options: [
        { value: 'all', label: '全部类型' },
        ...TEST_CASE_ACCESS_MODES.map((item: TestCaseAccessMode) => ({
          value: item,
          label: TEST_CASE_ACCESS_MODE_LABELS[item],
        })),
      ],
      onChange: (value: string) => resetPage(() => setAccess(value)),
    },
    {
      key: 'module',
      value: module,
      placeholder: '全部模块',
      ariaLabel: '按模块筛选',
      options: [
        { value: 'all', label: '全部模块' },
        ...TEST_CASE_MODULES.map((item: TestCaseModule) => ({
          value: item,
          label: TEST_CASE_MODULE_LABELS[item],
        })),
      ],
      onChange: (value: string) => resetPage(() => setModule(value)),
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
    {
      key: 'sort',
      value: `${sort}:${order}`,
      ariaLabel: '排序方式',
      options: [
        { value: 'seq:asc', label: '序号升序' },
        { value: 'seq:desc', label: '序号降序' },
        { value: 'updatedAt:desc', label: '最近更新' },
      ],
      onChange: (value: string) => {
        const [nextSort, nextOrder] = value.split(':') as [
          typeof sort,
          typeof order,
        ];
        resetPage(() => {
          setSort(nextSort);
          setOrder(nextOrder);
        });
      },
    },
  ];

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-[24px] leading-tight font-semibold">
            用例库
          </h1>
          <p className="mt-1 max-w-[76ch] text-[13px] leading-relaxed text-muted-foreground">
            全量用例、类型与取证配置、指纹增量和新增入口。执行结果见运行结果页，点序号查看单条用例的全部批次记录。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            data-ai-section-type="button"
            title="前往总览页发起或管理评测批次"
            onClick={() => navigate('/')}
          >
            <Sparkles className="h-3.5 w-3.5" aria-hidden />
            去总览发起评测
          </Button>
          <CreateCaseDialog />
          <DatasetIoDialog />
          <Button
            size="sm"
            variant="outline"
            data-ai-section-type="button"
            onClick={handleSync}
            disabled={syncCases.isPending}
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${syncCases.isPending ? 'animate-spin' : ''}`}
              aria-hidden
            />
            {syncCases.isPending ? '导入中' : '导入执行库'}
          </Button>
        </div>
      </header>

      <CaseFilterBar
        searchValue={search}
        onSearchChange={setSearch}
        onSearch={() => resetPage(() => setAppliedSearch(search.trim()))}
        selects={filterSelects}
      />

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
            {getApiErrorMessage(casesQuery.error, '用例读取失败')}
          </p>
          <Button size="sm" variant="outline" onClick={() => void casesQuery.refetch()}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />
            重试
          </Button>
        </div>
      ) : null}

      {!casesQuery.isLoading && !casesQuery.isError && cases.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border bg-card px-5 py-10 text-center">
          <p className="text-[14px] font-medium">当前筛选下没有用例</p>
          <p className="mt-1 text-[12px] text-muted-foreground">
            清空搜索条件，或点击右上角“新增用例”创建评测用例。
          </p>
        </div>
      ) : null}

      {cases.length > 0 ? (
        <>
          <div className="overflow-x-auto rounded-lg border border-border bg-card">
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/40 hover:bg-muted/40">
                  <TableHead className="w-14 px-3 py-2.5 text-[11px]">seq</TableHead>
                  <TableHead className="min-w-[220px] px-3 py-2.5 text-[11px]">用例</TableHead>
                  <TableHead className="w-24 px-3 py-2.5 text-[11px]">模块</TableHead>
                  <TableHead className="w-32 px-3 py-2.5 text-[11px]">用例批次</TableHead>
                  <TableHead className="w-14 px-3 py-2.5 text-[11px]">类型</TableHead>
                  <TableHead className="w-[68px] px-3 py-2.5 text-[11px]">取证</TableHead>
                  <TableHead className="w-24 px-3 py-2.5 text-[11px]">状态</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {cases.map((item) => (
                  <TableRow key={item.seq} className="transition-colors hover:bg-muted/50">
                    <TableCell className="tnum px-3 py-2.5 align-top text-[13px]">
                      <Link
                        to={`/cases/${item.seq}`}
                        className="text-primary hover:underline"
                        aria-label={`查看用例 ${item.seq} 的历史结果`}
                      >
                        {item.seq}
                      </Link>
                    </TableCell>
                    <TableCell className="min-w-[220px] px-3 py-2.5 align-top text-[13px] leading-relaxed break-words whitespace-normal">
                      <Link to={`/cases/${item.seq}`} className="hover:text-primary">
                        {item.content}
                      </Link>
                      {!item.active ? (
                        <Badge variant="outline" className="ml-2 text-[10px] text-muted-foreground">
                          已下线
                        </Badge>
                      ) : null}
                    </TableCell>
                    <TableCell className="px-3 py-2.5 align-top">
                      <Badge variant="outline" className="text-[11px]">
                        {TEST_CASE_MODULE_LABELS[item.module]}
                      </Badge>
                    </TableCell>
                    <TableCell className="px-3 py-2.5 align-top">
                      {item.groupName ? (
                        <Badge
                          variant="outline"
                          className="max-w-[110px] truncate text-[11px]"
                          title={item.groupName}
                        >
                          {item.groupName}
                        </Badge>
                      ) : (
                        <span className="text-[11px] text-muted-foreground">
                          未分批
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="px-3 py-2.5 align-top">
                      <Badge variant="outline" className="text-[11px]">
                        {TEST_CASE_ACCESS_MODE_LABELS[item.accessMode]}
                      </Badge>
                    </TableCell>
                    <TableCell className="tnum px-3 py-2.5 align-top text-[11px] text-muted-foreground">
                      {item.evidenceMode || 'none'}
                    </TableCell>
                    <TableCell className="px-3 py-2.5 align-top">
                      <StatusPill
                        label={TEST_CASE_STATUS_LABELS[item.status]}
                        tone={caseStatusTone(item.status)}
                      />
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

export default CaseLibraryPage;
