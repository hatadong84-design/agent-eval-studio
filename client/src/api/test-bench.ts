import { axiosForBackend } from '@client/src/lib/http-client';
import { markUnauthorized } from '@client/src/lib/auth-state';
import type {
  AiReviewBatchResponse,
  AssignTestCaseGroupRequest,
  AssignTestCaseGroupResponse,
  CreateTestCaseGroupRequest,
  AiReviewStatsResponse,
  AiReviewTestRunResponse,
  CreateTestCasesRequest,
  CreateTestCasesResponse,
  ExportTestCasesDatasetResponse,
  GenerateTestReportRequest,
  ImportTestCasesDatasetRequest,
  ImportTestCasesDatasetResponse,
  TestCaseDatasetFormat,
  GenerateTestReportResponse,
  RerunBenchmarkSlotRequest,
  RerunBenchmarkSlotResponse,
  GoldenAgreementResponse,
  GoldenDecideRequest,
  GoldenEvalRetryResponse,
  GoldenEvalRun,
  GoldenEvalRunListResponse,
  GoldenEvalStartRequest,
  GoldenEvalStartResponse,
  GoldenEvalStepRequest,
  GoldenEvalStepResponse,
  GoldenEvidenceCheckStartResponse,
  GoldenEvidenceCheckStepResponse,
  GoldenItem,
  GoldenItemDetail,
  GoldenItemListResponse,
  GoldenLabelRequest,
  GoldenMetricsResponse,
  GoldenPromptSnapshot,
  GoldenSampleResponse,
  RetryTestBatchRestoreResponse,
  ReviewTestRunRequest,
  ReviewTestRunResponse,
  StartTestBatchRequest,
  StartTestBatchResponse,
  StartTestBenchmarkRequest,
  StartTestBenchmarkResponse,
  StartTestPlanRequest,
  StartTestPlanResponse,
  StopTestBatchResponse,
  SyncTestCasesResponse,
  TestBaselineCompareResponse,
  TestBaselineListResponse,
  TestBatch,
  TestBatchCompareResponse,
  TestBatchListResponse,
  TestBatchDetailResponse,
  TestBatchSummaryResponse,
  TestBenchmarkDetail,
  TestBenchmarkListResponse,
  TestCapacity,
  TestCaseHistoryResponse,
  TestCaseGroup,
  TestCaseGroupListResponse,
  TestCaseListResponse,
  TestCaseQualityResponse,
  TestCaseQualityScanResponse,
  TestExecutorHealth,
  TestOverviewResponse,
  TestPlan,
  TestPlanListResponse,
  TestReportListResponse,
  TestRunType,
  TestArchiveExecuteRequest,
  TestArchiveExecuteResponse,
  TestArchivePreviewResponse,
  BulkMarkDevTestResponse,
  TestRunDetail,
  TestRunInsightResponse,
  TestSettingsResponseWithProfiles,
  TestSyncRun,
  UpdateTestCaseGroupRequest,
  DeleteTestCaseGroupResponse,
} from '@shared/api.interface';

const TEST_BENCH_URL_PATTERN = /(?:^|\/)api\/test\//u;

function isTestBenchUrl(url: string | undefined): boolean {
  if (!url) return false;
  return TEST_BENCH_URL_PATTERN.test(url);
}

/**
 * axiosForBackend 对 403 会 resolve 成普通响应，读 data 前必须显式判定。
 * 这里抛一个带 response.error.message 的错误，交给 getApiErrorMessage 统一取文案。
 */
class TestBenchRequestError extends Error {
  readonly response: {
    status: number;
    data: { error: { code: string; message: string } };
  };

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'TestBenchRequestError';
    this.response = { status, data: { error: { code, message } } };
  }
}

function readLoginUrl(error: unknown): string {
  const headers = (error as { response?: { headers?: unknown } }).response
    ?.headers;
  if (!headers) return '';
  const getter = (headers as { get?: unknown }).get;
  if (typeof getter === 'function') {
    const value = (getter as (name: string) => unknown).call(
      headers,
      'x-login-url',
    );
    if (typeof value === 'string' && value) return value;
  }
  const raw = (headers as Record<string, unknown>)['x-login-url'];
  return typeof raw === 'string' ? raw : '';
}

