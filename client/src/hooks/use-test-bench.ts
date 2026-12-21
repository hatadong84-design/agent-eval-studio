import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  AssignTestCaseGroupRequest,
  CreateTestCaseGroupRequest,
  CreateTestCasesRequest,
  GenerateTestReportRequest,
  GoldenDecideRequest,
  GoldenEvalStartRequest,
  GoldenEvalStepRequest,
  GoldenLabelRequest,
  ReviewTestRunRequest,
  RerunBenchmarkSlotRequest,
  StartTestBatchRequest,
  StartTestBenchmarkRequest,
  StartTestPlanRequest,
  TestArchiveExecuteRequest,
  TestBatch,
  TestBatchStatus,
  TestPlan,
  TestRunType,
  TestPlanStatus,
} from '@shared/api.interface';
import {
  aiReviewTestBySeq,
  aiReviewTestRun,
  batchAiReview,
  cancelTestPlan,
  assignTestCaseGroup,
  createTestCaseGroup,
  createTestCases,
  createTestPlan,
  deleteTestCaseGroup,
  deleteTestReport,
  fetchCapacity,
  fetchTestCaseGroups,
  fetchAiReviewStats,
  fetchTestBaselineCompare,
  fetchTestBaselines,
  fetchTestBatch,
  fetchTestBatches,
  fetchTestBenchmarkDetail,
  fetchTestBenchmarks,
  fetchTestCases,
  fetchTestCompare,
  fetchExecutorHealth,
  fetchTestOverview,
  fetchTestPlan,
  fetchTestPlans,
  fetchTestReports,
  fetchTestRun,
  fetchTestSettings,
  fetchGoldenAgreement,
  fetchGoldenEvalRuns,
  fetchGoldenExportBlob,
  fetchGoldenItem,
  fetchGoldenItems,
  fetchGoldenMetrics,
  fetchGoldenPromptSnapshot,
  labelGoldenItem,
  decideGoldenItem,
  adjudicateGoldenItem,
  resetGoldenItem,
  resetGoldenSample,
  sampleGoldenSet,
  startGoldenEvidenceCheck,
  stepGoldenEvidenceCheck,
  startGoldenEvaluation,
  stepGoldenEvaluation,
  retryGoldenEvaluation,
  deleteGoldenEvalRun,
  fetchTestSyncRuns,
  fetchTestCaseHistory,
  fetchSuspectedDevBatches,
  fetchTestArchivePreview,
  executeTestArchive,
  bulkMarkDevTest,
  updateTestBatchRunType,
  generateBatchSummary,
  generateRunInsight,
  generateTestReport,
  pauseTestPlan,
  rerunTestBenchmarkSlot,
  startTestBenchmark,
  resumeTestBatch,
  retryTestBatchRestore,
  reviewTestRun,
  startTestBatch,
  startTestPlan,
  stopTestBatch,
  syncTestCases,
  importTestCasesDataset,
  updateExecutorAutoResume,
  updateTestCaseGroup,
  type TestCaseQuery,
  type TestPlanPauseMode,
} from '@client/src/api/test-bench';
import { isBackendUnavailable } from '@client/src/lib/api-error';
import { isActiveBatchStatus } from '@client/src/lib/test-bench-format';

/** 后端重启期间 502/503/504/无 status 的退避重试：最多 22 次，延迟封顶 8s */
const readRetry = {
  retry: (failureCount: number, error: unknown): boolean =>
    failureCount < 22 && isBackendUnavailable(error),
  retryDelay: (attempt: number): number =>
    Math.min(1500 * 1.6 ** attempt, 8000),
};

export const testOverviewKey = ['test', 'overview'] as const;
export const testCasesKey = ['test', 'cases'] as const;
export const testCaseGroupsKey = ['test', 'case-groups'] as const;
export const testCaseHistoryKey = (seq: number, page: number, pageSize: number) =>
  ['test', 'case', seq, 'history', page, pageSize] as const;
export const testSyncRunsKey = ['test', 'sync-runs'] as const;
export const testReportsKey = (
  batchId?: string,
  includeDev = false,
  model = '',
) => ['test', 'reports', batchId ?? 'all', includeDev, model] as const;
export const testBenchmarksKey = ['test', 'benchmarks'] as const;
export const testBenchmarkKey = (groupId: string) =>
  ['test', 'benchmark', groupId] as const;
