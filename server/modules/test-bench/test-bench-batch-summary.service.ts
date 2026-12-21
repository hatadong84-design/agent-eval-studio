import {
  BadGatewayException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  CapabilityService,
  DRIZZLE_DATABASE,
  type PostgresJsDatabase,
} from '@server/platform-core';
import { and, desc, eq, inArray, lt, ne } from 'drizzle-orm';
import { isTestALevel } from '@shared/api.interface';
import type {
  TestBatchSummaryFingerprint,
  TestBatchSummaryResponse,
} from '@shared/api.interface';
import { testBatch, testCase, testJudgment, testRun } from '../../database/schema';
import { TestBenchBatchLabelService } from './test-bench-batch-label.service';
import { TestBenchPythonService } from './test-bench-python.service';
import {
  callWithTimeout,
  isRecord,
  stringList,
  trimAiText,
} from './test-bench-ai-support';
import {
  buildAiReviewQualityDiagnostics,
  diagnosticsFromAiDetail,
} from './test-bench-ai-review-diagnostics';

const SUMMARY_INSTANCE = 'batch_summary_1';
const SUMMARY_ACTION = 'textToJson';
const MAX_FAILED_ITEMS = 8;

interface BatchStats {
  total: number;
  completed: number;
  failedRuns: number;
  pass: number;
  fail: number;
  notApplicable: number;
  unsupported: number;
  review: number;
  other: number;
  pending: number;
  aiReviewed: number;
  aiDisagree: number;
  aiApplied: number;
}

type RunRow = typeof testRun.$inferSelect;
type JudgmentRow = typeof testJudgment.$inferSelect;

const finalVerdictOf = (judgment: JudgmentRow | null): string =>
  judgment
    ? (judgment.finalVerdict || judgment.manualVerdict || judgment.autoVerdict)
    : '';

const summarizeStats = (runs: RunRow[], judgments: Map<string, JudgmentRow>): BatchStats => {
  const stats: BatchStats = {
    total: runs.length,
    completed: 0,
    failedRuns: 0,
    pass: 0,
    fail: 0,
    notApplicable: 0,
    unsupported: 0,
    review: 0,
    other: 0,
    pending: 0,
    aiReviewed: 0,
    aiDisagree: 0,
    aiApplied: 0,
  };
  for (const run of runs) {
    const executed = ['completed', 'failed'].includes(run.status);
    if (executed) {
      stats.completed += 1;
    } else {
      stats.pending += 1;
    }
    if (run.status === 'failed' || run.status === 'error' || run.status === 'timeout') {
      stats.failedRuns += 1;
    }
    const judgment = judgments.get(run.id) ?? null;
    const verdict = finalVerdictOf(judgment);
    if (judgment?.aiVerdict) stats.aiReviewed += 1;
    if (judgment?.finalSource === 'ai') stats.aiApplied += 1;
    if (isRecord(judgment?.aiDetail) && judgment.aiDetail.agreement === 'disagree') {
      stats.aiDisagree += 1;
    }
    if (verdict === 'pass') stats.pass += 1;
    else if (verdict === 'fail') stats.fail += 1;
    else if (verdict === 'not_applicable') stats.notApplicable += 1;
    else if (verdict === 'unsupported') stats.unsupported += 1;
    else if (verdict === 'review') stats.review += 1;
    else if (!verdict) stats.other += 1;
    else stats.other += 1;
  }
  return stats;
};

const passRateOf = (stats: BatchStats): number | null => {
  const effective = stats.pass + stats.fail;
  return effective > 0 ? stats.pass / effective : null;
};

const formatRate = (rate: number | null): string =>
  rate === null ? '无有效样本' : `${Math.round(rate * 1000) / 10}%`;

const summarizeReviewFingerprint = (
  rows: Array<{ judgment: JudgmentRow | null }>,
): TestBatchSummaryFingerprint => {
  let reviewed = 0;
  let pass = 0;
  let fail = 0;
  let review = 0;
  let unsupported = 0;
  let agreed = 0;
  for (const row of rows) {
    const judgment = row.judgment;
    if (!judgment || !judgment.aiVerdict || !judgment.aiReviewedAt) continue;
    reviewed += 1;
    if (judgment.aiVerdict === 'pass') pass += 1;
    else if (judgment.aiVerdict === 'fail') fail += 1;
    else if (judgment.aiVerdict === 'review') review += 1;
    else if (judgment.aiVerdict === 'unsupported') unsupported += 1;
    if (
      judgment.autoVerdict &&
      judgment.autoVerdict === judgment.aiVerdict
    ) {
      agreed += 1;
    }
  }
  return {
    reviewed,
    pass,
    fail,
    review,
    unsupported,
    agreementRate: reviewed > 0 ? agreed / reviewed : 0,
  };
};

