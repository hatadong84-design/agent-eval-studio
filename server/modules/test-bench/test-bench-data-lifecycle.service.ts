import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  DRIZZLE_DATABASE,
  type PostgresJsDatabase,
} from '@server/platform-core';
import {
  and,
  count,
  desc,
  eq,
  inArray,
  isNull,
  sql,
} from 'drizzle-orm';
import {
  isTestBatchStatus,
  isTestRunType,
  type BulkMarkDevTestResponse,
  type TestArchiveCandidate,
  type TestArchiveExecuteResponse,
  type TestArchivePreviewResponse,
  type TestBatch,
  type TestBatchStatsSnapshot,
  type TestRunType,
} from '@shared/api.interface';
import {
  testArtifact,
  testBatch,
  testGoldenEvidence,
  testGoldenItem,
  testJudgment,
  testReport,
  testRun,
} from '../../database/schema';
import { TestBenchBatchLabelService } from './test-bench-batch-label.service';
import { mapTestBatch } from './test-bench.mapper';

const OFFICIAL_RETENTION_DAYS = 30;
const DEV_RETENTION_DAYS = 7;
const KEEP_RECENT_OFFICIAL = 15;
const MAX_BATCHES_PER_RUN = 20;
const PREVIEW_TTL_MS = 10 * 60 * 1000;
const TERMINAL_STATUSES = ['completed', 'failed', 'stopped', 'interrupted'];

interface PayloadAggregate {
  count: number;
  bytes: number;
}

interface GoldenProtection {
  batchIds: Set<string>;
  runCount: number;
  artifactCount: number;
  bytes: number;
}

interface CandidateContext {
  preview: TestArchivePreviewResponse;
  candidates: Array<TestArchiveCandidate & { payloadBytes: number }>;
}