export const testSettingsKey = ['test', 'settings'] as const;
export const testBaselinesKey = ['test', 'baselines'] as const;
export const aiReviewStatsKey = (batchId?: string) =>
  ['test', 'ai-review', 'stats', batchId ?? 'all'] as const;
export const testBaselineCompareKey = (id: string, runId?: string) =>
  ['test', 'baseline', id, runId ?? 'latest'] as const;
export const testBatchesKey = (includeDev = false, model = '') =>
  ['test', 'batches', includeDev, model] as const;
export const testBatchKey = (id: string) => ['test', 'batch', id] as const;
export const testRunKey = (id: string) => ['test', 'run', id] as const;
export const testCompareKey = (
  left: string,
  right: string,
  includeDev = false,
) => ['test', 'compare', left, right, includeDev] as const;
export const testCapacityKey = ['test', 'capacity'] as const;
export const testPlansKey = ['test', 'plans'] as const;
export const testPlanKey = (id: string) => ['test', 'plan', id] as const;
export const goldenItemsKey = (query: object = {}) =>
  ['golden', 'items', query] as const;
export const goldenItemKey = (id: string) => ['golden', 'item', id] as const;
export const goldenAgreementKey = ['golden', 'agreement'] as const;
export const goldenEvalRunsKey = ['golden', 'eval-runs'] as const;
export const goldenMetricsKey = (runId: string, compareId?: string) =>
  ['golden', 'metrics', runId, compareId ?? 'none'] as const;
export const goldenPromptSnapshotKey = ['golden', 'prompt-snapshot'] as const;

/** 计划还在推进（含排队）时才需要轮询 */
const isActivePlanStatus = (status: TestPlanStatus | undefined): boolean =>
  status === 'queued' || status === 'running';

export const useTestOverview = () =>
  useQuery({
    queryKey: testOverviewKey,
    queryFn: fetchTestOverview,
    refetchInterval: (query) => {
      const activeBatch: TestBatch | null | undefined =
        query.state.data?.activeBatch;
      return activeBatch && isActiveBatchStatus(activeBatch.status)
        ? 2000
        : false;
    },
    ...readRetry,
  });

export const useTestCases = (
  query: TestCaseQuery = { pageSize: 200 },
  enabled = true,
) =>
  useQuery({
    queryKey: [...testCasesKey, query],
    queryFn: () => fetchTestCases(query),
    enabled,
    ...readRetry,
  });

export const useTestCaseHistory = (
  seq: number | null,
  page = 1,
  pageSize = 20,
) =>
  useQuery({
    queryKey: testCaseHistoryKey(seq ?? 0, page, pageSize),
    queryFn: () => fetchTestCaseHistory(seq ?? 0, page, pageSize),
    enabled: seq !== null && seq > 0,
    ...readRetry,
  });

export const useCreateTestCases = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateTestCasesRequest) => createTestCases(body),
    retry: false,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['test'] });
    },
  });
};

export const useTestCaseGroups = () =>
  useQuery({
    queryKey: testCaseGroupsKey,
    queryFn: fetchTestCaseGroups,
    ...readRetry,
  });

export const useCreateTestCaseGroup = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateTestCaseGroupRequest) => createTestCaseGroup(body),
    retry: false,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['test'] });
    },
  });
};

export const useUpdateTestCaseGroup = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; name: string }) =>
      updateTestCaseGroup(input.id, { name: input.name }),
    retry: false,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['test'] });
    },
  });
};

export const useDeleteTestCaseGroup = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteTestCaseGroup(id),
    retry: false,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['test'] });
    },
  });
};

export const useAssignTestCaseGroup = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: AssignTestCaseGroupRequest) => assignTestCaseGroup(body),
    retry: false,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['test'] });
    },
  });
};

export const useTestSyncRuns = () =>
  useQuery({
    queryKey: testSyncRunsKey,
    queryFn: fetchTestSyncRuns,
    ...readRetry,
  });

export const useTestBatches = (
  limit = 20,
  includeDev = false,
  model = '',
) =>
  useQuery({
    queryKey: [...testBatchesKey(includeDev, model), limit],
    queryFn: () => fetchTestBatches(limit, includeDev, model),
    ...readRetry,
  });

export const useTestBatch = (id: string | null) =>
  useQuery({
    queryKey: testBatchKey(id ?? 'none'),
    queryFn: () => fetchTestBatch(id ?? ''),
    enabled: id !== null && id.length > 0,
    ...readRetry,
    refetchInterval: (query) => {
      const status: TestBatchStatus | undefined =
        query.state.data?.batch.status;
      return status && isActiveBatchStatus(status) ? 2000 : false;
    },
  });

