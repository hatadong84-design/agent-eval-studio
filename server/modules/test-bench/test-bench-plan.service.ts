import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import {
  DRIZZLE_DATABASE,
  type PostgresJsDatabase,
} from '@server/platform-core';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type {
  StartTestPlanRequest,
  TestPlan,
  TestPlanSegment,
} from '@shared/api.interface';
import {
  isInfraReasonCode,
  isTestALevel,
  isTestPlanStatus,
  isTestSafety,
} from '@shared/api.interface';
import { testBatch, testPlan } from '../../database/schema';
import { mapBatchProgress } from './test-bench.mapper';
import { TestBenchService } from './test-bench.service';

const logger = new Logger('TestBenchPlan');

const MAX_CASES = 500;
const MAX_SEGMENT_SIZE = 5;
const TICK_INTERVAL_MS = 15_000;
const BUSY_STATUSES = ['queued', 'running', 'stopping'];
const ACTIVE_STATUSES = ['queued', 'running'] as const;

interface SegmentPlan {
  index: number;
  round: number;
  seqs: number[];
}

type PlanRow = typeof testPlan.$inferSelect;
type BatchRow = typeof testBatch.$inferSelect;

const numberArray = (value: unknown): number[] =>
  Array.isArray(value)
    ? value.filter((item): item is number => typeof item === 'number')
    : [];

const iso = (value: Date | null): string | null =>
  value ? value.toISOString() : null;

/** 段 = caseSeqs 的连续切片，按轮次重复；同一计划固定创建时的用例快照 */
export const computeSegments = (
  caseSeqs: number[],
  segmentSize: number,
  rounds: number,
): SegmentPlan[] => {
  if (caseSeqs.length === 0 || segmentSize <= 0 || rounds <= 0) {
    return [];
  }
  const perRound = Math.ceil(caseSeqs.length / segmentSize);
  const segments: SegmentPlan[] = [];
  for (let index = 0; index < perRound * rounds; index += 1) {
    const round = Math.floor(index / perRound);
    const offset = (index % perRound) * segmentSize;
    segments.push({
      index,
      round,
      seqs: caseSeqs.slice(offset, offset + segmentSize),
    });
  }
  return segments;
};

