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
import { and, eq, inArray, ne } from 'drizzle-orm';
import { testBatch, testCase, testRun } from '../../database/schema';
import type { TestBatchStatus } from '@shared/api.interface';
import { TestBenchAiReviewService } from './test-bench-ai-review.service';
import { TestBenchBatchSummaryService } from './test-bench-batch-summary.service';
import { TestBenchPythonService } from './test-bench-python.service';
import { TestBenchReportService } from './test-bench-report.service';
import { TestBenchResultService } from './test-bench-result.service';
import { TestSiteLockService } from './test-site-lock.service';
import { mapBatchProgress, parseBatchModelMeta } from './test-bench.mapper';
import { ProbeEnvironmentService } from '../runtime-env/probe-environment.service';
import {
  sampleCgroupMemory,
  sampleProcessTreeMemory,
  type CgroupMemory,
} from '../../common/process-memory';
import type { BatchResultCounts, PythonBatchProcess } from './test-bench.types';
import { isInlineMode } from './test-executor-mode';
import { batchAttachmentsMapPath } from './test-bench-paths';

const logger = new Logger('TestBenchRunner');
const INLINE_LEASE_MS = 180_000;
const PREPARE_LEASE_MS = 300_000;
const CASE_HARD_TIMEOUT_MS = (() => {
  const raw = Number(process.env.TEST_CASE_HARD_TIMEOUT_SEC);
  return Number.isFinite(raw) && raw > 0 ? raw * 1000 : 360_000;
})();
const envNumber = (key: string, fallback: number): number => {
  const raw = Number(process.env[key]);
  return Number.isFinite(raw) && raw > 0 ? raw : fallback;
};
/** 内存闸门按 cgroup 匿名内存 / 上限判定，page cache 不参与 */
const MEM_SOFT_RATIO = (): number => envNumber('TEST_MEM_SOFT_RATIO', 0.65);
const MEM_HARD_RATIO = (): number => envNumber('TEST_MEM_HARD_RATIO', 0.82);
const NODE_RSS_LIMIT_MB = (): number => envNumber('TEST_NODE_RSS_LIMIT_MB', 450);
const RSS_WARN_MB = (): number => envNumber('TEST_EXEC_RSS_WARN_MB', 1200);
const RECYCLE_REQUEST_INTERVAL_MS = 30_000;