export const useTestRun = (id: string | null) =>
  useQuery({
    queryKey: testRunKey(id ?? 'none'),
    queryFn: () => fetchTestRun(id ?? ''),
    enabled: id !== null && id.length > 0,
    ...readRetry,
  });

export const useTestReports = (
  batchId?: string,
  includeDev = false,
  model = '',
) =>
  useQuery({
    queryKey: testReportsKey(batchId, includeDev, model),
    queryFn: () => fetchTestReports(batchId, includeDev, model),
    ...readRetry,
  });

export const useGenerateTestReport = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { batchId: string; body: GenerateTestReportRequest }) =>
      generateTestReport(input.batchId, input.body),
    retry: false,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['test', 'reports'] });
    },
  });
};

export const useDeleteTestReport = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => deleteTestReport(id),
    retry: false,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['test', 'reports'] });
    },
  });
};

export const useTestBenchmarks = () =>
  useQuery({
    queryKey: testBenchmarksKey,
    queryFn: fetchTestBenchmarks,
    refetchInterval: 3000,
    ...readRetry,
  });

export const useTestBenchmarkDetail = (groupId: string | null) =>
  useQuery({
    queryKey: testBenchmarkKey(groupId ?? 'none'),
    queryFn: () => fetchTestBenchmarkDetail(groupId ?? ''),
    enabled: Boolean(groupId),
    refetchInterval: groupId ? 4000 : false,
    ...readRetry,
  });

export const useStartTestBenchmark = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: StartTestBenchmarkRequest) =>
      startTestBenchmark(body),
    retry: false,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['test'] });
    },
  });
};

export const useRerunTestBenchmarkSlot = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      groupId: string;
      body: RerunBenchmarkSlotRequest;
    }) => rerunTestBenchmarkSlot(input.groupId, input.body),
    retry: false,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['test'] });
    },
  });
};

export const useTestSettings = () =>
  useQuery({
    queryKey: testSettingsKey,
    queryFn: fetchTestSettings,
    ...readRetry,
  });

export const useTestBaselines = () =>
  useQuery({
    queryKey: testBaselinesKey,
    queryFn: fetchTestBaselines,
    ...readRetry,
  });

export const useTestBaselineCompare = (id: string | null, runId?: string) =>
  useQuery({
    queryKey: testBaselineCompareKey(id ?? 'none', runId),
    queryFn: () => fetchTestBaselineCompare(id ?? '', runId),
    enabled: Boolean(id),
    ...readRetry,
  });

export const useTestCompare = (
  left: string | null,
  right: string | null,
  includeDev = false,
) =>
  useQuery({
    queryKey: testCompareKey(left ?? 'none', right ?? 'none', includeDev),
    queryFn: () => fetchTestCompare(left ?? '', right ?? '', includeDev),
    enabled: Boolean(left && right && left !== right),
    ...readRetry,
  });

export const useSuspectedDevBatches = (enabled = true) =>
  useQuery({
    queryKey: ['test', 'data-lifecycle', 'suspects'],
    queryFn: () => fetchSuspectedDevBatches(100),
    enabled,
    ...readRetry,
  });

export const useUpdateBatchRunType = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { batchId: string; runType: TestRunType }) =>
      updateTestBatchRunType(input.batchId, input.runType),
    retry: false,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['test'] });
    },
  });
};

export const useBulkMarkDevTest = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (batchIds: string[]) => bulkMarkDevTest(batchIds),
    retry: false,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['test'] });
    },
  });
};

export const useTestArchivePreview = () =>
  useMutation({
    mutationFn: fetchTestArchivePreview,
    retry: false,
  });

export const useExecuteTestArchive = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: TestArchiveExecuteRequest) => executeTestArchive(body),
    retry: false,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['test', 'batches'] });
      void queryClient.invalidateQueries({ queryKey: ['test', 'reports'] });
      void queryClient.invalidateQueries({ queryKey: ['test', 'batch'] });
    },
  });
};

export const useReviewTestRun = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { runId: string; body: ReviewTestRunRequest }) =>
      reviewTestRun(input.runId, input.body),
    retry: false,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['test'] });
    },
  });
};

export const useAiReviewTestSeq = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (seq: number) => aiReviewTestBySeq(seq),
    retry: false,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['test'] });
    },
  });
};