function assertReadable(status: number, url?: string): void {
  if (status === 401) {
    if (!url || isTestBenchUrl(url)) {
      markUnauthorized();
    }
    throw new TestBenchRequestError(
      401,
      'UNAUTHORIZED',
      '登录已过期，请重新登录',
    );
  }
  if (status === 403) {
    throw new TestBenchRequestError(
      403,
      'FORBIDDEN',
      '当前账号没有访问云端测试台的权限',
    );
  }
}

let authHandlersBound = false;

function bindAuthHandlers(): void {
  if (authHandlersBound) return;
  authHandlersBound = true;
  axiosForBackend.interceptors.request.use((config) => {
    if (!isTestBenchUrl(config.url)) {
      return config;
    }
    const extended = config as typeof config & {
      meta?: Record<string, unknown>;
    };
    extended.meta = { ...(extended.meta ?? {}), autoJumpToLogin: false };
    return config;
  });
  axiosForBackend.interceptors.response.use(null, (error: unknown) => {
    const status = (error as { response?: { status?: number } }).response
      ?.status;
    const url = (error as { config?: { url?: string } }).config?.url;
    if (status === 401 && isTestBenchUrl(url)) {
      markUnauthorized(readLoginUrl(error));
    }
    return Promise.reject(error);
  });
}

bindAuthHandlers();

