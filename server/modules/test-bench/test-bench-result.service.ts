import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  DRIZZLE_DATABASE,
  type PostgresJsDatabase,
} from '@server/platform-core';
import { and, eq, inArray } from 'drizzle-orm';
import {
  testBatch,
  testCase,
  testJudgment,
  testReadback,
  testRun,
} from '../../database/schema';
import {
  isTestVerdict,
  type TestBatchProgress,
  type TestRunTrace,
  type TestBatchStatus,
  type TestWorkerResultRequest,
  type TestWorkerResultResponse,
} from '@shared/api.interface';
import type { BatchResultCounts, LocalBatchDump, LocalRunRow } from './test-bench.types';
import { TestBenchArtifactService } from './test-bench-artifact.service';
import { TestBenchPythonService } from './test-bench-python.service';
import {
  JUDGE_RULE_VERSION,
  buildFinalPatch,
} from './test-bench-final-verdict';
import { parseBatchModelMeta } from './test-bench.mapper';
import { normalizeTrace } from './test-bench-trace';

const logger = new Logger('TestBenchResult');

const parseDate = (value: string): Date | null => {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

@Injectable()
export class TestBenchResultService {
  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    private readonly python: TestBenchPythonService,
    private readonly artifacts: TestBenchArtifactService,
  ) {}

  async persist(batchId: string, userId: string): Promise<BatchResultCounts> {
    const dump = await this.python.dumpBatch(batchId);
    if (!dump) {
      return { completed: 0, failed: 0 };
    }
    const [batchRow] = await this.db
      .select({
        runType: testBatch.runType,
        modelMeta: testBatch.modelMeta,
      })
      .from(testBatch)
      .where(eq(testBatch.id, batchId))
      .limit(1);
    const skipCaseStatus = batchRow?.runType === 'dev_test';
    const runs = await this.db
      .select()
      .from(testRun)
      .where(eq(testRun.batchId, batchId));
    const bySeq = new Map(runs.map((row) => [row.seq, row]));
    const localJudgments = new Map(
      dump.judgments.map((row) => [Number(row.run_id), row]),
    );
    let completed = 0;
    let failed = 0;

    for (const local of dump.runs) {
      const run = bySeq.get(Number(local.seq));
      if (!run) continue;
      const status = this.mapRunStatus(local);
      if (status === 'completed') completed += 1;
      if (status === 'failed') failed += 1;
      const answerMs = Math.max(0, Math.round(Number(local.answer_sec ?? 0) * 1000));
      const localMetrics = isRecord(local.metrics) ? local.metrics : null;
      const existingMetrics = isRecord(run.metrics) ? run.metrics : {};
      const trace = localMetrics
        ? normalizeTrace(localMetrics.trace)
        : null;
      const metrics = {
        ...existingMetrics,
        loginReused: Boolean(local.login_reused),
        contextSwitch: Boolean(local.context_switch),
        ...(trace ? { trace } : {}),
      };
      if (trace) {
        await this.updateBatchActualModel(batchId, trace, userId);
      }
      await this.db
        .update(testRun)
        .set({
          status,
          answer: this.python.redact(local.answer ?? ''),
          answerMs,
          durationMs: answerMs,
          turns: Number(local.turns ?? 1),
          prevSeq: local.prev_seq ?? null,
          stateBeforeSha: local.state_before_sha ?? '',
          stateAfterSha: local.state_after_sha ?? '',
          stateChanged:
            local.state_changed === null || local.state_changed === undefined
              ? null
              : Boolean(local.state_changed),
          shots: Array.isArray(local.shots) ? local.shots : [],
          metrics,
          error: this.python.redact(local.error ?? ''),
          startedAt: parseDate(local.started_at),
          finishedAt: parseDate(local.finished_at),
          updatedAt: new Date(),
          updatedBy: userId,
        })
        .where(eq(testRun.id, run.id));

      const judgment = localJudgments.get(Number(local.id));
      if (judgment) {
        const autoVerdict = isTestVerdict(judgment.auto_verdict)
          ? judgment.auto_verdict
          : 'not_judged';
        const autoReason = this.python.redact(judgment.auto_reason ?? '');
        const [saved] = await this.db
          .insert(testJudgment)
          .values({
            runId: run.id,
            seq: run.seq,
            autoVerdict,
            autoLayer: judgment.auto_layer ?? '',
            autoRule: judgment.auto_rule ?? '',
            autoReason,
            autoRuleVersion: JUDGE_RULE_VERSION,
            judgedAt: parseDate(judgment.judged_at),
            finalVerdict: autoVerdict,
            finalSource: autoVerdict === 'not_judged' ? 'none' : 'rule',
            finalReason: autoReason,
            createdBy: userId,
          })
          .onConflictDoUpdate({
            target: testJudgment.runId,
            set: {
              autoVerdict,
              autoLayer: judgment.auto_layer ?? '',
              autoRule: judgment.auto_rule ?? '',
              autoReason,
              autoRuleVersion: JUDGE_RULE_VERSION,
              judgedAt: parseDate(judgment.judged_at),
              updatedAt: new Date(),
              updatedBy: userId,
            },
          })
          .returning();
        if (saved) {
          const finalPatch = buildFinalPatch(saved);
          if (
            saved.finalVerdict !== finalPatch.finalVerdict ||
            saved.finalSource !== finalPatch.finalSource ||
            saved.finalReason !== finalPatch.finalReason
          ) {
            await this.db
              .update(testJudgment)
              .set({
                ...finalPatch,
                updatedAt: new Date(),
                updatedBy: userId,
              })
              .where(eq(testJudgment.runId, run.id));
          }
        }
      }

      await this.artifacts.replaceRunArtifacts(run.id, local.shots ?? [], userId);
      if (!skipCaseStatus) {
        await this.db
          .update(testCase)
          .set({
            status: status === 'completed' ? 'completed' : 'failed',
            updatedAt: new Date(),
            updatedBy: userId,
          })
          .where(eq(testCase.seq, run.seq));
      }
    }

    if (dump.readbacks?.length) {
      for (const readback of dump.readbacks) {
        await this.upsertReadback(batchId, Number(readback.seq), readback, userId);
        const fact = readback.fact_check;
        if (
          typeof fact === 'object' &&
          fact !== null &&
          !Array.isArray(fact) &&
          Object.keys(fact).length > 0
        ) {
          const pgRun = bySeq.get(Number(readback.seq));
          if (pgRun) {
            const factStatus = (fact as Record<string, unknown>).status;
            const factReason =
              typeof (fact as Record<string, unknown>).reason === 'string'
                ? String((fact as Record<string, unknown>).reason)
                : '';
            await this.db
              .update(testJudgment)
              .set({
                factCheck: fact,
                ...(factStatus === 'mismatch'
                  ? {
                      finalVerdict: 'fail',
                      finalSource: 'fact',
                      finalReason: `硬事实冲突：${factReason}`,
                    }
                  : {}),
                updatedAt: new Date(),
                ...(userId ? { updatedBy: userId } : {}),
              })
              .where(eq(testJudgment.runId, pgRun.id));
          }
        }
      }
    }
    const meta = this.parseBatchMeta(dump.batch.meta_json);
    const restoreStatus = meta.restore_status;
    if (restoreStatus === 'confirmed' || restoreStatus === 'failed') {
      await this.db
        .update(testBatch)
        .set({
          restoreStatus,
          restoreCheckedAt: new Date(),
          updatedAt: new Date(),
          ...(userId ? { updatedBy: userId } : {}),
        })
        .where(eq(testBatch.id, batchId));
    }

    logger.log(
      `批次 ${batchId} 结果同步完成：完成 ${completed} 条，失败 ${failed} 条`,
    );
    return { completed, failed };
  }

  private parseBatchMeta(value: string | undefined): Record<string, unknown> {
    if (!value) return {};
    try {
      const parsed = JSON.parse(value) as unknown;
      return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }

  async markRemainingStopped(
    batchId: string,
    userId: string | null,
    message = '批次已停止，未执行',
  ): Promise<void> {
    const now = new Date();
    const patch: Partial<typeof testRun.$inferInsert> = {
      status: 'stopped',
      error: message,
      finishedAt: now,
      updatedAt: now,
    };
    if (userId) patch.updatedBy = userId;
    await this.db
      .update(testRun)
      .set(patch)
      .where(
        and(
          eq(testRun.batchId, batchId),
          inArray(testRun.status, ['queued', 'running']),
        ),
      );
  }

  private async updateBatchActualModel(
    batchId: string,
    trace: TestRunTrace,
    userId?: string | null,
  ): Promise<void> {
    const modelId = (trace.modelId ?? '').trim();
    const reasoning = (trace.reasoningEffort ?? '').trim();
    if (!modelId && !reasoning) return;
    const [row] = await this.db
      .select({ modelMeta: testBatch.modelMeta })
      .from(testBatch)
      .where(eq(testBatch.id, batchId))
      .limit(1);
    if (!row) return;
    const current = parseBatchModelMeta(row.modelMeta) ?? {};
    const nextLabel = current.targetModel || modelId || current.actualModelLabel;
    const targetMatches =
      (!current.targetModel || current.targetModel === modelId) &&
      (!current.targetReasoningEffort ||
        current.targetReasoningEffort === reasoning);
    const shouldClearSwitchError =
      targetMatches && Boolean(current.switchError);
    if (
      current.actualModelId === (modelId || undefined) &&
      current.actualReasoningEffort === (reasoning || undefined) &&
      current.actualModelLabel === nextLabel &&
      !shouldClearSwitchError
    ) {
      return;
    }
    const modelMeta = { ...current };
    if (shouldClearSwitchError) delete modelMeta.switchError;
    if (modelId) {
      modelMeta.actualModelId = modelId;
      modelMeta.actualModelLabel = nextLabel;
    }
    if (reasoning) modelMeta.actualReasoningEffort = reasoning;
    await this.db
      .update(testBatch)
      .set({
        modelMeta,
        updatedAt: new Date(),
        ...(userId ? { updatedBy: userId } : {}),
      })
      .where(eq(testBatch.id, batchId));
  }

  async saveWorkerResult(
    batch: typeof testBatch.$inferSelect,
    dto: TestWorkerResultRequest,
  ): Promise<TestWorkerResultResponse> {
    const [run] = await this.db
      .select()
      .from(testRun)
      .where(and(eq(testRun.batchId, batch.id), eq(testRun.seq, dto.seq)))
      .limit(1);
    if (!run) {
      throw new Error(`批次 ${batch.id} 不存在 seq ${dto.seq} 的运行记录`);
    }
    const status =
      dto.status === 'completed'
        ? 'completed'
        : dto.status === 'running'
          ? 'running'
          : 'failed';
    const answerMs = Math.max(0, Math.round(Number(dto.answerSec ?? 0) * 1000));
    const durationMs = Math.max(
      0,
      Math.round(Number(dto.elapsedSec ?? dto.answerSec ?? 0) * 1000),
    );
    const shots = (dto.shots ?? [])
      .map((shot) => shot.label)
      .filter((label) => label.length > 0);
    const existingMetrics = isRecord(run.metrics) ? run.metrics : {};
    const traceValue = dto.metrics?.trace;
    const metrics = {
      ...existingMetrics,
      contextSwitch: Boolean(dto.contextSwitch),
      previousBatch: dto.previousBatch ?? '',
      previousVerdict: dto.previousVerdict ?? '',
      ...(traceValue !== undefined
        ? { trace: normalizeTrace(traceValue) }
        : {}),
    };
    const trace = traceValue !== undefined ? normalizeTrace(traceValue) : null;
    if (trace) {
      await this.updateBatchActualModel(batch.id, trace, batch.createdBy);
    }
    const runPatch: Partial<typeof testRun.$inferInsert> = {
      status,
      answer: this.python.redact(dto.answer ?? ''),
      answerMs,
      durationMs,
      turns: Math.max(1, Number(dto.turns ?? 1)),
      prevSeq: dto.prevSeq ?? null,
      stateBeforeSha: dto.stateBeforeSha ?? '',
      stateAfterSha: dto.stateAfterSha ?? '',
      stateChanged: dto.stateChanged ?? null,
      shots,
      metrics,
      error: this.python.redact(dto.error ?? ''),
      startedAt: parseDate(dto.startedAt ?? ''),
      finishedAt: parseDate(dto.finishedAt ?? ''),
      updatedAt: new Date(),
    };
    if (batch.createdBy) runPatch.updatedBy = batch.createdBy;
    await this.db.update(testRun).set(runPatch).where(eq(testRun.id, run.id));

    if (dto.readbacks?.length) {
      for (const readback of dto.readbacks) {
        await this.upsertReadback(batch.id, run.seq, {
          phase: readback.phase,
          target: readback.target ?? '',
          consistency: readback.consistency ?? 'unknown',
          reason: readback.reason ?? '',
          answer: readback.answer ?? '',
          shots: readback.shots ?? [],
          source: readback.source ?? 'worker',
          captured_at: readback.capturedAt ?? '',
          telemetry: readback.telemetry ?? {},
          factCheck: readback.factCheck ?? {},
        }, batch.createdBy ?? '');
      }
    }

    if (dto.judgment) {
      const autoVerdict = isTestVerdict(dto.judgment.autoVerdict)
        ? dto.judgment.autoVerdict
        : 'not_judged';
      const autoReason = this.python.redact(dto.judgment.autoReason ?? '');
      const judgmentValues = {
        runId: run.id,
        seq: run.seq,
        autoVerdict,
        autoLayer: dto.judgment.autoLayer ?? '',
        autoRule: dto.judgment.autoRule ?? '',
        autoReason,
        autoRuleVersion: JUDGE_RULE_VERSION,
        judgedAt: parseDate(dto.judgment.judgedAt ?? ''),
        finalVerdict: autoVerdict,
        finalSource: autoVerdict === 'not_judged' ? 'none' : 'rule',
        finalReason: autoReason,
        updatedAt: new Date(),
        ...(batch.createdBy ? { updatedBy: batch.createdBy } : {}),
      };
      const [saved] = await this.db
        .insert(testJudgment)
        .values({
          ...judgmentValues,
          ...(batch.createdBy ? { createdBy: batch.createdBy } : {}),
        })
        .onConflictDoUpdate({
          target: testJudgment.runId,
          set: judgmentValues,
        })
        .returning();
      if (saved) {
        const finalPatch = buildFinalPatch(saved);
        if (
          saved.finalVerdict !== finalPatch.finalVerdict ||
          saved.finalSource !== finalPatch.finalSource ||
          saved.finalReason !== finalPatch.finalReason
        ) {
          await this.db
            .update(testJudgment)
            .set({
              ...finalPatch,
              updatedAt: new Date(),
              ...(batch.createdBy ? { updatedBy: batch.createdBy } : {}),
            })
            .where(eq(testJudgment.runId, run.id));
        }
      }
    }

    const runs = await this.db
      .select({ status: testRun.status, seq: testRun.seq })
      .from(testRun)
      .where(eq(testRun.batchId, batch.id));
    const completedCount = runs.filter((item) => item.status === 'completed').length;
    const failedCount = runs.filter((item) => item.status === 'failed').length;
    await this.db
      .update(testBatch)
      .set({
        completedCount,
        failedCount,
        currentSeq: dto.seq,
        progress: {
          currentSeq: dto.seq,
          completed: completedCount,
          failed: failedCount,
          message: `seq ${dto.seq} ${status}`,
          percent:
            batch.total > 0
              ? Math.min(100, Math.round(((completedCount + failedCount) / batch.total) * 100))
              : 0,
        },
        updatedAt: new Date(),
      })
      .where(eq(testBatch.id, batch.id));

    return { runId: run.id, seq: run.seq, status };
  }

  async updateBatchCounts(
    batchId: string,
    status: TestBatchStatus,
    counts: BatchResultCounts,
    options: {
      currentSeq?: number | null;
      error?: string | null;
      finished?: boolean;
      progress?: TestBatchProgress;
    } = {},
  ): Promise<void> {
    const now = new Date();
    const patch: Partial<typeof testBatch.$inferInsert> = {
      status,
      completedCount: counts.completed,
      failedCount: counts.failed,
      updatedAt: now,
    };
    if (
      ['completed', 'failed', 'stopped', 'interrupted'].includes(status)
    ) {
      const [writeBatch] = await this.db
        .select({
          safety: testBatch.safety,
          writeBaseline: testBatch.writeBaseline,
          restoreStatus: testBatch.restoreStatus,
        })
        .from(testBatch)
        .where(eq(testBatch.id, batchId))
        .limit(1);
      const hasBaseline =
        typeof writeBatch?.writeBaseline === 'object' &&
        writeBatch.writeBaseline !== null &&
        Object.keys(writeBatch.writeBaseline).length > 0;
      if (
        writeBatch?.safety === 'controlled' &&
        hasBaseline &&
        writeBatch.restoreStatus !== 'confirmed'
      ) {
        patch.restoreStatus = 'failed';
        patch.restoreCheckedAt = now;
      }
    }
    if (options.currentSeq !== undefined) {
      patch.currentSeq = options.currentSeq;
    }
    if (options.error !== undefined) {
      patch.error = options.error;
    }
    if (options.finished) {
      patch.finishedAt = now;
    }
    if (options.progress) {
      patch.progress = options.progress;
    }
    await this.db
      .update(testBatch)
      .set(patch)
      .where(eq(testBatch.id, batchId));
  }

  private async upsertReadback(
    batchId: string,
    seq: number,
    readback: {
      phase: string;
      target: string;
      consistency: string;
      reason: string;
      answer: string;
      shots: string[];
      source: string;
      captured_at: string;
      telemetry?: unknown;
      factCheck?: unknown;
      fact_check?: unknown;
    },
    userId: string,
  ): Promise<void> {
    const now = new Date();
    const values = {
      batchId,
      seq,
      phase: readback.phase || 'after',
      target: readback.target || '',
      consistency: ['consistent', 'inconsistent', 'unknown'].includes(
        readback.consistency,
      )
        ? readback.consistency
        : 'unknown',
      reason: this.python.redact(readback.reason || ''),
      answer: this.python.redact(readback.answer || ''),
      shots: Array.isArray(readback.shots) ? readback.shots : [],
      source: readback.source || 'worker',
      telemetry: readback.telemetry ?? {},
      factCheck: readback.factCheck ?? readback.fact_check ?? {},
      capturedAt: parseDate(readback.captured_at) ?? now,
      updatedAt: now,
      ...(userId ? { updatedBy: userId } : {}),
    };
    await this.db
      .insert(testReadback)
      .values({
        ...values,
        ...(userId ? { createdBy: userId } : {}),
      })
      .onConflictDoUpdate({
        target: [testReadback.batchId, testReadback.seq, testReadback.phase],
        set: values,
      });
  }

  private mapRunStatus(local: LocalRunRow): 'completed' | 'running' | 'failed' {
    if (local.status === 'completed') return 'completed';
    if (local.status === 'running') return 'running';
    return 'failed';
  }
}