export const useAiReviewTestRun = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (runId: string) => aiReviewTestRun(runId),
    retry: false,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['test'] });
    },
  });
};

export const useAiReviewStats = (batchId?: string, enabled = true) =>
  useQuery({
    queryKey: aiReviewStatsKey(batchId),
    queryFn: () => fetchAiReviewStats(batchId),
    enabled,
    ...readRetry,
  });

export const useBatchAiReview = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { batchId: string; limit?: number }) =>
      batchAiReview(input.batchId, input.limit ?? 5),
    retry: false,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['test'] });
    },
  });
};

export const useRunInsight = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (runId: string) => generateRunInsight(runId),
    retry: false,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['test'] });
    },
  });
};

export const useBatchSummary = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (batchId: string) => generateBatchSummary(batchId),
    retry: false,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['test'] });
    },
  });
};

export const useSyncTestCases = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: syncTestCases,
    retry: false,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['test'] });
    },
  });
};

export const useImportTestCasesDataset = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: importTestCasesDataset,
    retry: false,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['test'] });
    },
  });
};

export const useStartTestBatch = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: StartTestBatchRequest) => startTestBatch(body),
    retry: false,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['test'] });
    },
  });
};

export const useStopTestBatch = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => stopTestBatch(id),
    retry: false,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['test'] });
    },
  });
};

export const useResumeTestBatch = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => resumeTestBatch(id),
    retry: false,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['test'] });
    },
  });
};

export const useRetryTestBatchRestore = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => retryTestBatchRestore(id),
    retry: false,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['test'] });
    },
  });
};

export const useExecutorHealth = () =>
  useQuery({
    queryKey: ['test', 'executor-health'],
    queryFn: fetchExecutorHealth,
    refetchInterval: 15000,
  });

export const useSetExecutorAutoResume = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (autoResume: boolean) => updateExecutorAutoResume(autoResume),
    retry: false,
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ['test', 'executor-health'],
      });
    },
  });
};

export const useTestCapacity = () =>  useQuery({
    queryKey: testCapacityKey,
    queryFn: fetchCapacity,
    ...readRetry,
  });

export const useTestPlans = () =>
  useQuery({
    queryKey: testPlansKey,
    queryFn: fetchTestPlans,
    ...readRetry,
    refetchInterval: (query) => {
      const items: TestPlan[] | undefined = query.state.data?.items;
      return items && items.some((plan: TestPlan) => isActivePlanStatus(plan.status))
        ? 3000
        : false;
    },
  });

export const useTestPlan = (id: string | null) =>
  useQuery({
    queryKey: testPlanKey(id ?? 'none'),
    queryFn: () => fetchTestPlan(id ?? ''),
    enabled: id !== null && id.length > 0,
    ...readRetry,
    refetchInterval: (query) =>
      isActivePlanStatus(query.state.data?.status) ? 3000 : false,
  });

export const useCreateTestPlan = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: StartTestPlanRequest) => createTestPlan(body),
    retry: false,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: testPlansKey });
    },
  });
};

/** 计划动作：开始/继续、暂停、取消；成功后刷新计划与批次列表 */
export const useTestPlanAction = () => {
  const queryClient = useQueryClient();
  const invalidatePlanScope = (): void => {
    void queryClient.invalidateQueries({ queryKey: testPlansKey });
    void queryClient.invalidateQueries({ queryKey: ['test', 'plan'] });
    void queryClient.invalidateQueries({ queryKey: ['test', 'batch'] });
    void queryClient.invalidateQueries({ queryKey: ['test', 'overview'] });
  };

  const start = useMutation({
    mutationFn: (id: string) => startTestPlan(id),
    retry: false,
    onSuccess: invalidatePlanScope,
  });
  const pause = useMutation({
    mutationFn: (input: { id: string; mode: TestPlanPauseMode }) =>
      pauseTestPlan(input.id, input.mode),
    retry: false,
    onSuccess: invalidatePlanScope,
  });
  const cancel = useMutation({
    mutationFn: (id: string) => cancelTestPlan(id),
    retry: false,
    onSuccess: invalidatePlanScope,
  });

  return { start, pause, cancel };
};

export const useGoldenItems = (
  query: {
    split?: string;
    stratum?: string;
    status?: string;
    module?: string;
    labelMode?: string;
  } = {},
) =>
  useQuery({
    queryKey: goldenItemsKey(query),
    queryFn: () => fetchGoldenItems(query),
    ...readRetry,
  });

