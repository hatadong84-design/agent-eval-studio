import { createHash, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
} from '@nestjs/common';
import {
  DRIZZLE_DATABASE,
  type PostgresJsDatabase,
} from '@server/platform-core';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  ilike,
  inArray,
  isNull,
  like,
  lt,
  max,
  ne,
  or,
  sql,
} from 'drizzle-orm';
import {
  testAiReviewLog,
  testArtifact,
  testBatch,
  testCase,
  testCaseGroup,
  testJudgment,
  testReadback,
  testRun,
  testRunInsight,
  testSyncRun,
} from '../../database/schema';
import {
  aggregateEfficiencyIssues,
  buildEfficiencyComparison,
  deriveEfficiencyIssues,
  evaluateEfficiency,
  summarizeEfficiency,
} from '@shared/efficiency-metrics';
import {
  aggregateBatchPipelineHealth,
  deriveRunPipelineHealth,
} from '@shared/pipeline-diagnostics';
import {
  isTestALevel,
  isTestCaseAccessMode,
  isTestCaseModule,
  isTestFinalSource,
  isTestCaseModuleSource,
  isTestRiskLevel,
  isTestReasoningEffort,
  TEST_BATCH_SCOPE_LABELS,
  TEST_INFRA_REASON_CODES,
  type TestExecutorHealth,
  type UpdateTestCaseRequest,
  isTestManualVerdict,
  isTestVerdict,
  type CreateTestCasesRequest,
  type CreateTestCasesResponse,
  type PreviewTestBatchResponse,
  type ReviewTestRunRequest,
  type ReviewTestRunResponse,
  type StartTestBatchRequest,
  type StartTestBenchmarkRequest,
  type StartTestBenchmarkResponse,
  type RerunBenchmarkSlotRequest,
  type RerunBenchmarkSlotResponse,
  type TestBatchModelMeta,
  type SyncTestCasesResponse,
  type TestBatch,
  type TestBatchCompareResponse,
  type TestBatchDetailResponse,
  type TestBatchListResponse,
  type TestCase,
  type TestCaseAccessMode,
  type TestCaseHistoryItem,
  type TestCaseHistoryResponse,
  type TestCaseListResponse,
  type TestCapacity,
  type TestCapacitySample,
  type TestCaseModule,
  type TestCompareSide,
  type TestSyncRun,
  type TestVerdict,
  type TestOverviewResponse,
  type TestRunDetail,
  type TestRunSummary,
  type TestWriteBaseline,
} from '@shared/api.interface';
import { ProbeEnvironmentService } from '../runtime-env/probe-environment.service';
import { sampleCgroupMemory } from '../../common/process-memory';
import { TestBenchArtifactService } from './test-bench-artifact.service';
import { TestBenchBatchLabelService } from './test-bench-batch-label.service';
import { TestBenchCaseGroupService } from './test-bench-case-group.service';
import { TestBenchExecutorService } from './test-bench-executor.service';
import { TestBenchPythonService } from './test-bench-python.service';
import {
  JUDGE_RULE_VERSION,
  buildFinalPatch,
} from './test-bench-final-verdict';
import {
  buildAiReviewQualityDiagnostics,
  diagnosticsFromAiDetail,
} from './test-bench-ai-review-diagnostics';
import { TestBenchRunnerService } from './test-bench-runner.service';
import { TestBenchResultService } from './test-bench-result.service';
import { TestBenchSettingsService } from './test-bench-settings.service';
import { normalizeTrace } from './test-bench-trace';

const readMetricsTrace = (metrics: unknown): unknown => {
  if (typeof metrics !== 'object' || metrics === null) return null;
  return (metrics as { trace?: unknown }).trace ?? null;
};
import { TestBenchWorkerService } from './test-bench-worker.service';
import { TestBenchWriteService } from './test-bench-write.service';
import {
  TestCaseClassifierService,
  type AccessModeDecision,
  type ModuleDecision,
} from './test-case-classifier.service';
import {
  inferAccessModeForSync,
  judgeAccessModeByRule,
} from './test-case-access-mode';
import {
  inferModuleForSync,
  judgeTestCaseModuleByRule,
} from './test-case-module';
import { TestSiteLockService } from './test-site-lock.service';
import {
  mapBatchProgress,
  mapTestAiReviewLog,
  mapTestArtifact,
  mapTestBatch,
  mapTestCase,
  mapTestJudgment,
  mapTestReadback,
  mapTestRunInsight,
  mapTestRunSummary,
  parseFactCheck,
  parseTelemetrySnapshot,
} from './test-bench.mapper';
import type { LocalCaseRow } from './test-bench.types';
import {
  effectiveExecutorMode,
  isWorkerMode,
} from './test-executor-mode';
import {
  computeCaseFingerprint,
  parseDatasetText,
  serializeDataset,
} from './test-case-dataset';
import type {
  ExportTestCasesDatasetResponse,
  ImportTestCasesDatasetRequest,
  ImportTestCasesDatasetResponse,
  TestCaseDatasetFormat,
} from '@shared/api.interface';

const ACTIVE_STATUSES = ['queued', 'running', 'stopping'] as const;
const RUNNING_STATUSES = ['running', 'stopping'] as const;
const RESUME_WINDOW_MS = 6 * 60 * 60 * 1000;
const isExecutableCase = (item: TestCase): boolean =>
  !isTestALevel(item.riskLevel);

export interface CreateCasesOptions {
  source?: 'local' | 'ai';
  instrType?: string;
  accessReason?: string;
  rejectUnclassified?: boolean;
}

interface StartBatchQueueOptions {
  queueOnly?: boolean;
  benchmarkMeta?: Pick<
    TestBatchModelMeta,
    | 'benchmarkGroupId'
    | 'benchmarkTitle'
    | 'benchmarkOrder'
    | 'benchmarkTotal'
  >;
}