export async function fetchTestOverview(): Promise<TestOverviewResponse> {
  const response = await axiosForBackend.get<TestOverviewResponse>(
    '/api/test/overview',
    { timeout: 8000 },
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export interface TestCaseQuery {
  page?: number;
  pageSize?: number;
  search?: string;
  risk?: string;
  evidence?: string;
  access?: string;
  module?: string;
  groupId?: string;
  ungrouped?: boolean;
  status?: string;
  batchId?: string;
  latestBatch?: boolean;
  sort?: 'seq' | 'riskLevel' | 'status' | 'updatedAt' | 'lastRunAt';
  order?: 'asc' | 'desc';
  includeInactive?: boolean;
}

export async function fetchTestCases(
  query: TestCaseQuery = {},
): Promise<TestCaseListResponse> {
  const response = await axiosForBackend.get<TestCaseListResponse>(
    '/api/test/cases',
    { params: query },
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function fetchTestCaseHistory(
  seq: number,
  page = 1,
  pageSize = 20,
): Promise<TestCaseHistoryResponse> {
  const response = await axiosForBackend.get<TestCaseHistoryResponse>(
    `/api/test/cases/${seq}/history`,
    { params: { page, pageSize } },
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function createTestCases(
  body: CreateTestCasesRequest,
): Promise<CreateTestCasesResponse> {
  const response = await axiosForBackend.post<CreateTestCasesResponse>(
    '/api/test/cases',
    body,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function fetchTestCaseGroups(): Promise<TestCaseGroupListResponse> {
  const response = await axiosForBackend.get<TestCaseGroupListResponse>(
    '/api/test/case-groups',
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function createTestCaseGroup(
  body: CreateTestCaseGroupRequest,
): Promise<TestCaseGroup> {
  const response = await axiosForBackend.post<TestCaseGroup>(
    '/api/test/case-groups',
    body,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function updateTestCaseGroup(
  id: string,
  body: UpdateTestCaseGroupRequest,
): Promise<TestCaseGroup> {
  const response = await axiosForBackend.patch<TestCaseGroup>(
    `/api/test/case-groups/${id}`,
    body,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function deleteTestCaseGroup(
  id: string,
): Promise<DeleteTestCaseGroupResponse> {
  const response = await axiosForBackend.delete<DeleteTestCaseGroupResponse>(
    `/api/test/case-groups/${id}`,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function assignTestCaseGroup(
  body: AssignTestCaseGroupRequest,
): Promise<AssignTestCaseGroupResponse> {
  const response = await axiosForBackend.patch<AssignTestCaseGroupResponse>(
    '/api/test/cases/group',
    body,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function fetchTestSyncRuns(): Promise<TestSyncRun[]> {
  const response = await axiosForBackend.get<TestSyncRun[]>(
    '/api/test/sync-runs',
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function syncTestCases(): Promise<SyncTestCasesResponse> {
  const response = await axiosForBackend.post<SyncTestCasesResponse>(
    '/api/test/cases/sync',
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function importTestCasesDataset(
  body: ImportTestCasesDatasetRequest,
): Promise<ImportTestCasesDatasetResponse> {
  const response = await axiosForBackend.post<ImportTestCasesDatasetResponse>(
    '/api/test/cases/import',
    body,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function exportTestCasesDataset(
  format: TestCaseDatasetFormat,
): Promise<ExportTestCasesDatasetResponse> {
  const response = await axiosForBackend.get<ExportTestCasesDatasetResponse>(
    '/api/test/cases/export',
    { params: { format } },
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function fetchTestBatches(
  limit = 20,
  includeDev = false,
  model = '',
): Promise<TestBatchListResponse> {
  const response = await axiosForBackend.get<TestBatchListResponse>(
    '/api/test/batches',
    {
      params: {
        limit,
        includeDev: includeDev ? true : undefined,
        ...(model ? { model } : {}),
      },
    },
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function startTestBatch(
  body: StartTestBatchRequest,
): Promise<StartTestBatchResponse> {
  const response = await axiosForBackend.post<StartTestBatchResponse>(
    '/api/test/batches',
    body,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function fetchTestBatch(
  id: string,
): Promise<TestBatchDetailResponse> {
  const response = await axiosForBackend.get<TestBatchDetailResponse>(
    `/api/test/batches/${id}`,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function stopTestBatch(id: string): Promise<StopTestBatchResponse> {
  const response = await axiosForBackend.post<StopTestBatchResponse>(
    `/api/test/batches/${id}/stop`,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function resumeTestBatch(
  id: string,
): Promise<StopTestBatchResponse> {
  const response = await axiosForBackend.post<StopTestBatchResponse>(
    `/api/test/batches/${id}/resume`,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function retryTestBatchRestore(
  id: string,
): Promise<RetryTestBatchRestoreResponse> {
  const response = await axiosForBackend.post<RetryTestBatchRestoreResponse>(
    `/api/test/batches/${id}/restore`,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function fetchExecutorHealth(): Promise<TestExecutorHealth> {
  const response = await axiosForBackend.get<TestExecutorHealth>(
    '/api/test/executor-health',
    { timeout: 8000 },
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function updateExecutorAutoResume(
  autoResume: boolean,
): Promise<TestExecutorHealth> {
  const response = await axiosForBackend.patch<TestExecutorHealth>(
    '/api/test/executor-health',
    { autoResume },
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function fetchTestRun(id: string): Promise<TestRunDetail> {
  const response = await axiosForBackend.get<TestRunDetail>(
    `/api/test/runs/${id}`,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function reviewTestRun(
  id: string,
  body: ReviewTestRunRequest,
): Promise<ReviewTestRunResponse> {
  const response = await axiosForBackend.post<ReviewTestRunResponse>(
    `/api/test/runs/${id}/review`,
    body,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function aiReviewTestBySeq(
  seq: number,
): Promise<AiReviewTestRunResponse> {
  const response = await axiosForBackend.post<AiReviewTestRunResponse>(
    `/api/test/cases/${seq}/ai-review`,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function aiReviewTestRun(
  id: string,
): Promise<AiReviewTestRunResponse> {
  const response = await axiosForBackend.post<AiReviewTestRunResponse>(
    `/api/test/runs/${id}/ai-review`,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function fetchAiReviewStats(
  batchId?: string,
): Promise<AiReviewStatsResponse> {
  const response = await axiosForBackend.get<AiReviewStatsResponse>(
    '/api/test/ai-review/stats',
    { params: batchId ? { batchId } : undefined },
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function batchAiReview(
  batchId: string,
  limit = 5,
): Promise<AiReviewBatchResponse> {
  const response = await axiosForBackend.post<AiReviewBatchResponse>(
    '/api/test/ai-review/batch',
    { batchId, limit },
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function generateRunInsight(
  id: string,
): Promise<TestRunInsightResponse> {
  const response = await axiosForBackend.post<TestRunInsightResponse>(
    `/api/test/runs/${id}/insight`,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function generateCaseQuality(
  seq: number,
): Promise<TestCaseQualityResponse> {
  const response = await axiosForBackend.post<TestCaseQualityResponse>(
    `/api/test/cases/${seq}/quality`,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function scanCaseQuality(
  seqs: number[],
): Promise<TestCaseQualityScanResponse> {
  const response = await axiosForBackend.post<TestCaseQualityScanResponse>(
    '/api/test/cases/quality-scan',
    { seqs },
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function generateBatchSummary(
  id: string,
): Promise<TestBatchSummaryResponse> {
  const response = await axiosForBackend.post<TestBatchSummaryResponse>(
    `/api/test/batches/${id}/summary`,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function fetchTestCompare(
  leftBatchId: string,
  rightBatchId: string,
  includeDev = false,
): Promise<TestBatchCompareResponse> {
  const response = await axiosForBackend.get<TestBatchCompareResponse>(
    '/api/test/compare',
    {
      params: {
        leftBatchId,
        rightBatchId,
        includeDev: includeDev ? true : undefined,
      },
    },
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function fetchTestReports(
  batchId?: string,
  includeDev = false,
  model = '',
): Promise<TestReportListResponse> {
  const response = await axiosForBackend.get<TestReportListResponse>(
    '/api/test/reports',
    {
      params: {
        ...(batchId ? { batchId } : {}),
        includeDev: includeDev ? true : undefined,
        ...(model ? { model } : {}),
      },
    },
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function fetchSuspectedDevBatches(
  limit = 100,
): Promise<TestBatchListResponse> {
  const response = await axiosForBackend.get<TestBatchListResponse>(
    '/api/test/data-lifecycle/suspects',
    { params: { limit } },
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function updateTestBatchRunType(
  id: string,
  runType: TestRunType,
): Promise<{ batch: TestBatch }> {
  const response = await axiosForBackend.patch<{ batch: TestBatch }>(
    `/api/test/batches/${encodeURIComponent(id)}/run-type`,
    { runType },
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function bulkMarkDevTest(
  batchIds: string[],
): Promise<BulkMarkDevTestResponse> {
  const response = await axiosForBackend.post<BulkMarkDevTestResponse>(
    '/api/test/data-lifecycle/mark-dev-test',
    { batchIds },
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function fetchTestArchivePreview(): Promise<TestArchivePreviewResponse> {
  const response = await axiosForBackend.get<TestArchivePreviewResponse>(
    '/api/test/data-lifecycle/archive/preview',
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function executeTestArchive(
  body: TestArchiveExecuteRequest,
): Promise<TestArchiveExecuteResponse> {
  const response = await axiosForBackend.post<TestArchiveExecuteResponse>(
    '/api/test/data-lifecycle/archive',
    body,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function fetchTestBenchmarks(): Promise<TestBenchmarkListResponse> {
  const response = await axiosForBackend.get<TestBenchmarkListResponse>(
    '/api/test/benchmarks',
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function fetchTestBenchmarkDetail(
  groupId: string,
): Promise<TestBenchmarkDetail> {
  const response = await axiosForBackend.get<TestBenchmarkDetail>(
    `/api/test/benchmarks/${encodeURIComponent(groupId)}`,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function startTestBenchmark(
  body: StartTestBenchmarkRequest,
): Promise<StartTestBenchmarkResponse> {
  const response = await axiosForBackend.post<StartTestBenchmarkResponse>(
    '/api/test/benchmarks/start',
    body,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function rerunTestBenchmarkSlot(
  groupId: string,
  body: RerunBenchmarkSlotRequest,
): Promise<RerunBenchmarkSlotResponse> {
  const response = await axiosForBackend.post<RerunBenchmarkSlotResponse>(
    `/api/test/benchmarks/${encodeURIComponent(groupId)}/rerun-slot`,
    body,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function fetchTestBenchmarkReportBlob(
  groupId: string,
): Promise<Blob> {
  const response = await axiosForBackend.get<Blob>(
    `/api/test/benchmarks/${encodeURIComponent(groupId)}/export-html`,
    { responseType: 'blob' },
  );
  assertReadable(response.status, response.config.url);
  if (response.status === 403) {
    throw new Error('没有权限导出该横评报告');
  }
  return response.data;
}

export async function fetchTestReportBlob(id: string): Promise<Blob> {
  const response = await axiosForBackend.get<Blob>(
    `/api/test/reports/${encodeURIComponent(id)}/download`,
    { responseType: 'blob' },
  );
  assertReadable(response.status, response.config.url);
  if (response.status === 403) {
    throw new Error('没有权限打开该报告');
  }
  return response.data;
}

export async function deleteTestReport(
  id: string,
): Promise<{ removed: true }> {
  const response = await axiosForBackend.delete<{ removed: true }>(
    `/api/test/reports/${encodeURIComponent(id)}`,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function generateTestReport(
  batchId: string,
  body: GenerateTestReportRequest,
): Promise<GenerateTestReportResponse> {
  const response = await axiosForBackend.post<GenerateTestReportResponse>(
    `/api/test/batches/${batchId}/report`,
    body,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function fetchTestSettings(): Promise<TestSettingsResponseWithProfiles> {
  const response = await axiosForBackend.get<TestSettingsResponseWithProfiles>(
    '/api/test/settings',
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function fetchTestBaselines(): Promise<TestBaselineListResponse> {
  const response = await axiosForBackend.get<TestBaselineListResponse>(
    '/api/test/baselines',
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function fetchTestBaselineCompare(
  id: string,
  runId?: string,
): Promise<TestBaselineCompareResponse> {
  const response = await axiosForBackend.get<TestBaselineCompareResponse>(
    `/api/test/baselines/${id}/compare`,
    { params: runId ? { runId } : undefined },
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export type TestPlanPauseMode = 'now' | 'graceful';

export async function fetchCapacity(): Promise<TestCapacity> {
  const response = await axiosForBackend.get<TestCapacity>(
    '/api/test/capacity',
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function fetchTestPlans(): Promise<TestPlanListResponse> {
  const response = await axiosForBackend.get<TestPlanListResponse>(
    '/api/test/plans',
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function fetchTestPlan(id: string): Promise<TestPlan> {
  const response = await axiosForBackend.get<TestPlan>(
    `/api/test/plans/${id}`,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function createTestPlan(
  body: StartTestPlanRequest,
): Promise<StartTestPlanResponse> {
  const response = await axiosForBackend.post<StartTestPlanResponse>(
    '/api/test/plans',
    body,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function startTestPlan(
  id: string,
): Promise<StartTestPlanResponse> {
  const response = await axiosForBackend.post<StartTestPlanResponse>(
    `/api/test/plans/${id}/start`,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function pauseTestPlan(
  id: string,
  mode: TestPlanPauseMode,
): Promise<StartTestPlanResponse> {
  const response = await axiosForBackend.post<StartTestPlanResponse>(
    `/api/test/plans/${id}/pause`,
    { mode },
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function cancelTestPlan(
  id: string,
): Promise<StartTestPlanResponse> {
  const response = await axiosForBackend.post<StartTestPlanResponse>(
    `/api/test/plans/${id}/cancel`,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function fetchGoldenItems(query?: {
  split?: string;
  stratum?: string;
  status?: string;
  module?: string;
  labelMode?: string;
}): Promise<GoldenItemListResponse> {
  const response = await axiosForBackend.get<GoldenItemListResponse>(
    '/api/test/golden/items',
    { params: query },
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function fetchGoldenItem(id: string): Promise<GoldenItemDetail> {
  const response = await axiosForBackend.get<GoldenItemDetail>(
    `/api/test/golden/items/${encodeURIComponent(id)}`,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function startGoldenEvidenceCheck(): Promise<GoldenEvidenceCheckStartResponse> {
  const response = await axiosForBackend.post<GoldenEvidenceCheckStartResponse>(
    '/api/test/golden/evidence-check/start',
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function stepGoldenEvidenceCheck(): Promise<GoldenEvidenceCheckStepResponse> {
  const response = await axiosForBackend.post<GoldenEvidenceCheckStepResponse>(
    '/api/test/golden/evidence-check/step',
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function sampleGoldenSet(): Promise<GoldenSampleResponse> {
  const response = await axiosForBackend.post<GoldenSampleResponse>(
    '/api/test/golden/sample',
    { force: false },
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function resetGoldenSample(): Promise<GoldenSampleResponse> {
  const response = await axiosForBackend.post<GoldenSampleResponse>(
    '/api/test/golden/sample',
    { force: true },
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function labelGoldenItem(
  id: string,
  body: GoldenLabelRequest,
): Promise<GoldenItemDetail> {
  const response = await axiosForBackend.post<GoldenItemDetail>(
    `/api/test/golden/items/${encodeURIComponent(id)}/label`,
    body,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function decideGoldenItem(
  id: string,
  body: GoldenDecideRequest,
): Promise<GoldenItemDetail> {
  const response = await axiosForBackend.post<GoldenItemDetail>(
    `/api/test/golden/items/${encodeURIComponent(id)}/decide`,
    body,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function adjudicateGoldenItem(
  id: string,
  body: GoldenDecideRequest,
): Promise<GoldenItemDetail> {
  const response = await axiosForBackend.post<GoldenItemDetail>(
    `/api/test/golden/items/${encodeURIComponent(id)}/adjudicate`,
    body,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function resetGoldenItem(id: string): Promise<GoldenItem> {
  const response = await axiosForBackend.post<GoldenItem>(
    `/api/test/golden/items/${encodeURIComponent(id)}/reset`,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function fetchGoldenAgreement(): Promise<GoldenAgreementResponse> {
  const response = await axiosForBackend.get<GoldenAgreementResponse>(
    '/api/test/golden/agreement',
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function startGoldenEvaluation(
  body: GoldenEvalStartRequest,
): Promise<GoldenEvalStartResponse> {
  const response = await axiosForBackend.post<GoldenEvalStartResponse>(
    '/api/test/golden/evaluate/start',
    body,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function stepGoldenEvaluation(
  runId: string,
  body: GoldenEvalStepRequest = {},
): Promise<GoldenEvalStepResponse> {
  const response = await axiosForBackend.post<GoldenEvalStepResponse>(
    `/api/test/golden/evaluate/${encodeURIComponent(runId)}/step`,
    body,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function retryGoldenEvaluation(
  runId: string,
  seqs: number[],
): Promise<GoldenEvalRetryResponse> {
  const response = await axiosForBackend.post<GoldenEvalRetryResponse>(
    `/api/test/golden/evaluate/${encodeURIComponent(runId)}/retry`,
    { seqs },
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function fetchGoldenEvalRuns(): Promise<GoldenEvalRunListResponse> {
  const response = await axiosForBackend.get<GoldenEvalRunListResponse>(
    '/api/test/golden/eval-runs',
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function fetchGoldenEvalRun(id: string): Promise<GoldenEvalRun> {
  const response = await axiosForBackend.get<GoldenEvalRun>(
    `/api/test/golden/eval-runs/${encodeURIComponent(id)}`,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function fetchGoldenMetrics(
  evalRunId: string,
  compareEvalRunId?: string,
): Promise<GoldenMetricsResponse> {
  const response = await axiosForBackend.get<GoldenMetricsResponse>(
    '/api/test/golden/metrics',
    { params: { evalRunId, compareEvalRunId } },
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function fetchGoldenPromptSnapshot(): Promise<GoldenPromptSnapshot> {
  const response = await axiosForBackend.get<GoldenPromptSnapshot>(
    '/api/test/golden/prompt-snapshot',
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function fetchGoldenExportBlob(): Promise<Blob> {
  const response = await axiosForBackend.get<Blob>('/api/test/golden/export', {
    responseType: 'blob',
  });
  assertReadable(response.status, response.config.url);
  return response.data;
}

export async function deleteGoldenEvalRun(
  id: string,
): Promise<{ removed: true }> {
  const response = await axiosForBackend.delete<{ removed: true }>(
    `/api/test/golden/eval-runs/${encodeURIComponent(id)}`,
  );
  assertReadable(response.status, response.config.url);
  return response.data;
}