export const useGoldenItem = (id: string | null) =>
  useQuery({
    queryKey: goldenItemKey(id ?? ''),
    queryFn: () => fetchGoldenItem(id ?? ''),
    enabled: Boolean(id),
    ...readRetry,
  });

export const useGoldenAgreement = () =>
  useQuery({
    queryKey: goldenAgreementKey,
    queryFn: fetchGoldenAgreement,
    ...readRetry,
  });

export const useGoldenEvalRuns = () =>
  useQuery({
    queryKey: goldenEvalRunsKey,
    queryFn: fetchGoldenEvalRuns,
    ...readRetry,
  });

export const useGoldenMetrics = (
  runId: string | null,
  compareRunId?: string | null,
) =>
  useQuery({
    queryKey: goldenMetricsKey(runId ?? '', compareRunId ?? undefined),
    queryFn: () => fetchGoldenMetrics(runId ?? '', compareRunId ?? undefined),
    enabled: Boolean(runId),
    ...readRetry,
  });

export const useGoldenPromptSnapshot = () =>
  useQuery({
    queryKey: goldenPromptSnapshotKey,
    queryFn: fetchGoldenPromptSnapshot,
    ...readRetry,
  });

const useGoldenInvalidate = (): (() => void) => {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: ['golden'] });
  };
};

export const useGoldenEvidenceStart = () => {
  const invalidate = useGoldenInvalidate();
  return useMutation({
    mutationFn: startGoldenEvidenceCheck,
    retry: false,
    onSuccess: invalidate,
  });
};

export const useGoldenEvidenceStep = () => {
  const invalidate = useGoldenInvalidate();
  return useMutation({
    mutationFn: stepGoldenEvidenceCheck,
    retry: false,
    onSuccess: invalidate,
  });
};

export const useGoldenSample = () => {
  const invalidate = useGoldenInvalidate();
  return useMutation({
    mutationFn: sampleGoldenSet,
    retry: false,
    onSuccess: invalidate,
  });
};

export const useGoldenResample = () => {
  const invalidate = useGoldenInvalidate();
  return useMutation({
    mutationFn: resetGoldenSample,
    retry: false,
    onSuccess: invalidate,
  });
};

export const useGoldenLabel = () => {
  const invalidate = useGoldenInvalidate();
  return useMutation({
    mutationFn: (input: { id: string; body: GoldenLabelRequest }) =>
      labelGoldenItem(input.id, input.body),
    retry: false,
    onSuccess: invalidate,
  });
};

export const useGoldenDecide = () => {
  const invalidate = useGoldenInvalidate();
  return useMutation({
    mutationFn: (input: { id: string; body: GoldenDecideRequest }) =>
      decideGoldenItem(input.id, input.body),
    retry: false,
    onSuccess: invalidate,
  });
};

export const useGoldenAdjudicate = () => {
  const invalidate = useGoldenInvalidate();
  return useMutation({
    mutationFn: (input: { id: string; body: GoldenDecideRequest }) =>
      adjudicateGoldenItem(input.id, input.body),
    retry: false,
    onSuccess: invalidate,
  });
};

export const useGoldenReset = () => {
  const invalidate = useGoldenInvalidate();
  return useMutation({
    mutationFn: (id: string) => resetGoldenItem(id),
    retry: false,
    onSuccess: invalidate,
  });
};

export const useGoldenEvalStart = () => {
  const invalidate = useGoldenInvalidate();
  return useMutation({
    mutationFn: (body: GoldenEvalStartRequest) => startGoldenEvaluation(body),
    retry: false,
    onSuccess: invalidate,
  });
};

export const useGoldenEvalStep = () => {
  const invalidate = useGoldenInvalidate();
  return useMutation({
    mutationFn: (input: { runId: string; body?: GoldenEvalStepRequest }) =>
      stepGoldenEvaluation(input.runId, input.body),
    retry: false,
    onSuccess: invalidate,
  });
};

export const useGoldenEvalRetry = () => {
  const invalidate = useGoldenInvalidate();
  return useMutation({
    mutationFn: (input: { runId: string; seqs: number[] }) =>
      retryGoldenEvaluation(input.runId, input.seqs),
    retry: false,
    onSuccess: invalidate,
  });
};

export const useGoldenDeleteEval = () => {
  const invalidate = useGoldenInvalidate();
  return useMutation({
    mutationFn: (id: string) => deleteGoldenEvalRun(id),
    retry: false,
    onSuccess: invalidate,
  });
};