@Injectable()
export class TestBenchDataLifecycleService {
  private readonly logger = new Logger(TestBenchDataLifecycleService.name);

  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    private readonly batchLabels: TestBenchBatchLabelService,
  ) {}

  async preview(): Promise<TestArchivePreviewResponse> {
    const context = await this.buildCandidateContext(this.db);
    return context.preview;
  }

  async execute(
    planHash: string,
    limit: number,
    userId: string | null,
  ): Promise<TestArchiveExecuteResponse> {
    const requested = Math.min(
      Math.max(1, Math.floor(limit || MAX_BATCHES_PER_RUN)),
      MAX_BATCHES_PER_RUN,
    );
    const [expiresText, submittedDigest] = planHash.split('.');
    const expiresAt = Number(expiresText);
    if (!Number.isFinite(expiresAt) || expiresAt < Date.now()) {
      throw new ConflictException('归档预演已过期，请重新预演');
    }

    const context = await this.buildCandidateContext(this.db);
    const stableDigest = context.preview.planHash.split('.')[1];
    if (!submittedDigest || submittedDigest !== stableDigest) {
      throw new ConflictException('候选批次已变化，请重新预演');
    }
    const selected = context.candidates.slice(0, requested);
    if (selected.length === 0) {
      return {
        processedBatchCount: 0,
        archivedArtifactCount: 0,
        archivedReportCount: 0,
        releasedBytes: 0,
        remainingCandidateCount: 0,
      };
    }

    const batchIds = selected.map((item) => item.batchId);
    const result = await this.db.transaction(async (tx) => {
      const [runRows, reportRows] = await Promise.all([
        tx
          .select({ id: testRun.id, batchId: testRun.batchId })
          .from(testRun)
          .where(inArray(testRun.batchId, batchIds)),
        tx
          .select({ id: testReport.id, batchId: testReport.batchId })
          .from(testReport)
          .where(inArray(testReport.batchId, batchIds)),
      ]);
      const runIds = runRows.map((row) => row.id);
      const now = new Date();
      const archivedArtifacts = runIds.length
        ? await tx
            .update(testArtifact)
            .set({
              locator: '',
              archivedAt: now,
              updatedAt: now,
              updatedBy: userId,
            })
            .where(
              and(
                inArray(testArtifact.runId, runIds),
                eq(testArtifact.storage, 'inline'),
                isNull(testArtifact.archivedAt),
              ),
            )
            .returning({ id: testArtifact.id })
        : [];
      const archivedReports = reportRows.length
        ? await tx
            .update(testReport)
            .set({
              content: '',
              archivedAt: now,
              updatedAt: now,
              updatedBy: userId,
            })
            .where(
              and(
                inArray(testReport.batchId, batchIds),
                isNull(testReport.archivedAt),
              ),
            )
            .returning({ id: testReport.id })
        : [];
      const stats = await this.loadStats(tx, batchIds);
      for (const item of selected) {
        await tx
          .update(testBatch)
          .set({
            archivedAt: now,
            archivedBytes: item.payloadBytes,
            statsSnapshot: stats.get(item.batchId) ?? {},
            updatedAt: now,
            updatedBy: userId,
          })
          .where(
            and(
              eq(testBatch.id, item.batchId),
              isNull(testBatch.archivedAt),
            ),
          );
      }
      return {
        archivedArtifactCount: archivedArtifacts.length,
        archivedReportCount: archivedReports.length,
      };
    });

    const refreshed = await this.buildCandidateContext(this.db);
    return {
      processedBatchCount: selected.length,
      archivedArtifactCount: result.archivedArtifactCount,
      archivedReportCount: result.archivedReportCount,
      releasedBytes: selected.reduce(
        (total, item) => total + item.payloadBytes,
        0,
      ),
      remainingCandidateCount: refreshed.preview.candidateBatchCount,
    };
  }

  async listSuspectedDevBatches(limit = 100): Promise<{ items: TestBatch[] }> {
    const rows = await this.db
      .select()
      .from(testBatch)
      .where(
        and(
          eq(testBatch.runType, 'official'),
          inArray(testBatch.status, TERMINAL_STATUSES),
          isNull(testBatch.archivedAt),
          sql`${testBatch.total} <= 3`,
        ),
      )
      .orderBy(desc(testBatch.createdAt))
      .limit(Math.min(Math.max(1, limit), 100));
    const items = rows.map(mapTestBatch);
    const labels = await this.batchLabels.labelsFor(
      items.map((item) => item.id),
    );
    return {
      items: items.map((item) => ({
        ...item,
        batchLabel: labels.get(item.id),
      })),
    };
  }

  async bulkMarkDevTest(
    batchIds: string[],
    userId: string,
  ): Promise<BulkMarkDevTestResponse> {
    const uniqueIds = Array.from(new Set(batchIds));
    const rows = await this.db
      .select({
        id: testBatch.id,
        runType: testBatch.runType,
        status: testBatch.status,
        total: testBatch.total,
        archivedAt: testBatch.archivedAt,
      })
      .from(testBatch)
      .where(inArray(testBatch.id, uniqueIds));
    if (rows.length !== uniqueIds.length) {
      throw new NotFoundException('部分批次不存在');
    }
    const ineligible = rows.find(
      (row) =>
        row.runType !== 'official' ||
        row.archivedAt !== null ||
        row.total > 3 ||
        !TERMINAL_STATUSES.includes(row.status),
    );
    if (ineligible) {
      throw new BadRequestException('只能把未归档的历史小批次标记为自测');
    }
    const now = new Date();
    const updated = await this.db
      .update(testBatch)
      .set({
        runType: 'dev_test',
        updatedAt: now,
        updatedBy: userId,
      })
      .where(
        and(
          inArray(testBatch.id, uniqueIds),
          eq(testBatch.runType, 'official'),
          isNull(testBatch.archivedAt),
        ),
      )
      .returning({ id: testBatch.id });
    return {
      updated: updated.length,
      batchIds: updated.map((row) => row.id),
    };
  }

  private async buildCandidateContext(
    db: PostgresJsDatabase,
  ): Promise<CandidateContext> {
    const [batchRows, protection, inlineMap, reportMap, recentIds] =
      await Promise.all([
        db
          .select({
            id: testBatch.id,
            runType: testBatch.runType,
            status: testBatch.status,
            total: testBatch.total,
            createdAt: testBatch.createdAt,
            archivedAt: testBatch.archivedAt,
          })
          .from(testBatch)
          .orderBy(desc(testBatch.createdAt)),
        this.loadGoldenProtection(db),
        this.loadInlinePayloads(db),
        this.loadReportPayloads(db),
        this.loadRecentOfficialIds(db),
      ]);
    const batchLabelMap = await this.batchLabels.labelsFor(
      batchRows.map((row) => row.id),
    );
    const now = Date.now();
    const items: Array<TestArchiveCandidate & { payloadBytes: number }> = [];
    let activeSkipped = 0;
    let tooNewSkipped = 0;
    let recentOfficialProtected = 0;

    for (const row of batchRows) {
      const runType: TestRunType = isTestRunType(row.runType)
        ? row.runType
        : 'official';
      const status = isTestBatchStatus(row.status) ? row.status : 'failed';
      const payload = this.combinePayload(
        inlineMap.get(row.id),
        reportMap.get(row.id),
      );
      const ageDays = Math.max(
        0,
        Math.floor((now - row.createdAt.getTime()) / 86_400_000),
      );
      const terminal = TERMINAL_STATUSES.includes(status);
      const threshold =
        runType === 'official'
          ? OFFICIAL_RETENTION_DAYS
          : DEV_RETENTION_DAYS;
      if (!terminal) {
        if (!row.archivedAt && payload.bytes > 0) activeSkipped += 1;
        continue;
      }
      if (row.archivedAt || payload.bytes <= 0) continue;
      if (ageDays < threshold) {
        tooNewSkipped += 1;
        continue;
      }
      if (runType === 'official' && recentIds.has(row.id)) {
        recentOfficialProtected += 1;
        continue;
      }
      if (protection.batchIds.has(row.id)) continue;
      items.push({
        batchId: row.id,
        batchLabel: batchLabelMap.get(row.id),
        runType,
        status,
        total: row.total,
        createdAt: row.createdAt.toISOString(),
        ageDays,
        inlineArtifactCount: inlineMap.get(row.id)?.count ?? 0,
        inlineBytes: inlineMap.get(row.id)?.bytes ?? 0,
        reportCount: reportMap.get(row.id)?.count ?? 0,
        reportBytes: reportMap.get(row.id)?.bytes ?? 0,
        estimatedBytes: payload.bytes,
        payloadBytes: payload.bytes,
      });
    }

    const generatedAt = new Date();
    const expiresAt = generatedAt.getTime() + PREVIEW_TTL_MS;
    const stableHash = createHash('sha256')
      .update(
        JSON.stringify({
          official: OFFICIAL_RETENTION_DAYS,
          dev: DEV_RETENTION_DAYS,
          recent: KEEP_RECENT_OFFICIAL,
          items: items.map((item) => ({
            id: item.batchId,
            bytes: item.payloadBytes,
            runType: item.runType,
          })),
          protected: Array.from(protection.batchIds).sort(),
        }),
      )
      .digest('hex');
    return {
      preview: {
        generatedAt: generatedAt.toISOString(),
        expiresAt: new Date(expiresAt).toISOString(),
        planHash: `${expiresAt}.${stableHash}`,
        policy: {
          officialRetentionDays: OFFICIAL_RETENTION_DAYS,
          devRetentionDays: DEV_RETENTION_DAYS,
          keepRecentOfficial: KEEP_RECENT_OFFICIAL,
          maxBatchesPerRun: MAX_BATCHES_PER_RUN,
        },
        candidateBatchCount: items.length,
        estimatedBytes: items.reduce(
          (total, item) => total + item.payloadBytes,
          0,
        ),
        estimatedMb: Number(
          (
            items.reduce((total, item) => total + item.payloadBytes, 0) /
            1024 /
            1024
          ).toFixed(2),
        ),
        inlineArtifactCount: items.reduce(
          (total, item) => total + item.inlineArtifactCount,
          0,
        ),
        inlineBytes: items.reduce(
          (total, item) => total + item.inlineBytes,
          0,
        ),
        reportCount: items.reduce(
          (total, item) => total + item.reportCount,
          0,
        ),
        reportBytes: items.reduce(
          (total, item) => total + item.reportBytes,
          0,
        ),
        goldenProtectedBatchCount: protection.batchIds.size,
        goldenProtectedRunCount: protection.runCount,
        goldenProtectedArtifactCount: protection.artifactCount,
        goldenProtectedBytes: protection.bytes,
        recentOfficialProtectedCount: recentOfficialProtected,
        activeSkippedCount: activeSkipped,
        tooNewSkippedCount: tooNewSkipped,
        items,
      },
      candidates: items,
    };
  }

  private combinePayload(
    inline: PayloadAggregate | undefined,
    report: PayloadAggregate | undefined,
  ): PayloadAggregate {
    return {
      count: (inline?.count ?? 0) + (report?.count ?? 0),
      bytes: (inline?.bytes ?? 0) + (report?.bytes ?? 0),
    };
  }

  private async loadInlinePayloads(
    db: PostgresJsDatabase,
  ): Promise<Map<string, PayloadAggregate>> {
    const rows = await db
      .select({
        batchId: testRun.batchId,
        count: count(testArtifact.id),
        bytes: sql<number>`coalesce(sum(octet_length(${testArtifact.locator})), 0)`,
      })
      .from(testRun)
      .innerJoin(testArtifact, eq(testArtifact.runId, testRun.id))
      .where(eq(testArtifact.storage, 'inline'))
      .groupBy(testRun.batchId);
    return new Map(
      rows.map((row) => [
        row.batchId,
        {
          count: Number(row.count ?? 0),
          bytes: Number(row.bytes ?? 0),
        },
      ]),
    );
  }

  private async loadReportPayloads(
    db: PostgresJsDatabase,
  ): Promise<Map<string, PayloadAggregate>> {
    const rows = await db
      .select({
        batchId: testReport.batchId,
        count: count(testReport.id),
        bytes: sql<number>`coalesce(sum(octet_length(${testReport.content})), 0)`,
      })
      .from(testReport)
      .where(isNull(testReport.archivedAt))
      .groupBy(testReport.batchId);
    return new Map(
      rows.map((row) => [
        row.batchId,
        {
          count: Number(row.count ?? 0),
          bytes: Number(row.bytes ?? 0),
        },
      ]),
    );
  }

  private async loadRecentOfficialIds(
    db: PostgresJsDatabase,
  ): Promise<Set<string>> {
    const rows = await db
      .select({ id: testBatch.id })
      .from(testBatch)
      .where(eq(testBatch.runType, 'official'))
      .orderBy(desc(testBatch.createdAt), desc(testBatch.id))
      .limit(KEEP_RECENT_OFFICIAL);
    return new Set(rows.map((row) => row.id));
  }

  private async loadGoldenProtection(
    db: PostgresJsDatabase,
  ): Promise<GoldenProtection> {
    const [items, evidence] = await Promise.all([
      db
        .select({
          runId: testGoldenItem.runId,
          artifactIds: testGoldenItem.artifactIds,
        })
        .from(testGoldenItem),
      db
        .select({
          runId: testGoldenEvidence.runId,
          detail: testGoldenEvidence.detail,
        })
        .from(testGoldenEvidence),
    ]);
    const runIds = new Set<string>();
    const artifactIds = new Set<string>();
    for (const row of items) {
      runIds.add(row.runId);
      for (const id of this.stringArray(row.artifactIds)) {
        artifactIds.add(id);
      }
    }
    for (const row of evidence) {
      runIds.add(row.runId);
      for (const entry of this.detailArray(row.detail)) {
        if (entry.artifactId) artifactIds.add(entry.artifactId);
      }
    }
    const batchIds = new Set<string>();
    if (runIds.size > 0) {
      const rows = await db
        .select({ batchId: testRun.batchId })
        .from(testRun)
        .where(inArray(testRun.id, Array.from(runIds)));
      for (const row of rows) batchIds.add(row.batchId);
    }
    if (artifactIds.size > 0) {
      const rows = await db
        .select({ runId: testArtifact.runId })
        .from(testArtifact)
        .where(inArray(testArtifact.id, Array.from(artifactIds)));
      const artifactRunIds = rows.map((row) => row.runId);
      if (artifactRunIds.length > 0) {
        const runRows = await db
          .select({ batchId: testRun.batchId })
          .from(testRun)
          .where(inArray(testRun.id, artifactRunIds));
        for (const row of runRows) batchIds.add(row.batchId);
      }
    }
    let artifactCount = 0;
    let bytes = 0;
    if (batchIds.size > 0) {
      const [artifactRows, reportRows] = await Promise.all([
        db
          .select({
            count: count(testArtifact.id),
            bytes: sql<number>`coalesce(sum(case when ${testArtifact.storage} = 'inline' then octet_length(${testArtifact.locator}) else 0 end), 0)`,
          })
          .from(testArtifact)
          .innerJoin(testRun, eq(testArtifact.runId, testRun.id))
          .where(inArray(testRun.batchId, Array.from(batchIds))),
        db
          .select({
            bytes: sql<number>`coalesce(sum(octet_length(${testReport.content})), 0)`,
          })
          .from(testReport)
          .where(inArray(testReport.batchId, Array.from(batchIds))),
      ]);
      artifactCount = Number(artifactRows[0]?.count ?? 0);
      bytes =
        Number(artifactRows[0]?.bytes ?? 0) +
        Number(reportRows[0]?.bytes ?? 0);
    }
    return {
      batchIds,
      runCount: runIds.size,
      artifactCount,
      bytes,
    };
  }

  private stringArray(value: unknown): string[] {
    return Array.isArray(value)
      ? value.filter((item): item is string => typeof item === 'string')
      : [];
  }

  private detailArray(
    value: unknown,
  ): Array<{ artifactId?: string }> {
    if (!Array.isArray(value)) return [];
    return value.filter(
      (item): item is { artifactId?: string } =>
        typeof item === 'object' && item !== null,
    );
  }

  private async loadStats(
    db: PostgresJsDatabase,
    batchIds: string[],
  ): Promise<Map<string, TestBatchStatsSnapshot>> {
    const rows = await db
      .select({ run: testRun, judgment: testJudgment })
      .from(testRun)
      .leftJoin(testJudgment, eq(testRun.id, testJudgment.runId))
      .where(inArray(testRun.batchId, batchIds));
    const result = new Map<string, TestBatchStatsSnapshot>();
    for (const row of rows) {
      const current = result.get(row.run.batchId) ?? {
        total: 0,
        completed: 0,
        failed: 0,
        pass: 0,
        fail: 0,
        review: 0,
        unsupported: 0,
        notApplicable: 0,
        decided: 0,
        passRate: 0,
      };
      current.total = (current.total ?? 0) + 1;
      if (row.run.status === 'completed') current.completed = (current.completed ?? 0) + 1;
      if (row.run.status === 'failed') current.failed = (current.failed ?? 0) + 1;
      const verdict = row.judgment?.finalVerdict ?? 'not_judged';
      if (verdict === 'pass') current.pass = (current.pass ?? 0) + 1;
      else if (verdict === 'fail') current.fail = (current.fail ?? 0) + 1;
      else if (verdict === 'review') current.review = (current.review ?? 0) + 1;
      else if (verdict === 'unsupported') current.unsupported = (current.unsupported ?? 0) + 1;
      else if (verdict === 'not_applicable') current.notApplicable = (current.notApplicable ?? 0) + 1;
      result.set(row.run.batchId, current);
    }
    for (const [batchId, snapshot] of result) {
      const decided = (snapshot.pass ?? 0) + (snapshot.fail ?? 0);
      result.set(batchId, {
        ...snapshot,
        decided,
        passRate: decided > 0 ? (snapshot.pass ?? 0) / decided : 0,
        capturedAt: new Date().toISOString(),
      });
    }
    return result;
  }
}