@Injectable()
export class TestBenchRunnerService {
  private readonly active = new Map<string, PythonBatchProcess>();
  private readonly preparing = new Set<string>();

  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    private readonly python: TestBenchPythonService,
    private readonly results: TestBenchResultService,
    private readonly lock: TestSiteLockService,
    private readonly environment: ProbeEnvironmentService,
    private readonly batchSummary: TestBenchBatchSummaryService,
    private readonly reports: TestBenchReportService,
    private readonly aiReview: TestBenchAiReviewService,
  ) {}

  isActive(batchId: string): boolean {
    return this.active.has(batchId) || this.preparing.has(batchId);
  }

  async start(batchId: string, userId: string, resume = false): Promise<void> {
    if (this.active.has(batchId)) {
      return;
    }
    const [batch] = await this.db
      .select()
      .from(testBatch)
      .where(eq(testBatch.id, batchId))
      .limit(1);
    if (!batch) {
      throw new NotFoundException('批次不存在');
    }
    if (['completed', 'failed', 'stopped', 'interrupted'].includes(batch.status)) {
      return;
    }

    const currentModelMeta = parseBatchModelMeta(batch.modelMeta);
    const clearedModelMeta = currentModelMeta ? { ...currentModelMeta } : null;
    if (clearedModelMeta) delete clearedModelMeta.switchError;
    const now = new Date();
    await this.db
      .update(testBatch)
      .set({
        status: 'running',
        ...(currentModelMeta?.switchError && clearedModelMeta
          ? { modelMeta: clearedModelMeta }
          : {}),
        startedAt: batch.startedAt ?? now,
        heartbeatAt: now,
        progress: {
          completed: 0,
          failed: 0,
          message: '准备执行依赖',
          executorBootId: this.environment.bootId,
          instanceChanged: this.environment.bootId !== batch.bootId,
        },
        updatedAt: now,
        // 依赖准备阶段就落租约：这一步可能秒级但也可能卡住，
        // 没有租约时实例一消失批次就永久停在 running，没人标 interrupted。
        ...(isInlineMode()
          ? {
              workerId: `inline:${batch.bootId.slice(0, 8)}`,
              leaseExpiresAt: new Date(now.getTime() + PREPARE_LEASE_MS),
            }
          : {}),
      })
      .where(eq(testBatch.id, batchId));
    let process: PythonBatchProcess;
    this.preparing.add(batchId);
    try {
      await this.python.ensureReady(false);
      const localBatch = await this.python.dumpBatch(batchId);
      // 本地批次库缺失（实例重启后临时目录被重建）时无法按断点续跑，退化为重新准备
      const useResume = Boolean(localBatch?.batch);
      if (resume && !useResume) {
        logger.warn(
          `批次 ${batchId} 续跑请求缺少本地批次库，按重新准备处理`,
        );
      }
      const caseSeqs = Array.isArray(batch.caseSeqs)
        ? batch.caseSeqs.filter((item): item is number => typeof item === 'number')
        : [];
      const caseRows =
        caseSeqs.length > 0
          ? await this.db
              .select()
              .from(testCase)
              .where(inArray(testCase.seq, caseSeqs))
          : [];
      if (!useResume && caseSeqs.length > 0) {
        await this.python.overlayCases(
          caseRows.map((row) => ({
            seq: row.seq,
            content: row.content,
            capability: row.capability,
            instr_type: row.instrType,
            category: row.category,
            history_result: row.historyResult,
            note: row.note,
            attachment: row.attachment,
            write_spec: JSON.stringify(row.writeSpec ?? {}),
            fact_spec: JSON.stringify(row.factSpec ?? {}),
            fingerprint: row.fingerprint,
            prev_fingerprint: row.prevFingerprint,
            risk_level: row.riskLevel,
            evidence_mode: row.evidenceMode,
            first_seen:
              row.firstSeen?.toISOString() ?? new Date().toISOString(),
            last_seen:
              row.lastSeen?.toISOString() ?? new Date().toISOString(),
            source: row.source || 'manual',
          })),
        );
      }
      if (caseSeqs.length > 0) {
        await this.python.prepareAttachments(
          batchId,
          caseRows.map((row) => ({
            seq: row.seq,
            attachment: row.attachment,
          })),
        );
      }
      await this.python.prepareBatchDatabase(batchId, caseSeqs, useResume);
      const modelMeta = parseBatchModelMeta(batch.modelMeta);
      process = this.python.spawnBatch(
        batchId,
        batch.total,
        useResume,
        batch.safety === 'controlled' ? 'controlled' : 'readonly',
        caseSeqs,
        batchAttachmentsMapPath(batchId),
        batch.writeBaseline ?? undefined,
        modelMeta?.targetModel,
        modelMeta?.targetReasoningEffort,
      );
    } catch (error) {
      this.preparing.delete(batchId);
      const message = this.python.redact(
        error instanceof Error ? error.message : String(error),
      );
      await this.finishBatch(batchId, 'failed', { completed: 0, failed: batch.total }, message);
      await this.lock.release(batchId);
      throw new BadRequestException(`执行器启动失败：${message}`);
    }

    this.active.set(batchId, process);
    this.preparing.delete(batchId);
    const spawnedAt = new Date();
    await this.db
      .update(testBatch)
      .set({
        status: 'running',
        stopRequested: false,
        startedAt: batch.startedAt ?? spawnedAt,
        heartbeatAt: spawnedAt,
        updatedAt: spawnedAt,
        ...(isInlineMode()
          ? {
              workerId: `inline:${batch.bootId.slice(0, 8)}`,
              leaseExpiresAt: new Date(spawnedAt.getTime() + INLINE_LEASE_MS),
            }
          : {}),
      })
      .where(eq(testBatch.id, batchId));

    void this.watch(batchId, userId, process, batch.bootId);
  }

  async stop(batchId: string, userId: string): Promise<void> {
    const [batch] = await this.db
      .select()
      .from(testBatch)
      .where(eq(testBatch.id, batchId))
      .limit(1);
    if (!batch) {
      throw new NotFoundException('批次不存在');
    }
    if (['completed', 'failed', 'stopped', 'interrupted'].includes(batch.status)) {
      return;
    }
    const process = this.active.get(batchId);
    if (!process) {
      await this.db
        .update(testBatch)
        .set({
          status: 'stopping',
          stopRequested: true,
          updatedAt: new Date(),
        })
        .where(eq(testBatch.id, batchId));
      const leaseExpired =
        batch.leaseExpiresAt === null ||
        batch.leaseExpiresAt.getTime() < Date.now();
      if (leaseExpired) {
        await this.results.markRemainingStopped(
          batchId,
          batch.createdBy,
          '执行实例已不在，停止请求无法送达；已完成条目保留',
        );
        await this.finishBatch(
          batchId,
          'interrupted',
          { completed: batch.completedCount, failed: batch.failedCount },
          '执行实例已不在，停止请求无法送达；可续跑',
        );
        await this.lock.release(batchId);
      }
      return;
    }
    await this.db
      .update(testBatch)
      .set({
        status: 'stopping',
        stopRequested: true,
        updatedAt: new Date(),
      })
      .where(eq(testBatch.id, batchId));
    await this.python.killProcessGroup(process.child);
  }

  async resume(batchId: string, userId: string): Promise<void> {
    const [batch] = await this.db
      .select()
      .from(testBatch)
      .where(eq(testBatch.id, batchId))
      .limit(1);
    if (!batch) {
      throw new NotFoundException('批次不存在');
    }
    if (this.active.has(batchId)) {
      throw new ConflictException('批次正在执行中');
    }
    const resumable = ['stopped', 'failed', 'interrupted'].includes(batch.status);
    const orphanQueued =
      batch.status === 'queued' &&
      !this.active.has(batchId) &&
      batch.completedCount < batch.total &&
      (!batch.leaseExpiresAt || batch.leaseExpiresAt.getTime() <= Date.now());
    if (!resumable && !orphanQueued) {
      throw new BadRequestException('只有已停止或失败的批次可以续跑');
    }
    const previousStatus = batch.status;
    const acquired = await this.lock.acquire(batchId, batch.bootId);
    if (!acquired) {
      throw new ConflictException('同一站点已有执行 job，等它结束再续跑');
    }
    await this.db
      .update(testBatch)
      .set({
        status: 'queued',
        stopRequested: false,
        error: null,
        reasonCode: '',
        finishedAt: null,
        heartbeatAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(testBatch.id, batchId));
    try {
      await this.start(batchId, userId, true);
    } catch (error) {
      const message = this.python.redact(
        error instanceof Error ? error.message : String(error),
      );
      await this.recoverQueuedResume(batchId, previousStatus, message);
      throw error;
    }
    const [after] = await this.db
      .select({ status: testBatch.status })
      .from(testBatch)
      .where(eq(testBatch.id, batchId))
      .limit(1);
    if (after?.status === 'queued') {
      await this.recoverQueuedResume(batchId, previousStatus, '执行器未启动');
      throw new ConflictException('执行器未启动，续跑未生效，请稍后重试');
    }
  }

  private async recoverQueuedResume(
    batchId: string,
    previousStatus: string,
    message: string,
  ): Promise<void> {
    const fallback = previousStatus === 'queued' ? 'interrupted' : previousStatus;
    await this.db
      .update(testBatch)
      .set({
        status: fallback,
        error: `续跑未启动：${message}`,
        finishedAt: new Date(),
        leaseExpiresAt: null,
        updatedAt: new Date(),
      })
      .where(and(eq(testBatch.id, batchId), eq(testBatch.status, 'queued')));
    await this.lock.release(batchId);
  }

  private async watch(
    batchId: string,
    userId: string,
    process: PythonBatchProcess,
    createdBootId: string,
  ): Promise<void> {
    let completed = 0;
    let failed = 0;
    let currentSeq: number | null = null;
    let tick = 0;
    let lockLost = false;
    let persisting = false;
    let lastPersisted = 0;
    let killing = false;
    let hardTimeoutSeq: number | null = null;
    let rssPeakMb = 0;
    let lastSampleAt: string | undefined;
    let lastCaseSeq: number | undefined;
    let lastFinishedSeq: number | undefined;
    let lastCaseMs: number | undefined;
    let caseStartedAt = Date.now();
    let sampling = false;
    let memInfo: CgroupMemory | null = null;
    let memPeakAnonMb = 0;
    let nodeRssMb = 0;
    let memWarn = '';
    let hardGateReason = '';
    let lastRecycleAt = 0;
    const interval = setInterval(() => {
      void (async () => {
        tick += 1;
        if (tick % 2 === 0 && !sampling) {
          sampling = true;
          try {
            memInfo = await sampleCgroupMemory();
            nodeRssMb =
              Math.round(
                (globalThis.process.memoryUsage().rss / (1024 * 1024)) * 10,
              ) / 10;
            if (memInfo.limitMb > 0) {
              memPeakAnonMb = Math.max(memPeakAnonMb, memInfo.anonMb);
            }
            if (tick % 5 === 0) {
              const sample = await sampleProcessTreeMemory(process.child.pid);
              if (sample) {
                rssPeakMb = Math.max(rssPeakMb, sample.totalRssMb);
                lastSampleAt = new Date().toISOString();
                if (memInfo.limitMb <= 0 && sample.totalRssMb >= RSS_WARN_MB() && !memWarn) {
                  memWarn = `未读到 cgroup，按进程树 RSS ${sample.totalRssMb} MB 观察（含共享页，仅告警不中止）`;
                  logger.warn(`批次 ${batchId} ${memWarn}`);
                }
              }
            }
            if (!killing) {
              hardGateReason = this.hardGate(memInfo, nodeRssMb);
              if (hardGateReason) {
                killing = true;
                logger.error(`批次 ${batchId} ${hardGateReason}，终止执行器`);
                await this.python.killProcessGroup(process.child);
              } else if (this.softGate(memInfo)) {
                const now = Date.now();
                if (now - lastRecycleAt > RECYCLE_REQUEST_INTERVAL_MS) {
                  lastRecycleAt = now;
                  const written = await this.python.requestMemoryRecycle(batchId);
                  if (written) {
                    logger.log(
                      `批次 ${batchId} 匿名内存 ${memInfo.anonMb}/${memInfo.limitMb} MB 达到软阈值，已请求会话回收`,
                    );
                  }
                }
              }
            }
          } catch (error) {
            logger.debug(
              `批次 ${batchId} 内存采样失败`,
              error instanceof Error ? error.message : String(error),
            );
          } finally {
            sampling = false;
          }
        }
        const progress = await this.python.readProgress(batchId);
        if (progress) {
          completed = Array.isArray(progress.completed)
            ? progress.completed.length
            : Number(progress.completed ?? 0);
          failed = Array.isArray(progress.failed)
            ? progress.failed.length
            : Number(progress.failed ?? 0);
          currentSeq =
            typeof progress.current_seq === 'number'
              ? progress.current_seq
              : currentSeq;
          if (currentSeq !== null && currentSeq !== lastCaseSeq) {
            if (lastCaseSeq !== undefined) {
              lastFinishedSeq = lastCaseSeq;
              lastCaseMs = Date.now() - caseStartedAt;
            }
            lastCaseSeq = currentSeq;
            caseStartedAt = Date.now();
          }
          await this.db
            .update(testBatch)
            .set({
              completedCount: completed,
              failedCount: failed,
              currentSeq,
              progress: {
                currentSeq: currentSeq ?? undefined,
                completed,
                failed,
                message:
                  typeof progress.last_status === 'string'
                    ? progress.last_status
                    : undefined,
                percent:
                  totalPercent(completed + failed, progress.planned, batchTotal(progress)),
                executorBootId: this.environment.bootId,
                instanceChanged: this.environment.bootId !== createdBootId,
                rssPeakMb: rssPeakMb > 0 ? rssPeakMb : undefined,
                memPeakAnonMb: memPeakAnonMb > 0 ? memPeakAnonMb : undefined,
                memAnonMb: memInfo?.anonMb,
                memCurrentMb: memInfo?.currentMb,
                memLimitMb: memInfo?.limitMb,
                memSource: memInfo?.source,
                nodeRssMb: nodeRssMb > 0 ? nodeRssMb : undefined,
                memWarn: memWarn || undefined,
                recycles:
                  typeof progress.recycles === 'number'
                    ? progress.recycles
                    : undefined,
                lastSampleAt,
                lastCaseSeq: lastFinishedSeq,
                lastCaseMs,
                caseStartedAt:
                  lastCaseSeq === undefined
                    ? undefined
                    : new Date(caseStartedAt).toISOString(),
              },
              heartbeatAt: new Date(),
              updatedAt: new Date(),
            })
            .where(eq(testBatch.id, batchId));
          if (currentSeq !== null) {
            await this.db
              .update(testRun)
              .set({ status: 'running', startedAt: new Date(), updatedAt: new Date() })
              .where(
                and(
                  eq(testRun.batchId, batchId),
                  eq(testRun.seq, currentSeq),
                  eq(testRun.status, 'queued'),
              ),
            );
          }
        }
        if (isInlineMode() && tick % 5 === 0) {
          await this.db
            .update(testBatch)
            .set({
              leaseExpiresAt: new Date(Date.now() + INLINE_LEASE_MS),
              heartbeatAt: new Date(),
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(testBatch.id, batchId),
                inArray(testBatch.status, ['running', 'stopping']),
              ),
            );
        }
        if (!killing) {
          const [state] = await this.db
            .select({ stopRequested: testBatch.stopRequested })
            .from(testBatch)
            .where(eq(testBatch.id, batchId))
            .limit(1);
          if (state?.stopRequested) {
            killing = true;
            logger.log(`批次 ${batchId} 收到停止请求，终止执行器`);
            await this.python.killProcessGroup(process.child);
          }
        }
        const done = completed + failed;
        if (done > lastPersisted && !persisting) {
          persisting = true;
          try {
            const previous = lastPersisted;
            const counts = await this.results.persist(batchId, userId);
            lastPersisted = counts.completed + counts.failed;
            if (lastPersisted > previous) {
              this.aiReview.scheduleAutoReview(batchId, userId);
            }
          } catch (error) {
            logger.warn(
              `批次 ${batchId} 逐条 checkpoint 失败`,
              error instanceof Error ? error.message : String(error),
            );
          } finally {
            persisting = false;
          }
        }
        if (
          isInlineMode() &&
          !killing &&
          caseStartedAt > 0 &&
          Date.now() - caseStartedAt > CASE_HARD_TIMEOUT_MS
        ) {
          hardTimeoutSeq = currentSeq;
          killing = true;
          logger.error(
            `批次 ${batchId} 第 ${currentSeq ?? '?'} 条超过 ${
              CASE_HARD_TIMEOUT_MS / 1000
            }s 无进展，终止执行器`,
          );
          await this.python.killProcessGroup(process.child);
        }
        if (tick % 5 === 0) {
          const renewed = await this.lock.renew(batchId);
          if (!renewed) {
            lockLost = true;
            logger.error(`批次 ${batchId} 的站点锁已失效，终止执行`);
            await this.python.killProcessGroup(process.child);
          }
        }
      })();
    }, 1000);

    const exitCode = await new Promise<number | null>((resolveExit) => {
      process.child.once('exit', (code) => resolveExit(code));
      process.child.once('error', (error) => {
        logger.error(`批次 ${batchId} 执行器启动异常`, error.message);
        resolveExit(null);
      });
    });
    clearInterval(interval);

    try {
      await this.python.judgeBatch(batchId);
      const counts = await this.results.persist(batchId, userId);
      completed = counts.completed;
      failed = counts.failed;
      this.aiReview.scheduleAutoReview(batchId, userId);
      const [batch] = await this.db
        .select()
        .from(testBatch)
        .where(eq(testBatch.id, batchId))
        .limit(1);
      if (!batch) return;
      const latestProgress = await this.python.readProgress(batchId);
      const modelSwitchError =
        typeof latestProgress?.model_switch_error === 'string'
          ? latestProgress.model_switch_error.trim()
          : '';
      if (modelSwitchError) {
        await this.recordModelSwitchError(batchId, modelSwitchError);
        await this.finishBatch(
          batchId,
          'failed',
          { completed, failed: Math.max(failed, batch.total - completed) },
          modelSwitchError,
          'model_switch_failed',
        );
      } else if (batch.stopRequested) {
        await this.results.markRemainingStopped(batchId, userId);
        await this.finishBatch(
          batchId,
          'stopped',
          { completed, failed: Math.max(failed, batch.total - completed) },
          null,
          'stopped_by_user',
        );
      } else if (exitCode === 0 && completed + failed >= batch.total) {
        await this.recordModelSwitchError(batchId, '');
        await this.finishBatch(batchId, 'completed', { completed, failed }, null);
      } else if (lockLost) {
        await this.finishBatch(
          batchId,
          'failed',
          { completed, failed: Math.max(failed, batch.total - completed) },
          '站点锁已失效，执行已终止',
          'lease_expired',
        );
      } else if (hardGateReason) {
        await this.finishBatch(
          batchId,
          'failed',
          { completed, failed: Math.max(failed, batch.total - completed) },
          `${hardGateReason}；停在 seq ${currentSeq ?? '未知'}；已完成条目保留，可续跑`,
          'resource_exhausted',
        );
      } else {
        const logTail = await this.python.readLogTail(batchId);
        await this.finishBatch(
          batchId,
          'failed',
          { completed, failed: Math.max(failed, batch.total - completed) },
          hardTimeoutSeq === null
            ? logTail || `执行器退出码 ${exitCode ?? 'unknown'}`
            : `单条第 ${hardTimeoutSeq} 条超过 ${
                CASE_HARD_TIMEOUT_MS / 1000
              }s 无进展，已终止执行器；已完成条目保留，可续跑`,
          hardTimeoutSeq === null ? '' : 'hard_timeout',
        );
      }
    } finally {
      this.active.delete(batchId);
      await this.lock.release(batchId);
      await this.python.cleanupAuthState();
    }
  }

  /** 硬件止损：保 Node 存活优先，其次 cgroup 匿名内存比例 */
  private hardGate(mem: CgroupMemory, nodeRss: number): string {
    const nodeLimit = NODE_RSS_LIMIT_MB();
    if (nodeRss >= nodeLimit) {
      return `内存止损：Node 进程 ${nodeRss} MB 达到应用存活线 ${nodeLimit} MB`;
    }
    const ratio = MEM_HARD_RATIO();
    if (mem.limitMb > 0 && mem.anonMb > 0 && mem.anonMb / mem.limitMb >= ratio) {
      return `内存止损：匿名内存 ${mem.anonMb} MB / 上限 ${
        mem.limitMb
      } MB（阈值 ${Math.round(ratio * 100)}%）`;
    }
    return '';
  }

  /** 软阈值：只请求会话回收，不打断当前条 */
  private softGate(mem: CgroupMemory): boolean {
    if (mem.limitMb <= 0 || mem.anonMb <= 0) {
      return false;
    }
    return mem.anonMb / mem.limitMb >= MEM_SOFT_RATIO();
  }

  private async recordModelSwitchError(
    batchId: string,
    message: string,
  ): Promise<void> {
    const [row] = await this.db
      .select({ modelMeta: testBatch.modelMeta })
      .from(testBatch)
      .where(eq(testBatch.id, batchId))
      .limit(1);
    if (!row) return;
    const current = parseBatchModelMeta(row.modelMeta) ?? {};
    if (!message && !current.switchError) return;
    const nextModelMeta = { ...current };
    if (message) nextModelMeta.switchError = message;
    else delete nextModelMeta.switchError;
    await this.db
      .update(testBatch)
      .set({
        modelMeta: nextModelMeta,
        updatedAt: new Date(),
      })
      .where(eq(testBatch.id, batchId));
  }

  private async finishBatch(
    batchId: string,
    status: TestBatchStatus,
    counts: BatchResultCounts,
    error: string | null,
    reasonCode = '',
  ): Promise<void> {
    const [current] = await this.db
      .select({
        progress: testBatch.progress,
        createdBy: testBatch.createdBy,
      })
      .from(testBatch)
      .where(eq(testBatch.id, batchId))
      .limit(1);
    const observed = mapBatchProgress(current?.progress);
    const latest = await this.python.readProgress(batchId);
    const recycles =
      latest && typeof latest.recycles === 'number'
        ? latest.recycles
        : observed.recycles;
    await this.db
      .update(testBatch)
      .set({
        leaseExpiresAt: null,
        reasonCode,
        updatedAt: new Date(),
      })
      .where(eq(testBatch.id, batchId));
    await this.results.updateBatchCounts(batchId, status, counts, {
      error,
      finished: true,
      progress: {
        ...observed,
        completed: counts.completed,
        failed: counts.failed,
        message: status,
        recycles,
      },
    });
    if (status === 'completed' || status === 'failed') {
      const createdBy = current?.createdBy ?? null;
      void (async () => {
        await this.batchSummary.generateAuto(batchId);
        await this.reports.generateAuto(batchId, createdBy);
      })();
      if (createdBy) {
        this.aiReview.scheduleAutoReview(batchId, createdBy);
      }
    }
  }
}

function batchTotal(progress: Record<string, unknown>): number {
  return Array.isArray(progress.planned) ? progress.planned.length : 0;
}

function totalPercent(done: number, planned: unknown, total: number): number {
  const size = total || (Array.isArray(planned) ? planned.length : 0);
  if (size <= 0) return 0;
  return Math.min(100, Math.round((done / size) * 100));
}