@Injectable()
export class TestBenchService implements OnApplicationBootstrap {
  private readonly logger = new Logger(TestBenchService.name);
  private inlineRecoveryRunning = false;
  private benchmarkQueueRunning = false;

  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    private readonly environment: ProbeEnvironmentService,
    private readonly python: TestBenchPythonService,
    private readonly artifacts: TestBenchArtifactService,
    private readonly runner: TestBenchRunnerService,
    private readonly results: TestBenchResultService,
    private readonly settings: TestBenchSettingsService,
    private readonly lock: TestSiteLockService,
    private readonly worker: TestBenchWorkerService,
    private readonly writeService: TestBenchWriteService,
    private readonly executor: TestBenchExecutorService,
    private readonly classifier: TestCaseClassifierService,
    private readonly caseGroups: TestBenchCaseGroupService,
    private readonly batchLabels: TestBenchBatchLabelService,
  ) {}

  onApplicationBootstrap(): void {
    const bootDelay = setTimeout(() => {
      void this.recoverInlineBatches();
    }, 5_000);
    bootDelay.unref?.();
    const timer = setInterval(() => {
      void this.recoverInlineBatches();
    }, 15_000);
    timer.unref?.();
    const benchmarkTimer = setInterval(() => {
      void this.startNextQueuedBenchmark();
    }, 5_000);
    benchmarkTimer.unref?.();
  }

  private async recoverInlineBatches(): Promise<void> {
    if (this.inlineRecoveryRunning) return;
    this.inlineRecoveryRunning = true;
    try {
      await this.reapInlineBatches(true);
      await this.startNextQueuedBenchmark();
      if (!(await this.findActiveBatch())) {
        await this.autoResumeInterrupted();
      }
    } catch (error) {
      this.logger.warn(
        `执行器自动恢复巡检失败：${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    } finally {
      this.inlineRecoveryRunning = false;
    }
  }

  /** 容量档案：cgroup 真实上限与最近批次匿名内存峰值，给出建议段大小 */
  async getCapacity(): Promise<TestCapacity> {
    const cgroup = await sampleCgroupMemory();
    const rows = await this.db
      .select({
        id: testBatch.id,
        createdAt: testBatch.createdAt,
        progress: testBatch.progress,
      })
      .from(testBatch)
      .orderBy(desc(testBatch.createdAt))
      .limit(10);
    const samples: TestCapacitySample[] = [];
    for (const row of rows) {
      const progress = mapBatchProgress(row.progress);
      const anonPeakMb = Number(progress.memPeakAnonMb ?? 0);
      const limitMb = Number(progress.memLimitMb ?? 0);
      if (anonPeakMb <= 0 || limitMb <= 0) continue;
      samples.push({
        batchId: row.id,
        createdAt: row.createdAt.toISOString(),
        anonPeakMb,
        limitMb,
        ratio: Math.round((anonPeakMb / limitMb) * 1000) / 1000,
      });
    }
    const worstRatio = samples.reduce(
      (worst, item) => (item.ratio > worst ? item.ratio : worst),
      0,
    );
    let recommendedSegmentSize = 5;
    let reason = '';
    if (cgroup.source === 'none') {
      recommendedSegmentSize = 3;
      reason = '未读到 cgroup 上限，按保守值 3 条一段';
    } else if (samples.length === 0) {
      recommendedSegmentSize = 3;
      reason = '尚无内存样本，先按 3 条一段试跑';
    } else if (worstRatio >= 0.9) {
      recommendedSegmentSize = 1;
      reason = `最近批次匿名内存峰值达上限 ${Math.round(worstRatio * 100)}%，按 1 条一段`;
    } else if (worstRatio >= 0.8) {
      recommendedSegmentSize = 3;
      reason = `最近批次匿名内存峰值达上限 ${Math.round(worstRatio * 100)}%，按 3 条一段`;
    } else {
      reason = `最近批次匿名内存峰值占上限 ${Math.round(worstRatio * 100)}%，可按 5 条一段`;
    }
    return {
      source: cgroup.source,
      limitMb: cgroup.limitMb,
      currentMb: cgroup.currentMb,
      anonMb: cgroup.anonMb,
      recommendedSegmentSize,
      reason,
      samples,
    };
  }

  async ensureEffectiveMode(): Promise<void> {
    await this.executor.ensureEffectiveMode();
  }

  async getOverview(env: string): Promise<TestOverviewResponse> {
    await this.ensureEffectiveMode();
    await this.reapInlineBatches();
    const environment = await this.environment.ensureBoot(env);
    const [
      [cases],
      [pending],
      [batches],
      [devBatches],
      active,
      latestBatch,
      worker,
      queued,
    ] = await Promise.all([
        this.db
          .select({ value: count() })
          .from(testCase)
          .where(eq(testCase.active, true)),
        this.db
          .select({ value: count() })
          .from(testCase)
          .where(
            and(eq(testCase.active, true), eq(testCase.status, 'pending')),
          ),
        this.db
          .select({ value: count() })
          .from(testBatch)
          .where(eq(testBatch.runType, 'official')),
        this.db
          .select({ value: count() })
          .from(testBatch)
          .where(eq(testBatch.runType, 'dev_test')),
        this.db
          .select()
          .from(testBatch)
          .where(inArray(testBatch.status, [...ACTIVE_STATUSES]))
          .orderBy(desc(testBatch.createdAt))
          .limit(1),
        this.db
          .select({ id: testBatch.id })
          .from(testBatch)
          .where(
            and(
              eq(testBatch.runType, 'official'),
              ne(testBatch.origin, 'row'),
            ),
          )
          .orderBy(desc(testBatch.createdAt))
          .limit(1),
        this.worker.getState(),
        this.worker.countQueued(),
      ]);
    return {
      env: environment.env,
      bootId: environment.bootId,
      caseCount: cases?.value ?? 0,
      pendingCount: pending?.value ?? 0,
      batchCount: batches?.value ?? 0,
      devBatchCount: devBatches?.value ?? 0,
      activeBatch: active[0] ? mapTestBatch(active[0]) : null,
      currentBatchId: latestBatch[0]?.id ?? null,
      executorMode: effectiveExecutorMode(),
      worker,
      queuedCount: queued,
    };
  }

  async listCases(
    query: {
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
      includeDev?: boolean;
    } = {},
  ): Promise<TestCaseListResponse> {
    const page = Math.max(1, query.page ?? 1);
    const pageSize = Math.min(Math.max(1, query.pageSize ?? 20), 200);
    const conditions = [];
    if (!query.includeInactive) conditions.push(eq(testCase.active, true));
    if (query.risk) conditions.push(eq(testCase.riskLevel, query.risk));
    if (query.evidence) conditions.push(eq(testCase.evidenceMode, query.evidence));
    if (query.access) conditions.push(eq(testCase.accessMode, query.access));
    if (query.module) conditions.push(eq(testCase.module, query.module));
    if (query.groupId) conditions.push(eq(testCase.groupId, query.groupId));
    if (query.ungrouped) conditions.push(isNull(testCase.groupId));
    if (query.status) conditions.push(eq(testCase.status, query.status));
    if (query.search?.trim()) {
      const keyword = query.search.trim();
      const pattern = `%${keyword}%`;
      const searchConditions = [
        ilike(testCase.content, pattern),
        ilike(testCase.note, pattern),
        ilike(testCase.historyResult, pattern),
      ];
      if (/^\d+$/.test(keyword)) {
        const seq = Number(keyword);
        if (Number.isSafeInteger(seq)) searchConditions.push(eq(testCase.seq, seq));
      }
      conditions.push(or(...searchConditions));
    }
    let batchId = query.batchId;
    if (!batchId && query.latestBatch) {
      const [latestBatch] = await this.db
        .select({ id: testBatch.id })
        .from(testBatch)
        .where(ne(testBatch.origin, 'row'))
        .orderBy(desc(testBatch.createdAt))
        .limit(1);
      batchId = latestBatch?.id;
    }
    let includeDev = query.includeDev === true;
    if (batchId && !includeDev) {
      const [batchType] = await this.db
        .select({ runType: testBatch.runType })
        .from(testBatch)
        .where(eq(testBatch.id, batchId))
        .limit(1);
      includeDev = batchType?.runType === 'dev_test';
    }
    let batchSeqs: number[] | null = null;
    if (batchId) {
      const [batchRow] = await this.db
        .select({ caseSeqs: testBatch.caseSeqs })
        .from(testBatch)
        .where(eq(testBatch.id, batchId))
        .limit(1);
      const seqs = batchRow?.caseSeqs;
      if (Array.isArray(seqs) && seqs.length > 0) {
        const validSeqs = seqs.filter((seq: number) => Number.isInteger(seq));
        if (validSeqs.length > 0) {
          batchSeqs = validSeqs;
          conditions.push(inArray(testCase.seq, validSeqs));
        }
      }
    }
    const scopedWhere = conditions.length > 0 ? and(...conditions) : undefined;
    const sortColumn =
      query.sort === 'riskLevel'
        ? testCase.riskLevel
        : query.sort === 'status'
          ? testCase.status
          : query.sort === 'updatedAt'
            ? testCase.updatedAt
            : testCase.seq;
    const lastRunAtSort = sql`(
      select max(${testRun.createdAt})
      from ${testRun}
      where ${testRun.seq} = ${testCase.seq}
    )`;
    const orderBy =
      query.sort === 'lastRunAt'
        ? query.order === 'asc'
          ? sql`${lastRunAtSort} asc nulls last, ${testCase.seq} asc`
          : sql`${lastRunAtSort} desc nulls last, ${testCase.seq} asc`
        : query.order === 'desc'
          ? desc(sortColumn)
          : asc(sortColumn);
    const [rows, totalRow] = await Promise.all([
      this.db
        .select({ row: testCase, groupName: testCaseGroup.name })
        .from(testCase)
        .leftJoin(testCaseGroup, eq(testCase.groupId, testCaseGroup.id))
        .where(scopedWhere)
        .orderBy(orderBy)
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      this.db.select({ value: count() }).from(testCase).where(scopedWhere),
    ]);
    let batchSummary: TestCaseListResponse['batchSummary'];
    if (batchSeqs && batchId) {
      const [summaryTotalRow, completedRows] = await Promise.all([
        this.db
          .select({ value: count() })
          .from(testCase)
          .where(
            and(
              eq(testCase.active, true),
              inArray(testCase.seq, batchSeqs),
            ),
          ),
        this.db
          .select({ seq: testRun.seq })
          .from(testRun)
          .where(
            and(
              eq(testRun.batchId, batchId),
              inArray(testRun.seq, batchSeqs),
              inArray(testRun.status, ['completed', 'failed']),
            ),
          )
          .groupBy(testRun.seq),
      ]);
      const summaryTotal = summaryTotalRow[0]?.value ?? 0;
      const completed = completedRows.length;
      batchSummary = {
        total: summaryTotal,
        completed,
        pending: Math.max(0, summaryTotal - completed),
      };
    }
    const pageSeqs = rows.map((item) => item.row.seq);
    const [runStats, latestRuns] = await Promise.all([
      pageSeqs.length === 0
        ? Promise.resolve(
            [] as { seq: number; runCount: number; lastRunAt: Date | null }[],
          )
        : this.db
            .select({
              seq: testRun.seq,
              runCount: count(),
              lastRunAt: max(testRun.createdAt),
            })
            .from(testRun)
            .where(inArray(testRun.seq, pageSeqs))
            .groupBy(testRun.seq),
      this.latestRuns(pageSeqs, includeDev),
    ]);
    const statsMap = new Map(
      runStats.map((item) => [item.seq, item]),
    );
    type LatestCaseRun = {
      finalVerdict: TestVerdict | null;
      finalSource: string;
      finalReason: string;
      autoVerdict: TestVerdict | null;
      autoRule: string;
      autoReason: string;
      manualReason: string;
    };
    const latestMap = new Map<number, LatestCaseRun>();
    for (const item of latestRuns) {
      if (latestMap.has(item.seq)) continue;
      latestMap.set(item.seq, {
        finalVerdict: isTestVerdict(item.finalVerdict)
          ? item.finalVerdict
          : isTestVerdict(item.autoVerdict)
            ? item.autoVerdict
            : null,
        finalSource: item.finalSource ?? '',
        finalReason: item.finalReason ?? '',
        autoVerdict: isTestVerdict(item.autoVerdict)
          ? item.autoVerdict
          : null,
        autoRule: item.autoRule ?? '',
        autoReason: item.autoReason ?? '',
        manualReason: item.manualReason ?? '',
      });
    }
    return {
      items: rows.map(({ row, groupName }) => {
        const stats = statsMap.get(row.seq);
        const latest = latestMap.get(row.seq);
        return mapTestCases(
          row,
          {
            runCount: stats?.runCount ?? 0,
            lastRunAt: stats?.lastRunAt ?? null,
            lastVerdict: latest?.finalVerdict ?? null,
            lastFinalSource:
              latest && isTestFinalSource(latest.finalSource)
                ? latest.finalSource
                : null,
            lastFinalReason: latest?.finalReason ?? '',
            lastAutoVerdict: latest?.autoVerdict ?? null,
            lastAutoRule: latest?.autoRule ?? '',
            lastAutoReason: latest?.autoReason ?? '',
            lastManualReason: latest?.manualReason ?? '',
          },
          groupName,
        );
      }),
      total: totalRow[0]?.value ?? 0,
      page,
      pageSize,
      batchId,
      batchSummary,
    };
  }

  async getCaseHistory(
    seq: number,
    page = 1,
    pageSize = 20,
  ): Promise<TestCaseHistoryResponse> {
    const [caseRow] = await this.db
      .select()
      .from(testCase)
      .where(eq(testCase.seq, seq))
      .limit(1);
    if (!caseRow) throw new NotFoundException('用例不存在');
    const safePage = Math.max(1, page);
    const safePageSize = Math.min(Math.max(1, pageSize), 50);
    const where = eq(testRun.seq, seq);
    const [totalRow, rows, runStats] = await Promise.all([
      this.db.select({ value: count() }).from(testRun).where(where),
      this.db
        .select({
          run: testRun,
          judgment: testJudgment,
          batch: testBatch,
        })
        .from(testRun)
        .leftJoin(testJudgment, eq(testRun.id, testJudgment.runId))
        .leftJoin(testBatch, eq(testRun.batchId, testBatch.id))
        .where(where)
        .orderBy(desc(testRun.createdAt))
        .limit(safePageSize)
        .offset((safePage - 1) * safePageSize),
      this.db
        .select({
          runCount: count(),
          lastRunAt: max(testRun.createdAt),
        })
        .from(testRun)
        .where(where),
    ]);
    const items: TestCaseHistoryItem[] = rows.map((row) => {
      const judgment = row.judgment
        ? mapTestJudgment(row.judgment, row.run.answer)
        : null;
      const batch = row.batch ? mapTestBatch(row.batch) : null;
      return {
        runId: row.run.id,
        batchId: row.run.batchId,
        seq: row.run.seq,
        status: row.run.status as TestCaseHistoryItem['status'],
        autoVerdict: judgment?.autoVerdict ?? 'not_judged',
        manualVerdict: judgment?.manualVerdict ?? null,
        finalVerdict: judgment?.finalVerdict ?? 'not_judged',
        answer: row.run.answer,
        answerMs: row.run.answerMs,
        error: row.run.error,
        evidenceMode: row.run.evidenceMode,
        batchStatus: batch?.status ?? 'failed',
        batchScope: batch?.scope ?? '',
        batchSafety: batch?.safety ?? 'readonly',
        createdAt: row.run.createdAt.toISOString(),
      };
    });
    const groupNames = await this.caseGroups.getNames(
      caseRow.groupId ? [caseRow.groupId] : [],
    );
    return {
      testCase: mapTestCases(
        caseRow,
        {
          runCount: runStats[0]?.runCount ?? 0,
          lastRunAt: runStats[0]?.lastRunAt ?? null,
          lastVerdict: items[0]?.finalVerdict ?? null,
        },
        caseRow.groupId ? groupNames.get(caseRow.groupId) ?? null : null,
      ),
      items,
      total: totalRow[0]?.value ?? 0,
      page: safePage,
      pageSize: safePageSize,
    };
  }

  async createCases(
    dto: CreateTestCasesRequest,
    userId: string,
    options: CreateCasesOptions = {},
  ): Promise<CreateTestCasesResponse> {
    const maxRow = await this.db
      .select({ value: max(testCase.seq) })
      .from(testCase);
    let nextSeq = (maxRow[0]?.value ?? 0) + 1;
    const requestedGroupIds = Array.from(
      new Set(
        dto.cases
          .map((item) => item.groupId)
          .filter((id): id is string => Boolean(id)),
      ),
    );
    const groupNames = await this.caseGroups.getNames(requestedGroupIds);
    const missingGroup = requestedGroupIds.find(
      (id) => !groupNames.has(id),
    );
    if (missingGroup) {
      throw new NotFoundException('用例批次不存在');
    }
    const created: TestCase[] = [];
    const now = new Date();
    const aiBudget = { used: 0 };
    const maxAi = dto.cases.length > 1 ? 10 : Number.MAX_SAFE_INTEGER;
    for (const item of dto.cases) {
      const content = item.content.trim();
      if (!content) continue;
      const access = await this.decideAccessMode(
        content,
        item.accessMode,
        aiBudget,
        maxAi,
      );
      const moduleDecision = await this.decideModule(
        content,
        item.module,
        item.capability ?? '',
        item.category ?? '',
        aiBudget,
        maxAi,
      );
      if (
        options.rejectUnclassified &&
        moduleDecision.module === 'unclassified'
      ) {
        throw new BadRequestException(
          '模块自动判断未能归类，请选择具体模块后保存',
        );
      }
      const explicitAccess =
        item.accessMode === 'readonly' || item.accessMode === 'write';
      const accessReason =
        options.accessReason && explicitAccess
          ? options.accessReason
          : access.reason;
      const riskLevel = isTestRiskLevel(item.riskLevel ?? 'Q')
        ? item.riskLevel ?? 'Q'
        : 'Q';
      const evidenceMode = ['none', 'half', 'full'].includes(
        item.evidenceMode ?? 'none',
      )
        ? item.evidenceMode ?? 'none'
        : 'none';
      const normalized = content.replace(/\s+/g, ' ');
      const fingerprint = createHash('sha256')
        .update(`local|${nextSeq}|${normalized}`)
        .digest('hex');
      const [row] = await this.db
        .insert(testCase)
        .values({
          seq: nextSeq,
          content,
          capability: item.capability ?? '',
          instrType: options.instrType ?? '手工新增',
          category: item.category ?? '',
          note: item.note ?? '',
          historyResult: '',
          attachment: '',
          riskLevel,
          evidenceMode,
          accessMode: access.accessMode,
          accessModeReason: accessReason,
          module: moduleDecision.module,
          moduleSource: moduleDecision.source,
          moduleReason: moduleDecision.reason,
          groupId: item.groupId ?? null,
          status: 'pending',
          source: options.source ?? 'local',
          fingerprint,
          prevFingerprint: '',
          firstSeen: now,
          lastSeen: now,
          active: true,
          createdBy: userId,
          updatedBy: userId,
        })
        .returning();
      created.push(
        mapTestCases(
          row,
          undefined,
          item.groupId ? groupNames.get(item.groupId) ?? null : null,
        ),
      );
      nextSeq += 1;
    }
    return { created, total: created.length };
  }

  async updateCase(
    seq: number,
    dto: UpdateTestCaseRequest,
    userId: string,
  ): Promise<TestCase> {
    const [existing] = await this.db
      .select()
      .from(testCase)
      .where(and(eq(testCase.seq, seq), eq(testCase.active, true)))
      .limit(1);
    if (!existing) throw new NotFoundException(`没有序号 ${seq} 的用例`);
    const nextGroupId =
      dto.groupId === undefined ? existing.groupId : dto.groupId;
    if (nextGroupId) await this.caseGroups.assertExists(nextGroupId);
    const content = (dto.content ?? existing.content).trim();
    if (!content) throw new BadRequestException('指令内容不能为空');
    const riskLevel = dto.riskLevel && isTestRiskLevel(dto.riskLevel)
      ? dto.riskLevel
      : existing.riskLevel;
    const evidenceMode = dto.evidenceMode
      && ['none', 'half', 'full'].includes(dto.evidenceMode)
      ? dto.evidenceMode
      : existing.evidenceMode;
    const attachment = dto.attachment === undefined
      ? existing.attachment
      : dto.attachment.trim();
    const currentAccessMode: TestCaseAccessMode =
      isTestCaseAccessMode(existing.accessMode)
        ? existing.accessMode
        : 'write';
    let accessMode = currentAccessMode;
    let accessModeReason = existing.accessModeReason;
    if (dto.accessMode === 'readonly' || dto.accessMode === 'write') {
      accessMode = dto.accessMode;
      accessModeReason = '人工指定';
    } else if (dto.accessMode === 'auto' || content !== existing.content) {
      const access = await this.decideAccessMode(
        content,
        'auto',
        { used: 0 },
        Number.MAX_SAFE_INTEGER,
      );
      accessMode = access.accessMode;
      accessModeReason = access.reason;
    }
    const currentModule: TestCaseModule = isTestCaseModule(existing.module)
      ? existing.module
      : 'unclassified';
    const currentModuleSource = isTestCaseModuleSource(existing.moduleSource)
      ? existing.moduleSource
      : 'default';
    let moduleValue = currentModule;
    let moduleSource: ModuleDecision['source'] = currentModuleSource;
    let moduleReason = existing.moduleReason;
    if (dto.module && isTestCaseModule(dto.module)) {
      moduleValue = dto.module;
      moduleSource = 'manual';
      moduleReason = '人工指定';
    } else if (
      dto.module === 'auto' ||
      (content !== existing.content && currentModuleSource !== 'manual')
    ) {
      const decision = await this.decideModule(
        content,
        'auto',
        existing.capability,
        existing.category,
        { used: 0 },
        Number.MAX_SAFE_INTEGER,
      );
      moduleValue = decision.module;
      moduleSource = decision.source;
      moduleReason = decision.reason;
    }
    const fingerprint = createHash('sha256')
      .update(`local|${seq}|${content.replace(/\s+/g, ' ')}|${attachment}`)
      .digest('hex');
    const [row] = await this.db
      .update(testCase)
      .set({
        content,
        riskLevel,
        evidenceMode,
        accessMode,
        accessModeReason,
        module: moduleValue,
        moduleSource,
        moduleReason,
        groupId: nextGroupId,
        attachment,
        status: 'pending',
        prevFingerprint: existing.fingerprint,
        fingerprint,
      })
      .where(eq(testCase.seq, seq))
      .returning();
    const groupNames = await this.caseGroups.getNames(
      nextGroupId ? [nextGroupId] : [],
    );
    return mapTestCases(
      row,
      undefined,
      nextGroupId ? groupNames.get(nextGroupId) ?? null : null,
    );
  }

  private async decideAccessMode(
    content: string,
    requested: TestCaseAccessMode | 'auto' | undefined,
    aiBudget: { used: number },
    maxAi: number,
  ): Promise<AccessModeDecision> {
    if (requested === 'readonly' || requested === 'write') {
      return { accessMode: requested, reason: '人工指定' };
    }
    const rule = judgeAccessModeByRule(content);
    if (rule) return rule;
    if (aiBudget.used >= maxAi) {
      return {
        accessMode: 'write',
        reason: '规则未命中且大模型额度已用完，按写入归类',
      };
    }
    aiBudget.used += 1;
    return this.classifier.resolve(content, true);
  }

  private async decideModule(
    content: string,
    requested: TestCaseModule | 'auto' | undefined,
    capability: string,
    category: string,
    aiBudget: { used: number },
    maxAi: number,
  ): Promise<ModuleDecision> {
    if (requested && isTestCaseModule(requested)) {
      return { module: requested, source: 'manual', reason: '人工指定' };
    }
    const rule = judgeTestCaseModuleByRule(content);
    if (rule) {
      return { module: rule.module, source: rule.source, reason: rule.reason };
    }
    if (aiBudget.used >= maxAi) {
      return {
        module: 'unclassified',
        source: 'default',
        reason: '规则未命中且大模型额度已用完，保留待归类',
      };
    }
    aiBudget.used += 1;
    return this.classifier.resolveModule(content, capability, category);
  }

  async backfillModules(
    userId: string,
    seqs?: number[],
    aiLimit = 5,
  ): Promise<{
    scanned: number;
    rule: number;
    ai: number;
    unclassified: number;
    skipped: number;
    aiPending: number;
  }> {
    const conditions = [eq(testCase.active, true)];
    if (seqs && seqs.length > 0) {
      conditions.push(inArray(testCase.seq, seqs));
    }
    const rows = await this.db
      .select()
      .from(testCase)
      .where(and(...conditions))
      .orderBy(asc(testCase.seq));
    let ruleCount = 0;
    let aiCount = 0;
    let unclassifiedCount = 0;
    let skipped = 0;
    let aiPending = 0;
    let aiUsed = 0;
    for (const row of rows) {
      if (row.moduleSource === 'manual' || row.moduleSource === 'ai') {
        skipped += 1;
        continue;
      }
      const rule = judgeTestCaseModuleByRule(row.content);
      let decision: ModuleDecision;
      if (rule) {
        decision = {
          module: rule.module,
          source: rule.source,
          reason: rule.reason,
        };
        ruleCount += 1;
      } else if (aiUsed < aiLimit) {
        decision = await this.classifier.resolveModule(
          row.content,
          row.capability,
          row.category,
        );
        aiUsed += 1;
        if (decision.source === 'ai') aiCount += 1;
      } else {
        aiPending += 1;
        continue;
      }
      if (decision.module === 'unclassified') unclassifiedCount += 1;
      await this.db
        .update(testCase)
        .set({
          module: decision.module,
          moduleSource: decision.source,
          moduleReason: decision.reason,
          updatedAt: new Date(),
          updatedBy: userId,
        })
        .where(eq(testCase.seq, row.seq));
    }
    return {
      scanned: rows.length,
      rule: ruleCount,
      ai: aiCount,
      unclassified: unclassifiedCount,
      skipped,
      aiPending,
    };
  }

  async importDataset(
    dto: ImportTestCasesDatasetRequest,
    userId: string,
  ): Promise<ImportTestCasesDatasetResponse> {
    const active = await this.findActiveBatch();
    if (active) {
      throw new ConflictException('批次执行中不能导入用例集，先停止或等它结束');
    }
    const { cases, warnings } = parseDatasetText(dto.format, dto.content);
    if (cases.length === 0) {
      throw new BadRequestException(
        warnings[0] || '未解析到任何有效用例，请检查文件格式',
      );
    }

    const existing = await this.db.select().from(testCase);
    const existingBySeq = new Map(existing.map((row) => [row.seq, row]));
    let nextSeq =
      existing.reduce((acc, row) => Math.max(acc, row.seq), 0) + 1;

    let added = 0;
    let updated = 0;
    let skipped = 0;
    const now = new Date();

    for (const item of cases) {
      const seq = item.seq ?? nextSeq++;
      if (seq >= nextSeq) nextSeq = seq + 1;
      const before = existingBySeq.get(seq);
      const fingerprint = computeCaseFingerprint(seq, item.content);

      if (before && before.fingerprint === fingerprint &&
        JSON.stringify(before.factSpec ?? {}) === JSON.stringify(item.factSpec ?? {}) &&
        JSON.stringify(before.writeSpec ?? {}) === JSON.stringify(item.writeSpec ?? {}) &&
        before.riskLevel === item.riskLevel &&
        before.evidenceMode === item.evidenceMode &&
        before.accessMode === item.accessMode
      ) {
        skipped += 1;
        continue;
      }

      await this.db
        .insert(testCase)
        .values({
          seq,
          content: item.content,
          capability: item.capability,
          instrType: item.instrType,
          category: item.category,
          riskLevel: item.riskLevel,
          evidenceMode: item.evidenceMode,
          accessMode: item.accessMode,
          accessModeReason: `数据集导入（${dto.format}）`,
          module: item.module,
          moduleSource: item.module === 'unclassified' ? 'default' : 'rule',
          moduleReason: `数据集导入（${dto.format}）`,
          note: item.note,
          historyResult: before?.historyResult ?? '',
          attachment: before?.attachment ?? '',
          status: before?.status ?? 'pending',
          source: `import_${dto.format}`,
          fingerprint,
          prevFingerprint: before?.fingerprint ?? '',
          firstSeen: before?.firstSeen ?? now,
          lastSeen: now,
          active: true,
          writeSpec: item.writeSpec,
          factSpec: item.factSpec,
        })
        .onConflictDoUpdate({
          target: testCase.seq,
          set: {
            content: item.content,
            capability: item.capability,
            instrType: item.instrType,
            category: item.category,
            riskLevel: item.riskLevel,
            evidenceMode: item.evidenceMode,
            accessMode: item.accessMode,
            accessModeReason: `数据集导入（${dto.format}）`,
            module: item.module,
            note: item.note,
            source: `import_${dto.format}`,
            prevFingerprint: before?.fingerprint ?? '',
            fingerprint,
            lastSeen: now,
            active: true,
            writeSpec: item.writeSpec,
            factSpec: item.factSpec,
            updatedAt: now,
            updatedBy: userId,
          },
        });

      if (before) updated += 1;
      else added += 1;
    }

    const fingerprintHead = createHash('sha256')
      .update(cases.map((c) => `${c.seq ?? ''}:${c.content}`).join('\n'))
      .digest('hex');

    await this.db.insert(testSyncRun).values({
      source: `dataset:${dto.format}`,
      fingerprintHead,
      startedAt: now,
      finishedAt: new Date(),
      total: cases.length,
      added,
      changed: updated,
      removed: 0,
      unchanged: skipped,
      status: 'completed',
      error: '',
      createdBy: userId,
      updatedBy: userId,
    });

    return {
      format: dto.format,
      total: cases.length,
      added,
      updated,
      skipped,
      warnings,
    };
  }

  async exportDataset(
    format: TestCaseDatasetFormat,
  ): Promise<ExportTestCasesDatasetResponse> {
    const rows = await this.db
      .select()
      .from(testCase)
      .where(eq(testCase.active, true))
      .orderBy(asc(testCase.seq));

    const content = serializeDataset(
      format,
      rows.map((row) => ({
        seq: row.seq,
        content: row.content,
        capability: row.capability,
        instrType: row.instrType,
        category: row.category,
        riskLevel: (row.riskLevel as 'Q' | 'B' | 'A' | 'A1' | 'A2' | 'A3' | 'A4') ?? 'Q',
        evidenceMode:
          row.evidenceMode === 'half' || row.evidenceMode === 'full'
            ? row.evidenceMode
            : 'none',
        accessMode: row.accessMode === 'write' ? 'write' : 'readonly',
        module: row.module,
        note: row.note,
        writeSpec: (row.writeSpec as Record<string, unknown>) ?? {},
        factSpec: (row.factSpec as Record<string, unknown>) ?? {},
      })),
    );

    return {
      format,
      filename: `agent-eval-cases.${format}`,
      count: rows.length,
      content,
    };
  }

  async syncCases(userId: string): Promise<SyncTestCasesResponse> {
    const active = await this.findActiveBatch();
    if (active) {
      throw new ConflictException('批次执行中不能重置用例库，先停止或等它结束');
    }
    const startedAt = new Date();
    this.python.prepareRuntime(true);
    const cases = await this.python.dumpCases();
    const existing = await this.db.select().from(testCase);
    const existingBySeq = new Map(existing.map((row) => [row.seq, row]));
    const present = new Set<number>();
    let added = 0;
    let changed = 0;
    let unchanged = 0;
    for (const item of cases) {
      present.add(Number(item.seq));
      const before = existingBySeq.get(Number(item.seq));
      if (!before) added += 1;
      else if (before.fingerprint !== (item.fingerprint ?? '')) changed += 1;
      else unchanged += 1;
    }
    if (cases.length > 0) {
      const values = cases.map((item) =>
        this.buildSyncCaseValues(
          item,
          existingBySeq.get(Number(item.seq)),
          userId,
        ),
      );
      await this.db
        .insert(testCase)
        .values(values)
        .onConflictDoUpdate({
          target: testCase.seq,
          set: {
            content: sql.raw('excluded."content"'),
            capability: sql.raw('excluded."capability"'),
            instrType: sql.raw('excluded."instr_type"'),
            category: sql.raw('excluded."category"'),
            note: sql.raw('excluded."note"'),
            historyResult: sql.raw('excluded."history_result"'),
            attachment: sql.raw('excluded."attachment"'),
            riskLevel: sql.raw('excluded."risk_level"'),
            evidenceMode: sql.raw('excluded."evidence_mode"'),
            accessMode: sql.raw('excluded."access_mode"'),
            accessModeReason: sql.raw('excluded."access_mode_reason"'),
            module: sql.raw('excluded."module"'),
            moduleSource: sql.raw('excluded."module_source"'),
            moduleReason: sql.raw('excluded."module_reason"'),
            status: sql.raw('excluded."status"'),
            source: sql.raw('excluded."source"'),
            fingerprint: sql.raw('excluded."fingerprint"'),
            prevFingerprint: sql.raw('excluded."prev_fingerprint"'),
            firstSeen: sql.raw('excluded."first_seen"'),
            lastSeen: sql.raw('excluded."last_seen"'),
            active: sql.raw('excluded."active"'),
            updatedAt: new Date(),
            updatedBy: userId,
          },
        });
    }
    let removed = 0;
    for (const row of existing) {
      if (row.active && !present.has(row.seq)) {
        await this.db
          .update(testCase)
          .set({ active: false, updatedAt: new Date(), updatedBy: userId })
          .where(eq(testCase.seq, row.seq));
        removed += 1;
      }
    }
    const finishedAt = new Date();
    const fingerprintHead = createHash('sha256')
      .update(cases.map((item) => item.fingerprint ?? '').join('|'))
      .digest('hex');
    const [syncRow] = await this.db
      .insert(testSyncRun)
      .values({
        source: this.python.prepareRuntime(false).sourceDb,
        status: 'completed',
        total: cases.length,
        added,
        changed,
        removed,
        unchanged,
        fingerprintHead,
        error: '',
        startedAt,
        finishedAt,
        createdBy: userId,
        updatedBy: userId,
      })
      .returning();
    const syncRun: TestSyncRun = {
      id: syncRow.id,
      source: syncRow.source,
      status: syncRow.status,
      total: syncRow.total,
      added: syncRow.added,
      changed: syncRow.changed,
      removed: syncRow.removed,
      unchanged: syncRow.unchanged,
      fingerprintHead: syncRow.fingerprintHead,
      error: syncRow.error,
      startedAt: syncRow.startedAt.toISOString(),
      finishedAt: syncRow.finishedAt?.toISOString() ?? null,
    };
    return {
      imported: cases.length,
      total: cases.length,
      source: syncRun.source,
      added,
      changed,
      removed,
      unchanged,
      syncRun,
    };
  }

  private batchModelLabelExpr = sql<string>`coalesce(
    ${testBatch.modelMeta}->>'actualModelLabel',
    ${testBatch.modelMeta}->>'targetModel'
  )`;

  private async listBatchModelOptions(includeDev: boolean): Promise<string[]> {
    const rows = await this.db
      .selectDistinct({
        model: sql<string>`${testBatch.modelMeta}->>'actualModelLabel'`,
      })
      .from(testBatch)
      .where(includeDev ? undefined : eq(testBatch.runType, 'official'));
    return rows
      .map((row) => (row.model ?? '').trim())
      .filter(Boolean)
      .sort((left, right) => left.localeCompare(right, 'zh-CN'));
  }

  async listBatches(
    limit: number,
    includeDev = false,
    model = '',
  ): Promise<TestBatchListResponse> {
    const modelLabel = model.trim();
    const conditions = [
      ...(includeDev ? [] : [eq(testBatch.runType, 'official')]),
      ...(modelLabel ? [eq(this.batchModelLabelExpr, modelLabel)] : []),
    ];
    const rows = await this.db
      .select()
      .from(testBatch)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(desc(testBatch.createdAt))
      .limit(limit);
    const items = rows.map(mapTestBatch);
    const labels = await this.batchLabels.labelsFor(
      items.map((item) => item.id),
    );
    return {
      items: items.map((item) => ({
        ...item,
        batchLabel: labels.get(item.id),
      })),
      modelOptions: await this.listBatchModelOptions(includeDev),
    };
  }

  async updateBatchRunType(
    id: string,
    runType: 'official' | 'dev_test',
    userId: string,
  ): Promise<{ batch: TestBatch }> {
    const row = await this.findBatchRow(id);
    if (!row) throw new NotFoundException('批次不存在');
    if (row.archivedAt) {
      throw new ConflictException('批次已归档，禁止修改批次类型');
    }
    if (!['completed', 'failed', 'stopped', 'interrupted'].includes(row.status)) {
      throw new BadRequestException('运行中的批次不能修改批次类型');
    }
    if (row.runType !== runType) {
      await this.db
        .update(testBatch)
        .set({ runType, updatedAt: new Date(), updatedBy: userId })
        .where(eq(testBatch.id, id));
    }
    return { batch: await this.getBatch(id) };
  }

  async getBatch(id: string): Promise<TestBatch> {
    const [row] = await this.db
      .select()
      .from(testBatch)
      .where(eq(testBatch.id, id))
      .limit(1);
    if (!row) {
      throw new NotFoundException('批次不存在');
    }
    const batch = mapTestBatch(row);
    const labels = await this.batchLabels.labelsFor([id]);
    return { ...batch, batchLabel: labels.get(id) };
  }

  async getBatchDetail(id: string): Promise<TestBatchDetailResponse> {
    const batch = await this.getBatch(id);
    const rows = await this.db
      .select({
        run: testRun,
        content: testCase.content,
        module: testCase.module,
        accessMode: testCase.accessMode,
        judgment: testJudgment,
      })
      .from(testRun)
      .leftJoin(testCase, eq(testRun.seq, testCase.seq))
      .leftJoin(testJudgment, eq(testRun.id, testJudgment.runId))
      .where(eq(testRun.batchId, id))
      .orderBy(testRun.seq);
    const counts = await this.artifactCounts(rows.map((row) => row.run.id));
    const readbackRows = await this.db
      .select()
      .from(testReadback)
      .where(eq(testReadback.batchId, id))
      .orderBy(asc(testReadback.seq), asc(testReadback.phase));
    const consistencyBySeq = new Map<number, string>();
    for (const item of readbackRows) {
      if (item.phase === 'after' || !consistencyBySeq.has(item.seq)) {
        consistencyBySeq.set(item.seq, item.consistency);
      }
    }
    const pipelineInputs = rows.map((row) => {
      const efficiency = evaluateEfficiency({
        seq: row.run.seq,
        durationMs: row.run.durationMs,
        answer: row.run.answer,
        question: row.content ?? '',
        caseMeta: {
          module: row.module ?? '',
          accessMode: row.accessMode ?? '',
        },
        trace: readMetricsTrace(row.run.metrics),
      });
      return {
        seq: row.run.seq,
        answer: row.run.answer,
        durationMs: row.run.durationMs,
        question: row.content ?? '',
        caseMeta: {
          module: row.module ?? '',
          accessMode: row.accessMode ?? '',
        },
        efficiency,
        trace: normalizeTrace(readMetricsTrace(row.run.metrics)),
        diagnostics: diagnosticsFromAiDetail(
          row.judgment?.aiDetail,
          row.judgment?.aiVerdict ?? undefined,
        ) ?? null,
      };
    });
    const efficiencies = pipelineInputs.map((item) => item.efficiency);
    return {
      batch,
      runs: rows.map((row) =>
        mapTestRunSummary(
          row.run,
          row.content ?? '',
          row.judgment ? mapTestJudgment(row.judgment, row.run.answer) : null,
          counts.get(row.run.id) ?? 0,
          consistencyBySeq.get(row.run.seq) ?? 'none',
        ),
      ),
      readbacks: readbackRows.map(mapTestReadback),
      qualityDiagnostics: buildAiReviewQualityDiagnostics(
        rows.map((row) => ({
          seq: row.run.seq,
          diagnostics: diagnosticsFromAiDetail(
            row.judgment?.aiDetail,
            row.judgment?.aiVerdict ?? undefined,
          ),
        })),
      ),
      efficiency: summarizeEfficiency(efficiencies),
      efficiencyIssues: aggregateEfficiencyIssues(efficiencies),
      pipelineHealth: aggregateBatchPipelineHealth(pipelineInputs),
    };
  }

  async reviewRun(
    id: string,
    userId: string,
    dto: ReviewTestRunRequest,
  ): Promise<ReviewTestRunResponse> {
    const [row] = await this.db
      .select()
      .from(testRun)
      .where(eq(testRun.id, id))
      .limit(1);
    if (!row) {
      throw new NotFoundException('运行记录不存在');
    }
    if (!['completed', 'failed'].includes(row.status)) {
      throw new BadRequestException('只有已完成或失败的运行可以人工改判');
    }
    const [existingJudgment] = await this.db
      .select({ factCheck: testJudgment.factCheck })
      .from(testJudgment)
      .where(eq(testJudgment.runId, row.id))
      .limit(1);
    const fact = existingJudgment?.factCheck;
    if (
      typeof fact === 'object' &&
      fact !== null &&
      !Array.isArray(fact) &&
      (fact as Record<string, unknown>).status === 'mismatch'
    ) {
      throw new BadRequestException(
        '事实冲突为硬失败，AI、规则与普通人工改判均不可放行',
      );
    }
    const manual = dto.verdict !== 'auto';
    if (manual && !isTestManualVerdict(dto.verdict)) {
      throw new BadRequestException('人工判定值不合法');
    }
    const now = new Date();
    const manualVerdict = manual ? dto.verdict : null;
    const manualReason = manual
      ? this.python.redact((dto.reason ?? '').trim())
      : null;
    const [saved] = await this.db
      .insert(testJudgment)
      .values({
        runId: row.id,
        seq: row.seq,
        autoVerdict: 'not_judged',
        autoLayer: 'manual',
        autoRule: 'manual',
        autoReason: '',
        autoRuleVersion: JUDGE_RULE_VERSION,
        judgedAt: null,
        finalVerdict: manualVerdict ?? 'not_judged',
        finalSource: manualVerdict ? 'manual' : 'none',
        finalReason: manualReason ?? '',
        manualVerdict,
        manualReason,
        manualBy: manual ? userId : null,
        manualAt: manual ? now : null,
        createdBy: userId,
        updatedBy: userId,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: testJudgment.runId,
        set: {
          manualVerdict,
          manualReason,
          manualBy: manual ? userId : null,
          manualAt: manual ? now : null,
          updatedBy: userId,
          updatedAt: now,
        },
      })
      .returning();
    if (!saved) {
      throw new NotFoundException('判定记录不存在');
    }
    const finalPatch = buildFinalPatch(saved);
    const [updated] = await this.db
      .update(testJudgment)
      .set({ ...finalPatch, updatedBy: userId, updatedAt: now })
      .where(eq(testJudgment.runId, row.id))
      .returning();
    if (!updated) {
      throw new NotFoundException('判定记录不存在');
    }
    return { judgment: mapTestJudgment(updated, row.answer) };
  }

  async compareBatches(
    leftId: string,
    rightId: string,
    includeDev = false,
  ): Promise<TestBatchCompareResponse> {
    if (leftId === rightId) {
      throw new BadRequestException('请选择两个不同的批次进行对比');
    }
    const [leftDetail, rightDetail] = await Promise.all([
      this.getBatchDetail(leftId),
      this.getBatchDetail(rightId),
    ]);
    if (
      !includeDev &&
      (leftDetail.batch.runType === 'dev_test' ||
        rightDetail.batch.runType === 'dev_test')
    ) {
      throw new BadRequestException(
        '自测批次需开启“包含自测批次”后再对比',
      );
    }
    const leftBySeq = new Map<number, TestRunSummary>(
      leftDetail.runs.map((run) => [run.seq, run]),
    );
    const rightBySeq = new Map<number, TestRunSummary>(
      rightDetail.runs.map((run) => [run.seq, run]),
    );
    const seqs = Array.from(
      new Set([...leftBySeq.keys(), ...rightBySeq.keys()]),
    ).sort((left, right) => left - right);
    const toSide = (run: TestRunSummary | undefined): TestCompareSide | null => {
      if (!run) return null;
      return {
        runId: run.id,
        status: run.status,
        autoVerdict: run.judgment?.autoVerdict ?? 'not_judged',
        manualVerdict: run.judgment?.manualVerdict ?? null,
        finalVerdict: run.judgment?.finalVerdict ?? 'not_judged',
        answer: run.answer,
        answerMs: run.answerMs,
        error: run.error,
        artifactCount: run.artifactCount,
      };
    };
    return {
      left: leftDetail.batch,
      right: rightDetail.batch,
      efficiency: buildEfficiencyComparison(
        leftDetail.efficiency ?? null,
        rightDetail.efficiency ?? null,
      ),
      rows: seqs.map((seq) => {
        const left = leftBySeq.get(seq);
        const right = rightBySeq.get(seq);
        return {
          seq,
          content: left?.content || right?.content || '',
          left: toSide(left),
          right: toSide(right),
        };
      }),
    };
  }

  async listSyncRuns(limit = 20): Promise<TestSyncRun[]> {
    const rows = await this.db
      .select()
      .from(testSyncRun)
      .orderBy(desc(testSyncRun.startedAt))
      .limit(Math.min(Math.max(1, limit), 100));
    return rows.map((row) => ({
      id: row.id,
      source: row.source,
      status: row.status,
      total: row.total,
      added: row.added,
      changed: row.changed,
      removed: row.removed,
      unchanged: row.unchanged,
      fingerprintHead: row.fingerprintHead,
      error: row.error,
      startedAt: row.startedAt.toISOString(),
      finishedAt: row.finishedAt?.toISOString() ?? null,
    }));
  }

  async compareCsv(
    leftId: string,
    rightId: string,
    includeDev = false,
  ): Promise<{ fileName: string; content: string }> {
    const compare = await this.compareBatches(leftId, rightId, includeDev);
    const header = [
      'seq',
      '用例',
      '左侧批次',
      '左侧状态',
      '左侧判定',
      '右侧批次',
      '右侧状态',
      '右侧判定',
      '左侧回答',
      '右侧回答',
    ];
    const escape = (value: unknown): string =>
      `"${String(value ?? '').replace(/"/g, '""')}"`;
    const rows = compare.rows.map((row) =>
      [
        row.seq,
        row.content,
        compare.left.id,
        row.left?.status ?? '',
        row.left?.finalVerdict ?? '',
        compare.right.id,
        row.right?.status ?? '',
        row.right?.finalVerdict ?? '',
        row.left?.answer ?? '',
        row.right?.answer ?? '',
      ]
        .map(escape)
        .join(','),
    );
    return {
      fileName: `compare_${compare.left.id.slice(0, 8)}_${compare.right.id.slice(0, 8)}.csv`,
      content: `\uFEFF${header.join(',')}\n${rows.join('\n')}`,
    };
  }

  async getRun(id: string): Promise<TestRunDetail> {
    const [row] = await this.db
      .select({
        run: testRun,
        content: testCase.content,
        module: testCase.module,
        accessMode: testCase.accessMode,
        judgment: testJudgment,
      })
      .from(testRun)
      .leftJoin(testCase, eq(testRun.seq, testCase.seq))
      .leftJoin(testJudgment, eq(testRun.id, testJudgment.runId))
      .where(eq(testRun.id, id))
      .limit(1);
    if (!row) {
      throw new NotFoundException('运行记录不存在');
    }
    const [artifacts, readbacks, aiReviewRows, insightRows] = await Promise.all([
      this.db.select().from(testArtifact).where(eq(testArtifact.runId, id)),
      this.db
        .select()
        .from(testReadback)
        .where(
          and(
            eq(testReadback.batchId, row.run.batchId),
            eq(testReadback.seq, row.run.seq),
          ),
        )
        .orderBy(asc(testReadback.phase)),
      this.db
        .select()
        .from(testAiReviewLog)
        .where(eq(testAiReviewLog.runId, id))
        .orderBy(desc(testAiReviewLog.createdAt))
        .limit(5),
      this.db
        .select()
        .from(testRunInsight)
        .where(eq(testRunInsight.runId, id))
        .limit(1),
    ]);
    const judgment = row.judgment
      ? mapTestJudgment(row.judgment, row.run.answer)
      : null;
    const summary = mapTestRunSummary(
      row.run,
      row.content ?? '',
      judgment
        ? {
            ...judgment,
            aiReviewHistory: aiReviewRows.map(mapTestAiReviewLog),
          }
        : null,
      artifacts.length,
      (readbacks.find((item) => item.phase === 'after') ?? readbacks[0])
        ?.consistency ?? 'none',
    );
    const rawMetrics: TestRunDetail['metrics'] =
      typeof row.run.metrics === 'object' && row.run.metrics !== null
        ? (row.run.metrics as TestRunDetail['metrics'])
        : {};
    const efficiency = evaluateEfficiency({
      seq: row.run.seq,
      durationMs: row.run.durationMs,
      answer: row.run.answer,
      question: row.content ?? '',
      caseMeta: {
        module: row.module ?? '',
        accessMode: row.accessMode ?? '',
      },
      trace: readMetricsTrace(row.run.metrics),
    });
    const trace = normalizeTrace(rawMetrics.trace);
    const diagnostics = diagnosticsFromAiDetail(
      row.judgment?.aiDetail,
      row.judgment?.aiVerdict ?? undefined,
    );
    return {
      ...summary,
      efficiency,
      efficiencyIssues: deriveEfficiencyIssues(efficiency),
      pipelineHealth: deriveRunPipelineHealth({
        seq: row.run.seq,
        answer: row.run.answer,
        durationMs: row.run.durationMs,
        question: row.content ?? '',
        caseMeta: {
          module: row.module ?? '',
          accessMode: row.accessMode ?? '',
        },
        efficiency,
        trace,
        diagnostics: diagnostics ?? null,
      }),
      shots: Array.isArray(row.run.shots)
        ? row.run.shots.filter((item): item is string => typeof item === 'string')
        : [],
      metrics: { ...rawMetrics, trace },
      artifacts: artifacts.map((item) => ({
        ...mapTestArtifact(item),
        runId: item.runId,
        createdAt: item.createdAt.toISOString(),
      })),
      readbacks: readbacks.map((item) => ({
        id: item.id,
        batchId: item.batchId,
        seq: item.seq,
        phase: item.phase,
        target: item.target,
        consistency: item.consistency,
        reason: item.reason,
        answer: item.answer,
        shots: Array.isArray(item.shots)
          ? item.shots.filter((shot): shot is string => typeof shot === 'string')
          : [],
        source: item.source,
        capturedAt: item.capturedAt.toISOString(),
        telemetry: parseTelemetrySnapshot(item.telemetry),
        factCheck: parseFactCheck(item.factCheck),
      })),
      insight: insightRows[0] ? mapTestRunInsight(insightRows[0]) : null,
    };
  }

  private ensureLoginConfigured(): void {
    const site = this.settings.getRuntimeSite();
    if (!site.loginUser.trim() || !site.loginPass) {
      throw new BadRequestException(
        '请先在「设置」页添加站点账号和密码，再开始执行',
      );
    }
  }

  private async ensureWorkerAvailable(): Promise<void> {
    await this.ensureEffectiveMode();
    if (!isWorkerMode()) return;
    const worker = await this.worker.getState();
    if (!worker || worker.status === 'offline') {
      throw new BadRequestException(
        'Worker 不在线，请先在办公电脑启动 Worker，再发起执行',
      );
    }
  }

  async previewBatch(
    dto: StartTestBatchRequest,
  ): Promise<PreviewTestBatchResponse> {
    await this.settings.ensureLoaded();
    await this.ensureEffectiveMode();
    const scope = dto.scope ?? (dto.caseSeqs ? 'custom' : 'pending');
    const safety = dto.safety ?? 'readonly';
    const limit = scope === 'module' && !(dto.limit && dto.limit > 0)
      ? 500
      : Math.min(Math.max(1, dto.limit ?? 5), 500);
    const cases = await this.selectBatchCases(
      dto.caseSeqs,
      scope,
      limit,
      safety === 'controlled' && dto.confirmedA === true,
      dto.modules,
      dto.groupId,
    );
    const aLevelCount = cases.filter((item) => isTestALevel(item.riskLevel)).length;
    const workerMode = isWorkerMode();
    const worker = workerMode ? await this.worker.getState() : null;
    const blockers = this.evaluateBatchGate({
      cases,
      safety,
      confirmedA: dto.confirmedA === true,
      site: this.settings.getRuntimeSite(),
      workerOffline: workerMode && (!worker || worker.status === 'offline'),
    });
    blockers.push(...this.writeService.validateCases(cases));
    return {
      total: cases.length,
      aLevelCount,
      hasA: aLevelCount > 0,
      safety,
      canStart: blockers.length === 0,
      blockers,
      caseSeqs: cases.map((item) => item.seq),
    };
  }

  private evaluateBatchGate(input: {
    cases: { riskLevel: string }[];
    safety: string;
    confirmedA: boolean;
    site: { loginUser: string; loginPass: string };
    workerOffline: boolean;
  }): string[] {
    const aLevelCount = input.cases.filter((item) =>
      isTestALevel(item.riskLevel),
    ).length;
    const blockers: string[] = [];
    if (input.cases.length === 0) {
      blockers.push('当前范围内没有可执行用例');
    }
    if (aLevelCount > 0 && input.safety !== 'controlled') {
      blockers.push('范围含 A 级用例，必须选择“含 A 级操作”');
    }
    if (aLevelCount > 0 && !input.confirmedA) {
      blockers.push('A 级操作需要显式确认');
    }
    if (!input.site.loginUser.trim() || !input.site.loginPass) {
      blockers.push('请先在设置页添加站点账号和密码');
    }
    if (input.workerOffline) {
      blockers.push('Worker 不在线，请先在办公电脑启动 Worker');
    }
    return blockers;
  }

  async startBatch(
    dto: StartTestBatchRequest,
    userId: string,
    env: string,
    planMeta?: { planId: string; segmentIndex: number },
    queueOptions?: StartBatchQueueOptions,
  ): Promise<{ batchId: string }> {
    await this.settings.ensureLoaded();
    this.ensureLoginConfigured();
    await this.ensureWorkerAvailable();
    await this.reapInlineBatches();
    const workerMode = isWorkerMode();
    if (!queueOptions?.queueOnly) {
      const active = workerMode
        ? await this.findRunningBatch()
        : await this.findActiveBatch();
      if (active) {
        throw new ConflictException('同一站点已有执行 job，等它结束再发起');
      }
    }
    const scope = dto.scope ?? (dto.caseSeqs ? 'custom' : 'pending');
    const safety = dto.safety ?? 'readonly';
    const limit = scope === 'module' && !(dto.limit && dto.limit > 0)
      ? 500
      : Math.min(Math.max(1, dto.limit ?? 5), 500);
    const cases = await this.selectBatchCases(
      dto.caseSeqs,
      scope,
      limit,
      safety === 'controlled' && dto.confirmedA === true,
      dto.modules,
      dto.groupId,
    );
    const hasA = cases.some((item) => isTestALevel(item.riskLevel));
    const gateBlockers = this.evaluateBatchGate({
      cases,
      safety,
      confirmedA: dto.confirmedA === true,
      site: this.settings.getRuntimeSite(),
      workerOffline: false,
    });
    gateBlockers.push(...this.writeService.validateCases(cases));
    if (gateBlockers.length > 0) {
      throw new BadRequestException(gateBlockers[0]);
    }
    const isWriteBatch = this.writeService.isWriteBatch(cases);
    let writeBaseline: TestWriteBaseline | null = null;
    if (isWriteBatch) {
      const firstWrite = cases.find((item) => item.writeSpec);
      const preflight = await this.writeService.preflight({
        sn: firstWrite?.writeSpec?.sn ?? '',
        bright: firstWrite?.writeSpec?.brightness ?? 0,
      });
      if (!preflight.canStart) {
        throw new BadRequestException(preflight.blockers[0] ?? '受控写预检未通过');
      }
      writeBaseline = preflight.baseline;
    }
    const batchGroupId = this.resolveBatchGroupId(
      cases,
      scope,
      dto.groupId,
    );

    const targetModel = (dto.targetModel ?? '').trim();
    if (targetModel.length > 128 || /[\r\n]/.test(targetModel)) {
      throw new BadRequestException('目标模型名称不合法（最多 128 字符且不能换行）');
    }
    if (
      dto.targetReasoningEffort &&
      !isTestReasoningEffort(dto.targetReasoningEffort)
    ) {
      throw new BadRequestException('推理强度取值不合法');
    }
    const modelMeta = targetModel ||
      dto.targetReasoningEffort ||
      queueOptions?.benchmarkMeta
      ? {
          ...(targetModel
            ? { targetModel, targetModelId: targetModel }
            : {}),
          ...(dto.targetReasoningEffort
            ? { targetReasoningEffort: dto.targetReasoningEffort }
            : {}),
          ...(queueOptions?.benchmarkMeta ?? {}),
        }
      : null;

    const environment = await this.environment.ensureBoot(env);
    const runType = isWriteBatch || dto.origin === 'row'
      ? 'dev_test'
      : dto.runType ?? 'official';
    const batchId = randomUUID();
    const now = new Date();
    const batchValues = {
      id: batchId,
      runType,
      siteKey: 'default',
      scope,
      safety,
      status: 'queued' as const,
      caseSeqs: cases.map((item) => item.seq),
      total: cases.length,
      env: environment.env,
      bootId: environment.bootId,
      attempt: 0,
      aConfirmed: hasA && dto.confirmedA === true,
      aConfirmedBy: hasA && dto.confirmedA === true ? userId : null,
      aConfirmedAt: hasA && dto.confirmedA === true ? now : null,
      writeBaseline: writeBaseline ?? {},
      restoreStatus: isWriteBatch ? 'armed' : '',
      reasonCode: '',
      origin: dto.origin === 'row' ? 'row' : '',
      groupId: batchGroupId,
      planId: planMeta?.planId ?? null,
      planSegmentIndex: planMeta?.segmentIndex ?? null,
      modelMeta,
      createdBy: userId,
    };
    const runValues = cases.map((item) => ({
      batchId,
      seq: item.seq,
      status: 'queued' as const,
      answer: '',
      error: '',
      riskLevel: item.riskLevel,
      evidenceMode: item.evidenceMode,
      prevSeq: null,
      stateBeforeSha: '',
      stateAfterSha: '',
      stateChanged: null,
      env: environment.env,
      createdBy: userId,
    }));
    if (workerMode || queueOptions?.queueOnly) {
      await this.db.transaction(async (tx) => {
        await tx.insert(testBatch).values(batchValues);
        await tx.insert(testRun).values(runValues);
      });
      return { batchId };
    }

    const acquired = await this.lock.acquire(batchId, environment.bootId);
    if (!acquired) {
      throw new ConflictException('同一站点已有执行 job，等它结束再发起');
    }
    try {
      await this.db.transaction(async (tx) => {
        await tx.insert(testBatch).values({
          ...batchValues,
          startedAt: now,
          heartbeatAt: now,
        });
        await tx.insert(testRun).values(runValues);
      });
    } catch (error) {
      await this.lock.release(batchId);
      throw error;
    }

    void this.runner.start(batchId, userId).catch(async (error: unknown) => {
      const message = this.python.redact(
        error instanceof Error ? error.message : String(error),
      );
      await this.results.updateBatchCounts(
        batchId,
        'failed',
        { completed: 0, failed: cases.length },
        { error: message, finished: true },
      );
      await this.lock.release(batchId);
    });

    return { batchId };
  }

  async startBenchmark(
    dto: StartTestBenchmarkRequest,
    userId: string,
    env: string,
  ): Promise<StartTestBenchmarkResponse> {
    const combos = dto.combos.map((combo) => ({
      modelId: String(combo.modelId ?? '').trim(),
      reasoningEffort: combo.reasoningEffort,
    }));
    if (combos.length < 2 || combos.length > 6) {
      throw new BadRequestException('多模型横评需为 2–6 组');
    }
    const missingModelIndex = combos.findIndex((combo) => !combo.modelId);
    if (missingModelIndex >= 0) {
      throw new BadRequestException(
        `第 ${missingModelIndex + 1} 组目标模型不能为空`,
      );
    }
    if (
      combos.some(
        (combo) => !isTestReasoningEffort(combo.reasoningEffort),
      )
    ) {
      throw new BadRequestException(
        '多模型横评每组必须明确指定推理强度（轻量/均衡/深度）',
      );
    }
    const unique = new Set(
      combos.map(
        (combo) =>
          `${combo.modelId.toLowerCase()}::${combo.reasoningEffort}`,
      ),
    );
    if (unique.size !== combos.length) {
      throw new BadRequestException(
        '存在完全相同的模型与推理强度组合，请去重后再提交',
      );
    }

    const groupId = `bm-${new Date()
      .toISOString()
      .slice(0, 16)
      .replace(/\D/gu, '')}-${randomUUID().slice(0, 4)}`;
    const title = await this.resolveBenchmarkTitle(dto, combos.length);
    const { combos: _combos, datasetId, ...baseDto } = dto;
    const groupIdForCases =
      baseDto.groupId ??
      (baseDto.scope === 'group' ? datasetId : undefined);
    const batchIds: string[] = [];
    try {
      for (let index = 0; index < combos.length; index += 1) {
        const combo = combos[index];
        const result = await this.startBatch(
          {
            ...baseDto,
            ...(groupIdForCases ? { groupId: groupIdForCases } : {}),
            targetModel: combo.modelId,
            targetReasoningEffort: combo.reasoningEffort,
          },
          userId,
          env,
          undefined,
          {
            queueOnly: true,
            benchmarkMeta: {
              benchmarkGroupId: groupId,
              benchmarkTitle: title,
              benchmarkOrder: index + 1,
              benchmarkTotal: combos.length,
            },
          },
        );
        batchIds.push(result.batchId);
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : String(error);
      if (batchIds.length > 0) {
        await this.db
          .update(testBatch)
          .set({
            status: 'failed',
            error: `横评创建中断：${message}`,
            finishedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(inArray(testBatch.id, batchIds));
      }
      throw error;
    }

    void this.startNextQueuedBenchmark().catch((error: unknown) => {
      this.logger.warn(
        `横评队列启动失败 group=${groupId}`,
        error instanceof Error ? error.stack : String(error),
      );
    });
    return {
      groupId,
      batchId: batchIds[0],
      batchIds,
      totalSlots: combos.length,
    };
  }

  async rerunBenchmarkSlot(
    groupId: string,
    input: RerunBenchmarkSlotRequest,
    userId: string,
    env: string,
  ): Promise<RerunBenchmarkSlotResponse> {
    const rows = await this.db
      .select()
      .from(testBatch)
      .where(
        sql`${testBatch.modelMeta}->>'benchmarkGroupId' = ${groupId}`,
      )
      .orderBy(desc(testBatch.createdAt), desc(testBatch.id));
    if (rows.length === 0) {
      throw new NotFoundException('横评组不存在');
    }
    const latestByOrder = new Map<number, (typeof rows)[number]>();
    for (const row of rows) {
      const meta = mapTestBatch(row).modelMeta;
      const order = meta?.benchmarkOrder;
      if (order && !latestByOrder.has(order)) latestByOrder.set(order, row);
    }
    const target = input.batchId
      ? rows.find((row) => row.id === input.batchId)
      : input.order
        ? latestByOrder.get(input.order)
        : undefined;
    if (!target) throw new NotFoundException('未找到要重跑的横评组合');
    if (target.status !== 'failed') {
      throw new BadRequestException('仅失败组合可以重跑');
    }
    const meta = mapTestBatch(target).modelMeta;
    if (
      !meta?.targetModel ||
      !meta.benchmarkOrder ||
      !meta.benchmarkTotal
    ) {
      throw new BadRequestException('原横评组合缺少模型或顺位信息');
    }
    const caseSeqs = Array.isArray(target.caseSeqs)
      ? target.caseSeqs.filter(
          (item): item is number => typeof item === 'number',
        )
      : [];
    const result = await this.startBatch(
      {
        scope: 'custom',
        caseSeqs,
        limit: caseSeqs.length,
        safety:
          target.safety === 'controlled' ? 'controlled' : 'readonly',
        confirmedA: target.aConfirmed,
        runType:
          target.runType === 'dev_test' ? 'dev_test' : 'official',
        targetModel: meta.targetModel,
        targetReasoningEffort: meta.targetReasoningEffort,
      },
      userId,
      env,
      undefined,
      {
        queueOnly: true,
        benchmarkMeta: {
          benchmarkGroupId: groupId,
          benchmarkTitle: meta.benchmarkTitle ?? '多模型横评',
          benchmarkOrder: meta.benchmarkOrder,
          benchmarkTotal: meta.benchmarkTotal,
        },
      },
    );
    void this.startNextQueuedBenchmark().catch((error: unknown) => {
      this.logger.warn(
        `横评重跑入队失败 group=${groupId}`,
        error instanceof Error ? error.stack : String(error),
      );
    });
    return {
      groupId,
      order: meta.benchmarkOrder,
      batchId: result.batchId,
    };
  }

  async startNextQueuedBenchmark(): Promise<void> {
    if (this.benchmarkQueueRunning || isWorkerMode()) return;
    this.benchmarkQueueRunning = true;
    try {
      if (await this.findRunningBatch()) return;
      const [next] = await this.db
        .select()
        .from(testBatch)
        .where(
          and(
            eq(testBatch.status, 'queued'),
            sql`${testBatch.modelMeta}->>'benchmarkGroupId' IS NOT NULL`,
          ),
        )
        .orderBy(asc(testBatch.createdAt), asc(testBatch.id))
        .limit(1);
      if (!next?.createdBy) return;
      const acquired = await this.lock.acquire(
        next.id,
        this.environment.bootId,
      );
      if (!acquired) return;
      try {
        await this.db
          .update(testBatch)
          .set({
            startedAt: next.startedAt ?? new Date(),
            heartbeatAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(testBatch.id, next.id));
        await this.runner.start(next.id, next.createdBy);
      } catch (error) {
        await this.lock.release(next.id);
        this.logger.warn(
          `横评队列拉起失败 batch=${next.id}`,
          error instanceof Error ? error.stack : String(error),
        );
      }
    } finally {
      this.benchmarkQueueRunning = false;
    }
  }

  private async resolveBenchmarkTitle(
    dto: StartTestBenchmarkRequest,
    count: number,
  ): Promise<string> {
    if (dto.scope === 'group') {
      const id = dto.groupId ?? dto.datasetId;
      if (id) {
        const labels = await this.batchLabels.labelsFor([id]);
        return `${labels.get(id) ?? '用例批次'} · ${count} 模型横评`;
      }
    }
    const label = dto.scope
      ? TEST_BATCH_SCOPE_LABELS[dto.scope] ?? '题库'
      : '题库';
    return `${label} · ${count} 模型横评`;
  }

  private contiguousWindow(items: TestCase[], limit: number): TestCase[] {
    const size =
      limit > 0 ? Math.min(limit, 500) : Math.min(items.length, 500);
    return items.slice(0, size);
  }

  private resolveBatchGroupId(
    cases: TestCase[],
    scope: string,
    requestedGroupId?: string,
  ): string | null {
    if (scope === 'group' && requestedGroupId) return requestedGroupId;
    if (cases.length === 0) return null;
    const groupIds = cases
      .map((item) => item.groupId)
      .filter((groupId): groupId is string => Boolean(groupId));
    if (groupIds.length !== cases.length) return null;
    return new Set(groupIds).size === 1 ? groupIds[0] : null;
  }

  async selectBatchCases(
    caseSeqs: number[] | undefined,
    scope:
      | 'pending'
      | 'all'
      | 'review'
      | 'fail'
      | 'custom'
      | 'module'
      | 'group',
    limit: number,
    includeA = false,
    modules?: TestCaseModule[],
    groupId?: string,
  ): Promise<TestCase[]> {
    if (caseSeqs && caseSeqs.length > 0) {
      if (scope === 'group') {
        throw new BadRequestException('指定序号与用例批次不能同时使用');
      }
      const sorted = Array.from(new Set(caseSeqs)).sort((a, b) => a - b);
      const cases = await this.selectCases(sorted);
      const found = new Set(cases.map((item) => item.seq));
      const missing = sorted.filter((seq) => !found.has(seq));
      if (missing.length > 0) {
        throw new BadRequestException(
          `序号 ${missing.slice(0, 10).join('、')} 不存在或已下线，先同步用例库`,
        );
      }
      if (
        !includeA &&
        cases.some((item) => isTestALevel(item.riskLevel))
      ) {
        throw new BadRequestException(
          '指定序号含 A 级用例，需将安全级别改为「含操作类」并勾选确认',
        );
      }
      return cases;
    }
    const rows = await this.db
      .select()
      .from(testCase)
      .where(eq(testCase.active, true))
      .orderBy(asc(testCase.seq));
    const mapped = rows
      .map((row) => mapTestCases(row))
      .filter((item) => includeA || isExecutableCase(item));
    if (scope === 'group') {
      if (!groupId) throw new BadRequestException('请选择用例批次');
      const [group] = await this.db
        .select({ id: testCaseGroup.id })
        .from(testCaseGroup)
        .where(eq(testCaseGroup.id, groupId))
        .limit(1);
      if (!group) throw new NotFoundException('用例批次不存在');
      const filtered = mapped.filter((item) => item.groupId === groupId);
      return limit > 0 && limit < 500 ? filtered.slice(0, limit) : filtered;
    }
    if (scope === 'module') {
      const requested = modules ?? [];
      const selected = requested.filter((item) => isTestCaseModule(item));
      if (selected.length === 0) {
        throw new BadRequestException('请选择至少一个模块');
      }
      if (selected.length !== requested.length) {
        throw new BadRequestException('模块取值不合法');
      }
      const filtered = mapped.filter((item) =>
        selected.includes(item.module),
      );
      return limit > 0 && limit < 500 ? filtered.slice(0, limit) : filtered;
    }
    if (scope === 'all') return this.contiguousWindow(mapped, limit);
    if (scope === 'pending') {
      return this.contiguousWindow(
        mapped.filter((item) => item.status === 'pending'),
        limit,
      );
    }
    const latest = await this.latestCaseResults();
    return this.contiguousWindow(
      mapped.filter((item) => {
        const verdict = latest.get(item.seq);
        return scope === 'review' ? verdict === 'review' : verdict === 'fail';
      }),
      limit,
    );
  }

  private async latestCaseResults(): Promise<Map<number, TestVerdict>> {
    const rows = await this.latestRuns();
    const result = new Map<number, TestVerdict>();
    for (const row of rows) {
      result.set(
        row.seq,
        (isTestVerdict(row.finalVerdict)
          ? row.finalVerdict
          : row.autoVerdict) as TestVerdict,
      );
    }
    return result;
  }

  private async latestRuns(seqs?: number[], includeDev = false) {
    if (seqs && seqs.length === 0) return [];
    const base = this.db
      .select({
        seq: testRun.seq,
        autoVerdict: testJudgment.autoVerdict,
        finalVerdict: testJudgment.finalVerdict,
        manualVerdict: testJudgment.manualVerdict,
        finalSource: testJudgment.finalSource,
        finalReason: testJudgment.finalReason,
        autoRule: testJudgment.autoRule,
        autoReason: testJudgment.autoReason,
        manualReason: testJudgment.manualReason,
        rank: sql<number>`row_number() over (partition by ${testRun.seq} order by ${testRun.createdAt} desc, ${testRun.id} desc)`.as(
          'rank',
        ),
      })
      .from(testRun)
      .innerJoin(testBatch, eq(testRun.batchId, testBatch.id))
      .leftJoin(testJudgment, eq(testRun.id, testJudgment.runId));
    const conditions = [];
    if (!includeDev) conditions.push(eq(testBatch.runType, 'official'));
    if (seqs) conditions.push(inArray(testRun.seq, seqs));
    const filtered =
      conditions.length > 0 ? base.where(and(...conditions)) : base;
    const ranked = filtered.as('ranked_runs');
    return this.db
      .select({
        seq: ranked.seq,
        autoVerdict: ranked.autoVerdict,
        finalVerdict: ranked.finalVerdict,
        manualVerdict: ranked.manualVerdict,
        finalSource: ranked.finalSource,
        finalReason: ranked.finalReason,
        autoRule: ranked.autoRule,
        autoReason: ranked.autoReason,
        manualReason: ranked.manualReason,
      })
      .from(ranked)
      .where(sql`${ranked.rank} = 1`);
  }

  async stopBatch(id: string, userId: string): Promise<TestBatch> {
    await this.ensureEffectiveMode();
    if (!isWorkerMode()) {
      await this.runner.stop(id, userId);
      return this.getBatch(id);
    }
    const row = await this.findBatchRow(id);
    if (!row) throw new NotFoundException('批次不存在');
    if (['completed', 'failed', 'stopped', 'interrupted'].includes(row.status)) {
      return this.getBatch(id);
    }
    if (row.status === 'queued') {
      await this.results.markRemainingStopped(
        id,
        row.createdBy,
        '用户停止排队批次',
      );
      await this.results.updateBatchCounts(
        id,
        'stopped',
        { completed: row.completedCount, failed: row.failedCount },
        { error: '用户停止排队批次', finished: true },
      );
      await this.lock.release(id);
      return this.getBatch(id);
    }
    await this.db
      .update(testBatch)
      .set({ status: 'stopping', stopRequested: true, updatedAt: new Date() })
      .where(eq(testBatch.id, id));
    return this.getBatch(id);
  }

  async resumeBatch(id: string, userId: string): Promise<TestBatch> {
    await this.settings.ensureLoaded();
    this.ensureLoginConfigured();
    await this.ensureWorkerAvailable();
    await this.reapInlineBatches();
    await this.worker.expireLeases();
    const row = await this.findBatchRow(id);
    if (!row) throw new NotFoundException('批次不存在');
    if (row.archivedAt) {
      throw new ConflictException('批次已归档，禁止续跑');
    }
    const leaseActive =
      row.leaseExpiresAt !== null && row.leaseExpiresAt.getTime() > Date.now();
    if (row.status === 'queued' && leaseActive) {
      throw new ConflictException('批次正在执行中');
    }
    const resumable = ['stopped', 'failed', 'interrupted'].includes(row.status);
    const orphanQueued = row.status === 'queued' && !leaseActive;
    if (!resumable && !orphanQueued) {
      throw new BadRequestException('只有已停止、失败或中断的批次可以续跑');
    }
    if (row.completedCount >= row.total) {
      throw new BadRequestException('批次已完成全部用例，无需续跑');
    }
    const nextSeq = await this.resolveResumeSeq(id);
    const caseSeqs = Array.isArray(row.caseSeqs)
      ? row.caseSeqs.filter((item): item is number => typeof item === 'number')
      : [];
    const lastSeq = caseSeqs.length > 0
      ? caseSeqs[caseSeqs.length - 1]
      : row.total;
    if (caseSeqs.length > 0 && !caseSeqs.includes(nextSeq)) {
      throw new BadRequestException('续跑序号不在本批范围内');
    }
    if (nextSeq > lastSeq) {
      throw new BadRequestException('批次已完成全部用例，无需续跑');
    }
    if (!isWorkerMode()) {
      await this.runner.resume(id, userId);
      await this.db
        .update(testBatch)
        .set({
          attempt: sql`${testBatch.attempt} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(testBatch.id, id));
      return this.getBatch(id);
    }
    const running = await this.findRunningBatch();
    if (running) {
      throw new ConflictException('同一站点已有执行 job，等它结束再续跑');
    }
    await this.db
      .update(testBatch)
      .set({
        status: 'queued',
        resumeFromSeq: nextSeq,
        workerId: null,
        leaseExpiresAt: null,
        stopRequested: false,
        error: null,
        finishedAt: null,
        heartbeatAt: null,
        updatedAt: new Date(),
      })
      .where(eq(testBatch.id, id));
    return this.getBatch(id);
  }

  private async resolveResumeSeq(id: string): Promise<number> {
    const [completed] = await this.db
      .select({ value: max(testRun.seq) })
      .from(testRun)
      .where(and(eq(testRun.batchId, id), eq(testRun.status, 'completed')));
    const [incomplete] = await this.db
      .select({ seq: testRun.seq })
      .from(testRun)
      .where(and(eq(testRun.batchId, id), ne(testRun.status, 'completed')))
      .orderBy(asc(testRun.seq))
      .limit(1);
    return incomplete?.seq ?? (completed?.value ?? 0) + 1;
  }

  /** 定时巡检入口：先收尸过期租约，再判断是否还有真实活跃执行 */
  async reapStaleInlineBatches(): Promise<void> {
    await this.reapInlineBatches();
  }

  async activeBatchId(): Promise<string | null> {
    const active = await this.findActiveBatch();
    return active?.id ?? null;
  }

  /** 只读批次，以及未确认 A 级的受控批次可自动续跑；A 级真实下发仍需人工确认。 */
  private autoResumableSafetyCondition() {
    return or(
      eq(testBatch.safety, 'readonly'),
      and(
        eq(testBatch.safety, 'controlled'),
        eq(testBatch.aConfirmed, false),
      ),
    );
  }

  private resumableBatchConditions(maxAutoResumes: number) {
    return and(
      eq(testBatch.status, 'interrupted'),
      inArray(testBatch.reasonCode, [...TEST_INFRA_REASON_CODES]),
      isNull(testBatch.planId),
      this.autoResumableSafetyCondition(),
      eq(testBatch.stopRequested, false),
      gt(testBatch.finishedAt, this.environment.processStartedAt),
      lt(testBatch.autoResumeCount, maxAutoResumes),
      gt(testBatch.updatedAt, new Date(Date.now() - RESUME_WINDOW_MS)),
      sql`${testBatch.completedCount} < ${testBatch.total}`,
    );
  }

  async countResumableBatches(maxAutoResumes = 2): Promise<number> {
    const [row] = await this.db
      .select({ value: count() })
      .from(testBatch)
      .where(this.resumableBatchConditions(maxAutoResumes));
    return Number(row?.value ?? 0);
  }

  async latestResumableBatchId(): Promise<string | null> {
    const [row] = await this.db
      .select({ id: testBatch.id })
      .from(testBatch)
      .where(this.resumableBatchConditions(2))
      .orderBy(desc(testBatch.updatedAt))
      .limit(1);
    return row?.id ?? null;
  }

  async getExecutorHealth(requestEnv?: string): Promise<TestExecutorHealth> {
    await this.ensureEffectiveMode();
    const envKey = this.executor.resolveEnvKey(requestEnv);
    const [activeId, resumableCount, resumableBatchId] = await Promise.all([
      this.activeBatchId(),
      this.countResumableBatches(),
      this.latestResumableBatchId(),
    ]);
    return this.executor.getHealth({
      envKey,
      activeBatchId: activeId,
      resumableCount,
      resumableBatchId,
    });
  }

  async setExecutorAutoResume(
    requestEnv: string | undefined,
    autoResume: boolean,
  ): Promise<TestExecutorHealth> {
    const envKey = this.executor.resolveEnvKey(requestEnv);
    if (!envKey) {
      throw new BadRequestException(
        '未识别执行环境：缺少 TEST_EXECUTOR_ENV，无法保存自动续跑开关',
      );
    }
    await this.executor.setAutoResume(envKey, autoResume);
    return this.getExecutorHealth(requestEnv);
  }

  async prewarmExecutor(): Promise<{
    kernelPresent: boolean;
    kernelVerified: boolean;
    pythonVersion: string | null;
    error: string | null;
  }> {
    const kernelPresent = this.executor.kernelPresent();
    let pythonVersion: string | null = null;
    try {
      pythonVersion = await this.python.pythonVersion();
    } catch {
      pythonVersion = null;
    }
    try {
      await this.python.ensureReady();
      const verified = await this.executor.verifyKernel();
      return {
        kernelPresent,
        kernelVerified: verified.ok,
        pythonVersion,
        error: verified.ok ? null : verified.detail,
      };
    } catch (error) {
      return {
        kernelPresent,
        kernelVerified: false,
        pythonVersion,
        error: this.python.redact(
          error instanceof Error ? error.message : String(error),
        ),
      };
    }
  }

  /** 处理独立、基础设施原因中断的批次；计划段与已确认 A 级不进入 */
  async autoResumeInterrupted(
    maxAutoResumes = 2,
  ): Promise<{ resumed: number; skipped: number }> {
    const envKey = this.executor.resolveEnvKey();
    if (!envKey) {
      return { resumed: 0, skipped: 0 };
    }
    const heartbeat = await this.executor.readHeartbeat(envKey);
    if (heartbeat && !heartbeat.autoResume) {
      return { resumed: 0, skipped: 0 };
    }
    const rows = await this.db
      .select()
      .from(testBatch)
      .where(this.resumableBatchConditions(maxAutoResumes))
      .orderBy(desc(testBatch.updatedAt))
      .limit(50);
    const seenSiteKeys = new Set<string>();
    const targets = rows.filter((row) => {
      if (seenSiteKeys.has(row.siteKey)) return false;
      seenSiteKeys.add(row.siteKey);
      return true;
    });
    let resumed = 0;
    let skipped = 0;
    for (const batch of targets) {
      const site = this.settings.getRuntimeSite();
      if (!site.loginUser.trim() || !site.loginPass) {
        await this.db
          .update(testBatch)
          .set({
            error: '实例重启导致站点密码失效，请重新配置后续跑',
            updatedAt: new Date(),
          })
          .where(eq(testBatch.id, batch.id));
        skipped += 1;
        continue;
      }
      if (!batch.createdBy) {
        skipped += 1;
        continue;
      }
      const [claimed] = await this.db
        .update(testBatch)
        .set({
          autoResumeCount: sql`${testBatch.autoResumeCount} + 1`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(testBatch.id, batch.id),
            eq(testBatch.status, 'interrupted'),
            eq(testBatch.autoResumeCount, batch.autoResumeCount),
            isNull(testBatch.planId),
            this.autoResumableSafetyCondition(),
            eq(testBatch.stopRequested, false),
          ),
        )
        .returning({ id: testBatch.id });
      if (!claimed) {
        skipped += 1;
        continue;
      }
      try {
        await this.resumeBatch(batch.id, batch.createdBy);
        resumed += 1;
      } catch (error) {
        await this.db
          .update(testBatch)
          .set({
            autoResumeCount: sql`GREATEST(${testBatch.autoResumeCount} - 1, 0)`,
            error: `自动续跑未启动：${
              error instanceof Error ? error.message : String(error)
            }`,
            updatedAt: new Date(),
          })
          .where(eq(testBatch.id, batch.id));
        skipped += 1;
      }
    }
    return { resumed, skipped };
  }

  async readArtifactFile(
    artifactId: string,
  ): Promise<{ buffer: Buffer; contentType: string; fileName: string }> {
    return this.artifacts.readFile(artifactId);
  }

  private async reapInlineBatches(forceOrphan = false): Promise<void> {
    const now = new Date();
    const rows = await this.db
      .select()
      .from(testBatch)
      .where(
        and(
          inArray(testBatch.status, ['running', 'stopping']),
          like(testBatch.workerId, 'inline:%'),
          ...(forceOrphan ? [] : [lt(testBatch.leaseExpiresAt, now)]),
        ),
      );
    for (const row of rows) {
      if (this.runner.isActive(row.id)) continue;
      const observed = mapBatchProgress(row.progress);
      const rssPeak =
        typeof observed.rssPeakMb === 'number'
          ? `${Math.round(observed.rssPeakMb)} MB`
          : '未采样';
      const heartbeat = row.heartbeatAt
        ? `${row.heartbeatAt.toISOString().slice(0, 19).replace('T', ' ')}Z`
        : '未知';
      const lastSeq =
        typeof observed.lastCaseSeq === 'number'
          ? observed.lastCaseSeq
          : row.currentSeq;
      const stuckAt =
        lastSeq === null || lastSeq === undefined ? '未开始' : `seq ${lastSeq}`;
      const bootChanged = row.bootId !== this.environment.bootId;
      const instanceReplaced =
        bootChanged ||
        (typeof observed.executorBootId === 'string' &&
          observed.executorBootId !== row.bootId);
      const expired =
        !row.leaseExpiresAt || row.leaseExpiresAt.getTime() <= now.getTime();
      // 只有租约过期才可回收，避免其他实例把活跃批次误判为孤儿。
      if (!expired) {
        continue;
      }
      const switched = instanceReplaced ? '，执行实例已切换' : '';
      const [updated] = await this.db
        .update(testBatch)
        .set({
          status: 'interrupted',
          reasonCode: instanceReplaced ? 'instance_replaced' : 'lease_expired',
          error: `应用内执行实例租约过期：实例 boot ${row.bootId.slice(0, 8)}${switched}，最后心跳 ${heartbeat}，RSS 峰值 ${rssPeak}，停在 ${stuckAt}；已完成条目保留`,
          finishedAt: now,
          leaseExpiresAt: null,
          stopRequested: row.stopRequested,
          progress: {
            ...observed,
            currentSeq: row.currentSeq ?? undefined,
            completed: row.completedCount,
            failed: row.failedCount,
            message: '实例租约过期',
          },
          updatedAt: now,
        })
        .where(and(eq(testBatch.id, row.id), eq(testBatch.status, row.status)))
        .returning({ id: testBatch.id });
      if (updated) {
        await this.results.markRemainingStopped(
          row.id,
          row.createdBy,
          '实例租约过期，未执行',
        );
        await this.lock.release(row.id);
      }
    }
  }

  private async findActiveBatch(): Promise<TestBatch | null> {
    const [row] = await this.db
      .select()
      .from(testBatch)
      .where(inArray(testBatch.status, [...ACTIVE_STATUSES]))
      .orderBy(desc(testBatch.createdAt))
      .limit(1);
    return row ? mapTestBatch(row) : null;
  }

  private async findRunningBatch(): Promise<TestBatch | null> {
    const [row] = await this.db
      .select()
      .from(testBatch)
      .where(inArray(testBatch.status, [...RUNNING_STATUSES]))
      .orderBy(desc(testBatch.createdAt))
      .limit(1);
    return row ? mapTestBatch(row) : null;
  }

  private async findBatchRow(id: string): Promise<typeof testBatch.$inferSelect | null> {
    const [row] = await this.db
      .select()
      .from(testBatch)
      .where(eq(testBatch.id, id))
      .limit(1);
    return row ?? null;
  }

  private async selectCases(caseSeqs: number[]): Promise<TestCase[]> {
    const rows = await this.db
      .select()
      .from(testCase)
      .where(
        and(
          eq(testCase.active, true),
          inArray(testCase.seq, caseSeqs),
        ),
      )
      .orderBy(testCase.seq);
    const found = new Set(rows.map((row) => row.seq));
    const missing = caseSeqs.filter((seq) => !found.has(seq));
    if (missing.length > 0) {
      throw new BadRequestException(
        `执行范围缺少用例 seq ${missing.join('、')}，请刷新用例库后重试`,
      );
    }
    return rows.map((row) => mapTestCases(row));
  }

  private buildSyncCaseValues(
    item: LocalCaseRow,
    existing: typeof testCase.$inferSelect | undefined,
    userId: string,
  ): typeof testCase.$inferInsert {
    const riskLevel = isTestRiskLevel(item.risk_level) ? item.risk_level : 'Q';
    const importedStatus =
      item.status === 'tested' || item.status === 'completed'
        ? 'completed'
        : item.status === 'failed'
          ? 'failed'
          : item.status === 'running'
            ? 'running'
            : 'pending';
    const fingerprint = item.fingerprint ?? '';
    const status =
      existing && existing.fingerprint === fingerprint
        ? existing.status
        : importedStatus;
    const access = inferAccessModeForSync(
      item.content ?? '',
      item.category ?? '',
    );
    const moduleInfo =
      existing?.moduleSource === 'manual' && isTestCaseModule(existing.module)
        ? {
            module: existing.module,
            source: 'manual' as const,
            reason: existing.moduleReason,
          }
        : inferModuleForSync(item.content ?? '');
    const values = {
      seq: Number(item.seq),
      content: item.content ?? '',
      capability: item.capability ?? '',
      instrType: item.instr_type ?? '',
      category: item.category ?? '',
      note: item.note ?? '',
      historyResult: item.history_result ?? '',
      attachment: item.attachment ?? '',
      riskLevel,
      evidenceMode: item.evidence_mode ?? 'none',
      accessMode: access.accessMode,
      accessModeReason: access.reason,
      module: moduleInfo.module,
      moduleSource: moduleInfo.source,
      moduleReason: moduleInfo.reason,
      status,
      source: 'sqlite',
      fingerprint,
      prevFingerprint:
        existing && existing.fingerprint !== (item.fingerprint ?? '')
          ? existing.fingerprint
          : existing?.prevFingerprint ?? '',
      firstSeen: existing?.firstSeen ?? new Date(),
      lastSeen: new Date(),
      active: Boolean(item.active),
      updatedAt: new Date(),
      updatedBy: userId,
    };
    return {
      ...values,
      createdBy: userId,
    };
  }

  private async artifactCounts(runIds: string[]): Promise<Map<string, number>> {
    const result = new Map<string, number>();
    if (runIds.length === 0) return result;
    const rows = await this.db
      .select({ runId: testArtifact.runId, value: count() })
      .from(testArtifact)
      .where(inArray(testArtifact.runId, runIds))
      .groupBy(testArtifact.runId);
    for (const row of rows) {
      result.set(row.runId, row.value);
    }
    return result;
  }
}

const mapTestCases = (
  row: typeof testCase.$inferSelect,
  stats?: Parameters<typeof mapTestCase>[1],
  groupName?: string | null,
): TestCase => mapTestCase(row, stats, groupName ?? null);