const readFingerprint = (
  value: unknown,
): TestBatchSummaryFingerprint | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const data: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) data[key] = item;
  if (typeof data.reviewed !== 'number') return null;
  const numberValue = (item: unknown): number =>
    typeof item === 'number' && Number.isFinite(item) ? item : 0;
  return {
    reviewed: numberValue(data.reviewed),
    pass: numberValue(data.pass),
    fail: numberValue(data.fail),
    review: numberValue(data.review),
    unsupported: numberValue(data.unsupported),
    agreementRate: numberValue(data.agreementRate),
  };
};

const fingerprintEqual = (
  left: TestBatchSummaryFingerprint | null,
  right: TestBatchSummaryFingerprint,
): boolean =>
  !!left &&
  left.reviewed === right.reviewed &&
  left.pass === right.pass &&
  left.fail === right.fail &&
  (left.review ?? 0) === (right.review ?? 0) &&
  left.unsupported === right.unsupported;

@Injectable()
export class TestBenchBatchSummaryService {
  private readonly logger = new Logger(TestBenchBatchSummaryService.name);
  private readonly refreshQueues = new Map<string, Promise<void>>();

  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    @Inject(CapabilityService) private readonly capability: CapabilityService,
    private readonly python: TestBenchPythonService,
    private readonly batchLabels: TestBenchBatchLabelService,
  ) {}

  /** 批次终态自动生成；行内单条批次与过小批次跳过，失败只告警不抛出 */
  async generateAuto(batchId: string): Promise<void> {
    try {
      const [batch] = await this.db
        .select({
          origin: testBatch.origin,
          total: testBatch.total,
          runType: testBatch.runType,
        })
        .from(testBatch)
        .where(eq(testBatch.id, batchId))
        .limit(1);
      if (!batch || batch.origin === 'row' || batch.runType === 'dev_test') {
        return;
      }
      if (batch.total < 2) return;
      await this.generate(batchId);
    } catch (error) {
      this.logger.warn(
        `批次 AI 总结自动生成失败 batch=${batchId}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  /** 复核统计变化时异步重算总结；同一批次只保留一个重算任务 */
  refreshIfStale(batchId: string): void {
    if (this.refreshQueues.has(batchId)) return;
    const task = this.runRefresh(batchId)
      .catch((error: unknown) => {
        this.logger.warn(
          `批次总结自动重算失败 batch=${batchId}：${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      })
      .finally(() => {
        this.refreshQueues.delete(batchId);
      });
    this.refreshQueues.set(batchId, task);
    void task;
  }

  private async runRefresh(batchId: string): Promise<void> {
    const [batch] = await this.db
      .select({
        status: testBatch.status,
        origin: testBatch.origin,
        runType: testBatch.runType,
        total: testBatch.total,
        aiSummaryAt: testBatch.aiSummaryAt,
        aiSummaryFingerprint: testBatch.aiSummaryFingerprint,
      })
      .from(testBatch)
      .where(eq(testBatch.id, batchId))
      .limit(1);
    if (
      !batch ||
      !['completed', 'failed'].includes(batch.status) ||
      batch.origin === 'row' ||
      batch.runType === 'dev_test' ||
      batch.total < 2 ||
      !batch.aiSummaryAt
    ) {
      return;
    }
    const current = await this.loadReviewFingerprint(batchId);
    if (fingerprintEqual(readFingerprint(batch.aiSummaryFingerprint), current)) {
      return;
    }
    this.logger.log(`复核统计已变化，重新生成批次总结 batch=${batchId}`);
    await this.generate(batchId);
  }

  private async loadReviewFingerprint(
    batchId: string,
  ): Promise<TestBatchSummaryFingerprint> {
    const rows = await this.db
      .select({ judgment: testJudgment })
      .from(testRun)
      .leftJoin(testJudgment, eq(testRun.id, testJudgment.runId))
      .where(eq(testRun.batchId, batchId));
    return summarizeReviewFingerprint(rows);
  }

  async generate(
    batchId: string,
    userId?: string,
  ): Promise<TestBatchSummaryResponse> {
    const [batch] = await this.db
      .select()
      .from(testBatch)
      .where(eq(testBatch.id, batchId))
      .limit(1);
    if (!batch) {
      throw new NotFoundException('批次不存在');
    }
    const labels = await this.batchLabels.labelsFor([batchId]);
    const batchLabel =
      labels.get(batchId) ?? `未分组批次 · ${batch.id.slice(0, 8)}`;
    const rows = await this.db
      .select({
        run: testRun,
        content: testCase.content,
        riskLevel: testCase.riskLevel,
        accessMode: testCase.accessMode,
        judgment: testJudgment,
      })
      .from(testRun)
      .leftJoin(testCase, eq(testRun.seq, testCase.seq))
      .leftJoin(testJudgment, eq(testRun.id, testJudgment.runId))
      .where(eq(testRun.batchId, batchId));
    const runRows: RunRow[] = rows.map((row) => row.run);
    const judgments = new Map<string, JudgmentRow>();
    for (const row of rows) {
      if (row.judgment) judgments.set(row.run.id, row.judgment);
    }
    const stats = summarizeStats(runRows, judgments);
    const reviewFingerprint = summarizeReviewFingerprint(rows);

    const failedItems = rows
      .filter((row) => {
        const verdict = finalVerdictOf(row.judgment);
        return (
          ['failed', 'error', 'timeout'].includes(row.run.status) ||
          verdict === 'fail'
        );
      })
      .slice(0, MAX_FAILED_ITEMS)
      .map((row) => {
        const content = (row.content ?? '').replace(/\s+/gu, ' ').trim();
        const brief = content.length > 60 ? `${content.slice(0, 60)}…` : content;
        const reason =
          row.judgment?.finalReason?.trim() ||
          row.judgment?.autoReason?.trim() ||
          row.run.error?.trim() ||
          '未给出原因';
        const reasonBrief = reason.length > 80 ? `${reason.slice(0, 80)}…` : reason;
        return `序号 ${row.run.seq}：${brief} — ${reasonBrief}`;
      });

    const prevRate = await this.loadPreviousPassRate(batch);
    const currentRate = passRateOf(stats);
    const aLevelCount = rows.filter((row) =>
      isTestALevel(row.riskLevel ?? ''),
    ).length;
    const writeCount = rows.filter((row) => row.accessMode === 'write').length;
    const accessSummary =
      aLevelCount > 0
        ? `含 A 级操作 ${aLevelCount} 条`
        : writeCount > 0
          ? `含写入用例 ${writeCount} 条`
          : '仅只读';
    const lines: string[] = [
      `【批次】${batchLabel}，${accessSummary}，计划 ${batch.total} 条`,
      `【执行】已完成 ${stats.completed}，执行异常 ${stats.failedRuns}，未执行 ${stats.pending}`,
      `【判定】通过 ${stats.pass}，未通过 ${stats.fail}，不适用 ${stats.notApplicable}，不支持 ${stats.unsupported}，待复核 ${stats.review}，其他 ${stats.other}`,
      `【AI 复核】已复核 ${stats.aiReviewed}，AI 生效 ${stats.aiApplied}，与规则分歧 ${stats.aiDisagree}，待复核 ${Math.max(0, stats.completed - stats.aiReviewed) }`,
      '【失败清单】',
      failedItems.length > 0 ? failedItems.join('\n') : '无',
    ];
    if (prevRate === null) {
      lines.push('【上一批】本批为该口径首次基线');
    } else if (prevRate === 0) {
      lines.push(
        '【上一批】同口径通过率 0%（有判定样本），只陈述数值，不写"大幅变好"',
      );
    } else {
      lines.push(`【上一批】同口径通过率 ${formatRate(prevRate)}`);
    }
    if (currentRate !== null && prevRate !== null) {
      const delta = Math.round((currentRate - prevRate) * 1000) / 10;
      lines.push(
        `【对比】本批同口径通过率 ${formatRate(currentRate)}（${stats.pass} / ${stats.pass + stats.fail}，排除不支持和待复核），差异 ${delta >= 0 ? '+' : ''}${delta} 个百分点；差异不足 20 个百分点时不得使用"明显/大幅"等措辞`,
      );
    } else if (currentRate !== null) {
      lines.push(
        `【本批】同口径通过率 ${formatRate(currentRate)}（${stats.pass} / ${stats.pass + stats.fail}，排除不支持和待复核）`,
      );
    }
    lines.push(
      '【要求】AI 复核与自动判定分歧的条目先核对回答原文，不得直接把自动判定失败写成结论。',
      `【称呼】总结正文提到本批时使用批次名称「${batchLabel}」，不要写短批次 ID。`,
    );
    const prompt = this.python.redact(lines.join('\n'));

    const startedAt = Date.now();
    let output: unknown;
    try {
      const call = this.capability.load(SUMMARY_INSTANCE).call(SUMMARY_ACTION, {
        batch_data: prompt,
      });
      output = await callWithTimeout(call);
    } catch (error) {
      this.logger.error(
        `批次总结调用失败 batch=${batchId} instance=${SUMMARY_INSTANCE}`,
        error instanceof Error ? error.stack : String(error),
      );
      throw new BadGatewayException('AI 批次总结调用失败，请稍后重试');
    }

    const record: Record<string, unknown> = isRecord(output) ? output : {};
    const rawSummary = trimAiText(record.summary, 400);
    const summary = this.python.redact(
      rawSummary ||
        `本批计划 ${stats.total} 条，已完成 ${stats.completed} 条，通过 ${stats.pass} 条，未通过 ${stats.fail} 条。`,
    );
    const highlights = stringList(record.highlights, 40, 3);
    const topIssues = stringList(record.top_issues, 60, 3);
    const suggestions = stringList(record.suggestions, 60, 3);
    const composed = [summary];
    if (highlights.length > 0) {
      composed.push(`要点：${highlights.join('；')}`);
    }
    if (topIssues.length > 0) {
      composed.push(`主要问题：${topIssues.join('；')}`);
    }
    if (suggestions.length > 0) {
      composed.push(`优化建议：${suggestions.join('；')}`);
    }
    const text = composed.join('\n');
    const now = new Date();

    await this.db
      .update(testBatch)
      .set({
        aiSummary: text,
        aiSummaryAt: now,
        aiSummaryFingerprint: reviewFingerprint,
        updatedAt: now,
        ...(userId ? { updatedBy: userId } : {}),
      })
      .where(eq(testBatch.id, batchId));

    this.logger.log(
      `批次 AI 总结完成 batch=${batchId} latency=${Date.now() - startedAt}ms`,
    );
    return {
      summary: text,
      highlights,
      topIssues,
      suggestions,
      generatedAt: now.toISOString(),
      fingerprint: reviewFingerprint,
      qualityDiagnostics: buildAiReviewQualityDiagnostics(
        rows.map((row) => ({
          seq: row.run.seq,
          diagnostics: diagnosticsFromAiDetail(
            row.judgment?.aiDetail,
            row.judgment?.aiVerdict ?? undefined,
          ),
        })),
      ),
    };
  }

  private async loadPreviousPassRate(
    batch: typeof testBatch.$inferSelect,
  ): Promise<number | null> {
    const anchor = batch.startedAt ?? batch.createdAt;
    const [prev] = await this.db
      .select({ id: testBatch.id })
      .from(testBatch)
      .where(
        and(
          eq(testBatch.siteKey, batch.siteKey),
          eq(testBatch.runType, 'official'),
          ne(testBatch.id, batch.id),
          inArray(testBatch.status, ['completed', 'failed']),
          lt(testBatch.startedAt, anchor),
          ne(testBatch.origin, 'row'),
        ),
      )
      .orderBy(desc(testBatch.startedAt))
      .limit(1);
    if (!prev) return null;
    const prevRuns = await this.db
      .select({ run: testRun, judgment: testJudgment })
      .from(testRun)
      .leftJoin(testJudgment, eq(testRun.id, testJudgment.runId))
      .where(eq(testRun.batchId, prev.id));
    const judgments = new Map<string, JudgmentRow>();
    for (const row of prevRuns) {
      if (row.judgment) judgments.set(row.run.id, row.judgment);
    }
    return passRateOf(
      summarizeStats(
        prevRuns.map((row) => row.run),
        judgments,
      ),
    );
  }
}
