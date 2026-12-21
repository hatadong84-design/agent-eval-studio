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
import { and, asc, count, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import { testBatch, testRun, testWorker } from '../../database/schema';
import { WORKER_OFFLINE_MS } from './test-executor-mode';
import {
  isTestBatchStatus,
  isTestWorkerStatus,
  type TestBatchStatus,
  type TestWorkerArtifactRequest,
  type TestWorkerArtifactResponse,
  type TestWorkerClaimRequest,
  type TestWorkerClaimResponse,
  type TestWorkerCompleteRequest,
  type TestWorkerCompleteResponse,
  type TestWorkerHeartbeatRequest,
  type TestWorkerHeartbeatResponse,
  type TestWorkerJob,
  type TestWorkerResultRequest,
  type TestWorkerResultResponse,
  type TestWorkerState,
} from '@shared/api.interface';
import { TestBenchAiReviewService } from './test-bench-ai-review.service';
import { TestBenchArtifactService } from './test-bench-artifact.service';
import { TestBenchBatchSummaryService } from './test-bench-batch-summary.service';
import { TestBenchReportService } from './test-bench-report.service';
import { TestBenchResultService } from './test-bench-result.service';
import { TestSiteLockService } from './test-site-lock.service';
import { parseBatchModelMeta } from './test-bench.mapper';

const logger = new Logger('TestBenchWorker');
export const WORKER_LEASE_SECONDS = 60;
export const WORKER_HEARTBEAT_SECONDS = 10;

type TestBatchRow = typeof testBatch.$inferSelect;

@Injectable()
export class TestBenchWorkerService {
  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    private readonly results: TestBenchResultService,
    private readonly artifacts: TestBenchArtifactService,
    private readonly lock: TestSiteLockService,
    private readonly batchSummary: TestBenchBatchSummaryService,
    private readonly reports: TestBenchReportService,
    private readonly aiReview: TestBenchAiReviewService,
  ) {}

  async getState(): Promise<TestWorkerState | null> {
    await this.expireLeases();
    const [row] = await this.db
      .select()
      .from(testWorker)
      .orderBy(desc(testWorker.lastHeartbeatAt))
      .limit(1);
    if (!row) return null;
    const age = row.lastHeartbeatAt
      ? Date.now() - row.lastHeartbeatAt.getTime()
      : Number.POSITIVE_INFINITY;
    const online = age <= WORKER_OFFLINE_MS;
    const status = !online
      ? 'offline'
      : row.currentBatchId
        ? row.status === 'stopping'
          ? 'stopping'
          : 'busy'
        : isTestWorkerStatus(row.status)
          ? row.status
          : 'online';
    return {
      workerId: row.workerId,
      name: row.name,
      status,
      version: row.version,
      currentBatchId: row.currentBatchId,
      lastHeartbeatAt: row.lastHeartbeatAt?.toISOString() ?? null,
    };
  }

  async countQueued(): Promise<number> {
    const [row] = await this.db
      .select({ value: count() })
      .from(testBatch)
      .where(eq(testBatch.status, 'queued'));
    return row?.value ?? 0;
  }

  async claim(dto: TestWorkerClaimRequest): Promise<TestWorkerClaimResponse> {
    await this.expireLeases();
    await this.upsertWorker(dto, 'online', null);

    const existing = await this.findWorkerBatch(dto.workerId);
    if (existing) {
      await this.touchWorker(dto.workerId, 'busy', existing.id);
      return this.claimResponse(existing);
    }

    const [next] = await this.db
      .select()
      .from(testBatch)
      .where(eq(testBatch.status, 'queued'))
      .orderBy(asc(testBatch.createdAt))
      .limit(1);
    if (!next) {
      return this.emptyClaim();
    }

    const acquired = await this.lock.acquire(next.id, dto.workerId);
    if (!acquired) {
      return this.emptyClaim();
    }

    const now = new Date();
    const leaseExpiresAt = new Date(now.getTime() + WORKER_LEASE_SECONDS * 1000);
    const [claimed] = await this.db
      .update(testBatch)
      .set({
        status: 'running',
        workerId: dto.workerId,
        attempt: sql`${testBatch.attempt} + 1`,
        leaseExpiresAt,
        startedAt: next.startedAt ?? now,
        heartbeatAt: now,
        stopRequested: false,
        progress: {
          currentSeq: next.currentSeq ?? undefined,
          completed: next.completedCount,
          failed: next.failedCount,
          message: 'Worker 已领取，准备执行',
        },
        updatedAt: now,
      })
      .where(and(eq(testBatch.id, next.id), eq(testBatch.status, 'queued')))
      .returning();

    if (!claimed) {
      await this.lock.release(next.id);
      return this.emptyClaim();
    }

    await this.touchWorker(dto.workerId, 'busy', claimed.id);
    logger.log(`Worker ${dto.workerId} 领取批次 ${claimed.id}，attempt=${claimed.attempt}`);
    return this.claimResponse(claimed);
  }

  async heartbeat(
    dto: TestWorkerHeartbeatRequest,
  ): Promise<TestWorkerHeartbeatResponse> {
    await this.expireLeases();
    const batch = dto.batchId
      ? await this.findBatch(dto.batchId)
      : await this.findWorkerBatch(dto.workerId);
    if (!batch) {
      await this.touchWorker(dto.workerId, 'online', null);
      return {
        workerId: dto.workerId,
        batchId: null,
        status: null,
        stopRequested: false,
        leaseExpiresAt: null,
      };
    }
    if (batch.workerId !== dto.workerId) {
      throw new ConflictException('批次已由其他 Worker 持有');
    }
    const now = new Date();
    const leaseExpiresAt = new Date(now.getTime() + WORKER_LEASE_SECONDS * 1000);
    const patch: Partial<typeof testBatch.$inferInsert> = {
      heartbeatAt: now,
      leaseExpiresAt,
      updatedAt: now,
    };
    if (dto.progress) {
      const completed = Math.max(
        batch.completedCount,
        Number.isFinite(Number(dto.progress.completed))
          ? Number(dto.progress.completed)
          : batch.completedCount,
      );
      const failed = Math.max(
        batch.failedCount,
        Number.isFinite(Number(dto.progress.failed))
          ? Number(dto.progress.failed)
          : batch.failedCount,
      );
      const currentSeq = Number.isFinite(Number(dto.progress.currentSeq))
        ? Number(dto.progress.currentSeq)
        : batch.currentSeq;
      patch.completedCount = completed;
      patch.failedCount = failed;
      patch.currentSeq = currentSeq;
      patch.progress = {
        currentSeq: currentSeq ?? undefined,
        completed,
        failed,
        message: dto.progress.message ?? 'Worker 执行中',
        percent:
          batch.total > 0
            ? Math.min(100, Math.round(((completed + failed) / batch.total) * 100))
            : 0,
      };
    }
    await this.db
      .update(testBatch)
      .set(patch)
      .where(eq(testBatch.id, batch.id));
    await this.lock.renew(batch.id);
    const status: TestBatchStatus = isTestBatchStatus(batch.status)
      ? batch.status
      : 'running';
    await this.touchWorker(
      dto.workerId,
      status === 'stopping' ? 'stopping' : 'busy',
      batch.id,
    );
    return {
      workerId: dto.workerId,
      batchId: batch.id,
      status,
      stopRequested: batch.stopRequested || status === 'stopping',
      leaseExpiresAt: leaseExpiresAt.toISOString(),
    };
  }

  async saveResult(
    batchId: string,
    dto: TestWorkerResultRequest,
  ): Promise<TestWorkerResultResponse> {
    const batch = await this.findBatch(batchId);
    if (!batch) throw new NotFoundException('批次不存在');
    if (batch.workerId !== dto.workerId) {
      throw new ConflictException('批次不属于当前 Worker');
    }
    if (batch.attempt !== dto.attempt) {
      throw new ConflictException(
        `Worker attempt 已过期：当前 ${batch.attempt}，收到 ${dto.attempt}`,
      );
    }
    const result = await this.results.saveWorkerResult(batch, dto);
    if (result.status !== 'running') {
      this.aiReview.scheduleAutoReview(batch.id, batch.createdBy ?? '0');
    }
    return result;
  }

  async saveArtifact(
    batchId: string,
    dto: TestWorkerArtifactRequest,
  ): Promise<TestWorkerArtifactResponse> {
    const batch = await this.findBatch(batchId);
    if (!batch) throw new NotFoundException('批次不存在');
    if (batch.workerId !== dto.workerId) {
      throw new ConflictException('批次不属于当前 Worker');
    }
    if (batch.attempt !== dto.attempt) {
      throw new ConflictException(
        `Worker attempt 已过期：当前 ${batch.attempt}，收到 ${dto.attempt}`,
      );
    }
    const [run] = await this.db
      .select({ id: testRun.id })
      .from(testRun)
      .where(and(eq(testRun.batchId, batchId), eq(testRun.seq, dto.seq)))
      .limit(1);
    if (!run) throw new NotFoundException('运行记录不存在');
    let buffer: Buffer;
    try {
      buffer = Buffer.from(dto.contentBase64, 'base64');
    } catch {
      throw new BadRequestException('截图 base64 不合法');
    }
    if (buffer.byteLength === 0) {
      throw new BadRequestException('截图内容为空');
    }
    const artifact = await this.artifacts.uploadWorkerArtifact({
      runId: run.id,
      label: dto.label,
      contentType: dto.contentType?.trim() || 'image/jpeg',
      buffer,
      createdBy: batch.createdBy,
    });
    return {
      artifactId: artifact.id,
      label: artifact.label,
      sizeBytes: artifact.sizeBytes,
      sha256: artifact.sha256,
    };
  }

  async complete(
    dto: TestWorkerCompleteRequest,
  ): Promise<TestWorkerCompleteResponse> {
    const [batch] = await this.db
      .select()
      .from(testBatch)
      .where(eq(testBatch.id, dto.batchId ?? ''))
      .limit(1);
    if (!batch) {
      throw new NotFoundException('批次不存在');
    }
    if (batch.workerId !== dto.workerId) {
      throw new ConflictException('批次不属于当前 Worker');
    }
    if (batch.attempt !== dto.attempt) {
      throw new ConflictException(
        `Worker attempt 已过期：当前 ${batch.attempt}，收到 ${dto.attempt}`,
      );
    }

    let status: TestBatchStatus = dto.status;
    let error = dto.error?.trim() || null;
    if (status === 'completed' && dto.completed < batch.total) {
      status = 'failed';
      error = error ?? `仅完成 ${dto.completed}/${batch.total} 条，不能标记完成`;
    }
    if (status !== 'completed' && !error) {
      error =
        status === 'stopped'
          ? '用户停止批次'
          : status === 'interrupted'
            ? 'Worker 租约中断'
            : 'Worker 执行失败';
    }

    const now = new Date();
    if (status !== 'completed') {
      await this.results.markRemainingStopped(
        batch.id,
        batch.createdBy ?? null,
        error ?? '执行未完成',
      );
    }
    const [updated] = await this.db
      .update(testBatch)
      .set({
        status,
        completedCount: dto.completed,
        failedCount: dto.failed,
        error,
        finishedAt: now,
        leaseExpiresAt: null,
        stopRequested: false,
        progress: {
          completed: dto.completed,
          failed: dto.failed,
          message: status,
          percent:
            batch.total > 0
              ? Math.min(100, Math.round(((dto.completed + dto.failed) / batch.total) * 100))
              : 0,
        },
        updatedAt: now,
      })
      .where(eq(testBatch.id, batch.id))
      .returning();
    await this.lock.release(batch.id);
    await this.touchWorker(dto.workerId, 'online', null);
    if (status === 'completed' || status === 'failed') {
      const createdBy = batch.createdBy ?? null;
      void (async () => {
        await this.batchSummary.generateAuto(batch.id);
        await this.reports.generateAuto(batch.id, createdBy);
      })();
      if (createdBy) {
        this.aiReview.scheduleAutoReview(batch.id, createdBy);
      }
    }
    logger.log(
      `Worker ${dto.workerId} 完成批次 ${batch.id}：${status}，完成 ${dto.completed}，失败 ${dto.failed}`,
    );
    return {
      batchId: batch.id,
      status: updated?.status && isTestBatchStatus(updated.status) ? updated.status : status,
      completedCount: dto.completed,
      failedCount: dto.failed,
    };
  }

  async expireLeases(): Promise<void> {
    const now = new Date();
    const expired = await this.db
      .select()
      .from(testBatch)
      .where(
        and(
          inArray(testBatch.status, ['running', 'stopping']),
          lt(testBatch.leaseExpiresAt, now),
        ),
      );
    for (const batch of expired) {
      const progress = (batch.progress ?? {}) as Record<string, unknown>;
      const executorBootId =
        typeof progress.executorBootId === 'string'
          ? progress.executorBootId
          : '';
      const isInline = (batch.workerId ?? '').startsWith('inline:');
      const reasonCode = isInline
        ? executorBootId && executorBootId !== batch.bootId
          ? 'instance_replaced'
          : 'lease_expired'
        : 'worker_offline';
      const [updated] = await this.db
        .update(testBatch)
        .set({
          status: 'interrupted',
          reasonCode,
          error: 'Worker 租约过期，执行已中断；已完成条目保留，可续跑',
          finishedAt: now,
          leaseExpiresAt: null,
          stopRequested: false,
          progress: {
            currentSeq: batch.currentSeq ?? undefined,
            completed: batch.completedCount,
            failed: batch.failedCount,
            message: 'Worker 租约过期',
          },
          updatedAt: now,
        })
        .where(and(eq(testBatch.id, batch.id), eq(testBatch.status, batch.status)))
        .returning({ id: testBatch.id });
      if (updated) {
        await this.results.markRemainingStopped(
          batch.id,
          batch.createdBy ?? null,
          'Worker 租约过期，未执行',
        );
        await this.lock.release(batch.id);
        logger.warn(`批次 ${batch.id} Worker 租约过期，标记 interrupted`);
      }
    }

    await this.db
      .update(testWorker)
      .set({ status: 'offline', currentBatchId: null, updatedAt: now })
      .where(lt(testWorker.lastHeartbeatAt, new Date(now.getTime() - WORKER_OFFLINE_MS)));
  }

  private async findBatch(id: string): Promise<TestBatchRow | null> {
    const [row] = await this.db
      .select()
      .from(testBatch)
      .where(eq(testBatch.id, id))
      .limit(1);
    return row ?? null;
  }

  private async findWorkerBatch(workerId: string): Promise<TestBatchRow | null> {
    const [row] = await this.db
      .select()
      .from(testBatch)
      .where(
        and(
          eq(testBatch.workerId, workerId),
          inArray(testBatch.status, ['running', 'stopping']),
        ),
      )
      .orderBy(desc(testBatch.createdAt))
      .limit(1);
    return row ?? null;
  }

  private async upsertWorker(
    dto: TestWorkerClaimRequest,
    status: 'online' | 'busy' | 'stopping',
    currentBatchId: string | null,
  ): Promise<void> {
    const now = new Date();
    await this.db
      .insert(testWorker)
      .values({
        workerId: dto.workerId,
        name: dto.name?.trim() || dto.workerId,
        status,
        version: dto.version?.trim() || '',
        currentBatchId,
        lastHeartbeatAt: now,
        metadata: {},
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: testWorker.workerId,
        set: {
          name: dto.name?.trim() || dto.workerId,
          status,
          version: dto.version?.trim() || '',
          currentBatchId,
          lastHeartbeatAt: now,
          updatedAt: now,
        },
      });
  }

  private async touchWorker(
    workerId: string,
    status: 'online' | 'busy' | 'stopping',
    currentBatchId: string | null,
  ): Promise<void> {
    const now = new Date();
    await this.db
      .update(testWorker)
      .set({
        status,
        currentBatchId,
        lastHeartbeatAt: now,
        updatedAt: now,
      })
      .where(eq(testWorker.workerId, workerId));
  }

  private claimResponse(batch: TestBatchRow): TestWorkerClaimResponse {
    const modelMeta = parseBatchModelMeta(batch.modelMeta);
    const job: TestWorkerJob = {
      batchId: batch.id,
      attempt: batch.attempt,
      caseSeqs: Array.isArray(batch.caseSeqs)
        ? batch.caseSeqs.filter((item): item is number => typeof item === 'number')
        : [],
      resumeFromSeq:
        batch.resumeFromSeq ??
        (batch.completedCount > 0
          ? batch.completedCount + 1
          : batch.attempt > 1
            ? batch.currentSeq ?? 1
            : null),
      total: batch.total,
      siteKey: batch.siteKey,
      safety: batch.safety === 'controlled' ? 'controlled' : 'readonly',
      targetModel: modelMeta?.targetModel,
      targetReasoningEffort: modelMeta?.targetReasoningEffort,
      site: {
        baseUrl: process.env.BASE_URL ?? '',
        loginUser: process.env.LOGIN_USER ?? '',
        loginPass: process.env.LOGIN_PASS ?? '',
      },
    };
    return {
      job,
      leaseSeconds: WORKER_LEASE_SECONDS,
      heartbeatIntervalSec: WORKER_HEARTBEAT_SECONDS,
    };
  }

  private emptyClaim(): TestWorkerClaimResponse {
    return {
      job: null,
      leaseSeconds: WORKER_LEASE_SECONDS,
      heartbeatIntervalSec: WORKER_HEARTBEAT_SECONDS,
    };
  }
}