@Injectable()
export class TestBenchPlanService implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;

  private readonly ticking = new Set<string>();

  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    private readonly batches: TestBenchService,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => {
      void this.tickActive();
    }, TICK_INTERVAL_MS);
    this.timer.unref();
    void this.tickActive();
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
    }
  }

  async listPlans(): Promise<TestPlan[]> {
    const rows = await this.db
      .select()
      .from(testPlan)
      .orderBy(desc(testPlan.createdAt))
      .limit(20);
    return rows.map((row) => this.toView(row, null));
  }

  async getPlan(planId: string): Promise<TestPlan> {
    const [row] = await this.db
      .select()
      .from(testPlan)
      .where(eq(testPlan.id, planId))
      .limit(1);
    if (!row) {
      throw new NotFoundException('计划不存在');
    }
    const batches = await this.db
      .select()
      .from(testBatch)
      .where(eq(testBatch.planId, planId));
    return this.toView(row, batches);
  }

  async createPlan(
    dto: StartTestPlanRequest,
    userId: string,
  ): Promise<TestPlan> {
    const requestedSeqs = numberArray(dto.caseSeqs);
    const scope =
      dto.scope ?? (requestedSeqs.length > 0 ? 'custom' : 'pending');
    const safety = dto.safety ?? 'readonly';
    const cases = await this.batches.selectBatchCases(
      requestedSeqs.length > 0 ? requestedSeqs : undefined,
      scope,
      MAX_CASES,
      safety === 'controlled' && dto.confirmedA === true,
    );
    if (cases.length === 0) {
      throw new BadRequestException(
        '当前范围内没有可执行用例，先同步用例库或调整筛选条件',
      );
    }
    const seqs = cases.map((item) => item.seq);
    const hasA = cases.some((item) => isTestALevel(item.riskLevel));
    if (hasA && safety !== 'controlled') {
      throw new BadRequestException(
        '所选范围含 A 级用例，必须选择“含 A 级操作”并完成确认',
      );
    }
    if (hasA && dto.confirmedA !== true) {
      throw new BadRequestException('A 级操作会真实下发，请先勾选确认后再发起');
    }
    const segmentSize = Math.min(
      Math.max(1, dto.segmentSize ?? MAX_SEGMENT_SIZE),
      MAX_SEGMENT_SIZE,
    );
    const rounds = Math.min(Math.max(1, dto.rounds ?? 1), 20);
    const maxAutoResume = Math.min(Math.max(0, dto.maxAutoResume ?? 2), 5);
    const name =
      (dto.name ?? '').trim() ||
      `长跑计划 ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`;
    const [duplicated] = await this.db
      .select()
      .from(testPlan)
      .where(
        and(
          eq(testPlan.name, name),
          inArray(testPlan.status, [...ACTIVE_STATUSES]),
        ),
      )
      .limit(1);
    if (duplicated) {
      return this.getPlan(duplicated.id);
    }
    const id = crypto.randomUUID();
    await this.db.insert(testPlan).values({
      id,
      name,
      siteKey: 'default',
      status: 'queued',
      scope,
      caseSeqs: seqs,
      segmentSize,
      rounds,
      total: seqs.length * rounds,
      safety,
      error: '',
      aConfirmed: hasA && dto.confirmedA === true,
      maxAutoResume,
      createdBy: userId,
    });
    logger.log(
      `计划 ${id} 已创建：${seqs.length} 条 × ${rounds} 轮，每段 ${segmentSize} 条`,
    );
    return this.getPlan(id);
  }

  async startPlan(planId: string): Promise<TestPlan> {
    const [row] = await this.db
      .select()
      .from(testPlan)
      .where(eq(testPlan.id, planId))
      .limit(1);
    if (!row) {
      throw new NotFoundException('计划不存在');
    }
    if (['completed', 'cancelled'].includes(row.status)) {
      throw new BadRequestException('已完成或已取消的计划不能再次启动');
    }
    await this.db
      .update(testPlan)
      .set({
        status: 'running',
        stopRequested: false,
        error: '',
        startedAt: row.startedAt ?? new Date(),
        updatedAt: new Date(),
      })
      .where(eq(testPlan.id, planId));
    await this.tick(planId);
    return this.getPlan(planId);
  }

  async pausePlan(
    planId: string,
    mode: 'now' | 'graceful',
  ): Promise<TestPlan> {
    const [row] = await this.db
      .select()
      .from(testPlan)
      .where(eq(testPlan.id, planId))
      .limit(1);
    if (!row) {
      throw new NotFoundException('计划不存在');
    }
    await this.db
      .update(testPlan)
      .set({
        status: 'paused',
        stopRequested: mode === 'now',
        updatedAt: new Date(),
      })
      .where(eq(testPlan.id, planId));
    if (mode === 'now' && row.currentBatchId) {
      await this.safeStopBatch(row.currentBatchId, row.createdBy);
    }
    return this.getPlan(planId);
  }

  async cancelPlan(planId: string): Promise<TestPlan> {
    const [row] = await this.db
      .select()
      .from(testPlan)
      .where(eq(testPlan.id, planId))
      .limit(1);
    if (!row) {
      throw new NotFoundException('计划不存在');
    }
    if (row.currentBatchId) {
      await this.safeStopBatch(row.currentBatchId, row.createdBy);
    }
    await this.db
      .update(testPlan)
      .set({
        status: 'cancelled',
        stopRequested: true,
        currentBatchId: null,
        finishedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(testPlan.id, planId));
    return this.getPlan(planId);
  }

  /** 当前活跃计划摘要，供状态条与页面横幅展示 */
  async activeSummary(): Promise<{
    id: string;
    name: string;
    status: string;
    completed: number;
    total: number;
  } | null> {
    const [row] = await this.db
      .select()
      .from(testPlan)
      .where(inArray(testPlan.status, [...ACTIVE_STATUSES]))
      .orderBy(desc(testPlan.createdAt))
      .limit(1);
    if (!row) {
      return null;
    }
    return {
      id: row.id,
      name: row.name,
      status: row.status,
      completed: row.completedCount,
      total: row.total,
    };
  }

  async tickActive(): Promise<void> {
    const rows = await this.db
      .select({ id: testPlan.id })
      .from(testPlan)
      .where(eq(testPlan.status, 'running'));
    for (const row of rows) {
      await this.tick(row.id);
    }
  }

  /** 推进计划：当前段在跑就等，跑完推进，基础设施失败则自动续跑 */
  async tick(planId: string): Promise<void> {
    if (this.ticking.has(planId)) {
      return;
    }
    this.ticking.add(planId);
    try {
      await this.advance(planId);
    } catch (error) {
      logger.error(
        `计划 ${planId} 推进失败：${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    } finally {
      this.ticking.delete(planId);
    }
  }

  private async advance(planId: string): Promise<void> {
    const [plan] = await this.db
      .select()
      .from(testPlan)
      .where(eq(testPlan.id, planId))
      .limit(1);
    if (!plan || plan.status !== 'running') {
      return;
    }
    const segments = computeSegments(
      numberArray(plan.caseSeqs),
      plan.segmentSize,
      plan.rounds,
    );
    if (plan.currentBatchId) {
      const [batch] = await this.db
        .select()
        .from(testBatch)
        .where(eq(testBatch.id, plan.currentBatchId))
        .limit(1);
      if (!batch) {
        await this.db
          .update(testPlan)
          .set({ currentBatchId: null, updatedAt: new Date() })
          .where(eq(testPlan.id, planId));
        return;
      }
      if (BUSY_STATUSES.includes(batch.status)) {
        return;
      }
      if (batch.status === 'completed') {
        await this.finishSegment(plan, batch, segments.length);
        return;
      }
      const attempts = batch.attempt ?? 0;
      const infra = isInfraReasonCode(batch.reasonCode);
      if (infra && attempts < plan.maxAutoResume) {
        logger.log(
          `计划 ${planId} 第 ${plan.currentSegmentIndex} 段 ${batch.reasonCode} 自动续跑（已尝试 ${attempts} 次）`,
        );
        await this.safeResumeBatch(batch.id, plan.createdBy);
        return;
      }
      await this.db
        .update(testPlan)
        .set({
          status: 'paused',
          error: infra
            ? `第 ${plan.currentSegmentIndex} 段已达自动续跑上限（${plan.maxAutoResume} 次），请人工处理`
            : `第 ${plan.currentSegmentIndex} 段执行失败：${
                batch.error || batch.reasonCode || batch.status
              }`,
          updatedAt: new Date(),
        })
        .where(eq(testPlan.id, planId));
      return;
    }
    if (plan.currentSegmentIndex >= segments.length) {
      await this.db
        .update(testPlan)
        .set({
          status: 'completed',
          finishedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(testPlan.id, planId));
      return;
    }
    await this.startSegment(plan, plan.currentSegmentIndex, segments);
  }

  private async finishSegment(
    plan: PlanRow,
    batch: BatchRow,
    segmentCount: number,
  ): Promise<void> {
    const nextIndex = plan.currentSegmentIndex + 1;
    const finished = nextIndex >= segmentCount;
    await this.db
      .update(testPlan)
      .set({
        completedCount: plan.completedCount + batch.completedCount,
        failedCount: plan.failedCount + batch.failedCount,
        currentSegmentIndex: nextIndex,
        currentBatchId: null,
        status: finished ? 'completed' : 'running',
        finishedAt: finished ? new Date() : null,
        stopRequested: false,
        updatedAt: new Date(),
      })
      .where(eq(testPlan.id, plan.id));
    if (!finished) {
      await this.tick(plan.id);
    }
  }

  private async startSegment(
    plan: PlanRow,
    segmentIndex: number,
    segments: SegmentPlan[],
  ): Promise<void> {
    const segment = segments[segmentIndex];
    if (!segment) {
      return;
    }
    const [existing] = await this.db
      .select({ id: testBatch.id })
      .from(testBatch)
      .where(
        and(
          eq(testBatch.planId, plan.id),
          eq(testBatch.planSegmentIndex, segmentIndex),
        ),
      )
      .limit(1);
    let batchId = existing?.id ?? '';
    if (!batchId) {
      try {
        const created = await this.batches.startBatch(
          {
            caseSeqs: segment.seqs,
            scope: 'custom',
            safety: plan.safety === 'controlled' ? 'controlled' : 'readonly',
            confirmedA: plan.aConfirmed,
            limit: segment.seqs.length,
          },
          plan.createdBy,
          'preview',
          { planId: plan.id, segmentIndex },
        );
        batchId = created.batchId;
      } catch (error) {
        const message =
          error instanceof Error ? error.message : String(error);
        await this.db
          .update(testPlan)
          .set({
            status: 'paused',
            error: `第 ${segmentIndex} 段启动失败：${message}`,
            updatedAt: new Date(),
          })
          .where(eq(testPlan.id, plan.id));
        return;
      }
    }
    await this.db
      .update(testPlan)
      .set({
        currentBatchId: batchId,
        currentSegmentIndex: segmentIndex,
        status: 'running',
        startedAt: plan.startedAt ?? new Date(),
        stopRequested: false,
        error: '',
        updatedAt: new Date(),
      })
      .where(eq(testPlan.id, plan.id));
  }

  private async safeStopBatch(batchId: string, userId: string): Promise<void> {
    try {
      await this.batches.stopBatch(batchId, userId);
    } catch (error) {
      logger.warn(
        `计划停止段批次 ${batchId} 失败：${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private async safeResumeBatch(
    batchId: string,
    userId: string,
  ): Promise<void> {
    try {
      await this.batches.resumeBatch(batchId, userId);
    } catch (error) {
      logger.warn(
        `计划自动续跑段批次 ${batchId} 失败：${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private toView(row: PlanRow, batches: BatchRow[] | null): TestPlan {
    const seqs = numberArray(row.caseSeqs);
    const segments = computeSegments(seqs, row.segmentSize, row.rounds);
    const byIndex = new Map<number, BatchRow>();
    for (const batch of batches ?? []) {
      if (typeof batch.planSegmentIndex === 'number') {
        byIndex.set(batch.planSegmentIndex, batch);
      }
    }
    const items: TestPlanSegment[] = segments.map((segment) => {
      const batch = byIndex.get(segment.index);
      const progress = batch ? mapBatchProgress(batch.progress) : null;
      const durationSec =
        batch?.startedAt && batch.finishedAt
          ? Math.round(
              (batch.finishedAt.getTime() - batch.startedAt.getTime()) / 1000,
            )
          : null;
      return {
        index: segment.index,
        round: segment.round,
        seqs: segment.seqs,
        batchId: batch?.id ?? null,
        status: batch
          ? (batch.status as TestPlanSegment['status'])
          : 'pending',
        completed: batch?.completedCount ?? 0,
        failed: batch?.failedCount ?? 0,
        attempt: batch?.attempt ?? 0,
        durationSec,
        memPeakAnonMb: progress?.memPeakAnonMb ?? null,
        executorBootId: progress?.executorBootId ?? null,
        reasonCode: batch?.reasonCode ?? '',
      };
    });
    return {
      id: row.id,
      name: row.name,
      siteKey: row.siteKey,
      status: isTestPlanStatus(row.status) ? row.status : 'failed',
      scope: row.scope,
      caseSeqs: seqs,
      segmentSize: row.segmentSize,
      rounds: row.rounds,
      total: row.total,
      completedCount: row.completedCount,
      failedCount: row.failedCount,
      currentSegmentIndex: row.currentSegmentIndex,
      currentBatchId: row.currentBatchId,
      maxAutoResume: row.maxAutoResume,
      safety: isTestSafety(row.safety) ? row.safety : 'readonly',
      aConfirmed: row.aConfirmed,
      stopRequested: row.stopRequested,
      error: row.error,
      startedAt: iso(row.startedAt),
      finishedAt: iso(row.finishedAt),
      createdAt: row.createdAt.toISOString(),
      segments: items,
    };
  }
}
