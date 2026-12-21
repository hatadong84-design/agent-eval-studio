import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  DRIZZLE_DATABASE,
  type PostgresJsDatabase,
} from '@server/platform-core';
import { asc, desc, eq, inArray, sql } from 'drizzle-orm';
import {
  testBatch,
  testCase,
  testCaseGroup,
  testJudgment,
  testRun,
} from '../../database/schema';
import {
  deriveEfficiencyIssues,
  evaluateEfficiency,
  type EfficiencyIssue,
} from '@shared/efficiency-metrics';
import { deriveRunPipelineHealth } from '@shared/pipeline-diagnostics';
import {
  TEST_BATCH_SCOPE_LABELS,
  TEST_CASE_MODULE_LABELS,
  TEST_VERDICT_LABELS,
  formatBatchModelBadge,
  isTestBatchScope,
  isTestCaseModule,
  type TestBatchModelMeta,
  type TestBenchmarkDetail,
  type TestBenchmarkListResponse,
  type TestBenchmarkResultCell,
  type TestBenchmarkRow,
  type TestBenchmarkSlot,
  type TestBenchmarkSlotMetrics,
  type TestBenchmarkSummary,
  type TestVerdict,
} from '@shared/api.interface';
import { diagnosticsFromAiDetail } from './test-bench-ai-review-diagnostics';
import { answerPreviewText } from './test-bench-report-format';
import { buildBenchmarkReportHtml } from './test-bench-benchmark-report.template';
import {
  mapTestBatch,
  mapTestJudgment,
  parseBatchModelMeta,
} from './test-bench.mapper';
import { normalizeTrace } from './test-bench-trace';

type BatchRow = typeof testBatch.$inferSelect;
type RunRow = typeof testRun.$inferSelect;

interface BenchmarkRunResult {
  seq: number;
  question: string;
  module: string;
  verdict: TestVerdict;
  verdictLabel: string;
  durationSec: number;
  charCount: number;
  toolCallCount: number;
  issues: EfficiencyIssue[];
  tags: string[];
  answerSummary: string;
  contextHit: boolean;
  recallScore: number | null;
  layers: TestBenchmarkResultCell['layers'];
}

const round = (value: number, digits = 1): number => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

const average = (values: number[]): number =>
  values.length > 0
    ? values.reduce((sum, value) => sum + value, 0) / values.length
    : 0;

const median = (values: number[]): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
};

const percentile = (values: number[], ratio: number): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(sorted.length * ratio) - 1),
  );
  return sorted[index];
};

const redactSensitiveNumbers = (value: string): string =>
  String(value ?? '').replace(/\b\d{12,18}\b/gu, '设备号已脱敏');

const contextScore = (context: unknown): number | null => {
  if (!context || typeof context !== 'object') return null;
  const score = Number((context as { score?: unknown }).score);
  return Number.isFinite(score) ? score : null;
};

const contextsOf = (trace: unknown): unknown[] => {
  if (!trace || typeof trace !== 'object') return [];
  const contexts = (trace as { retrievalContexts?: unknown }).retrievalContexts;
  return Array.isArray(contexts) ? contexts : [];
};

const toolCallsOf = (trace: unknown): unknown[] => {
  if (!trace || typeof trace !== 'object') return [];
  const calls = (trace as { toolCalls?: unknown }).toolCalls;
  return Array.isArray(calls) ? calls : [];
};

const verdictOf = (value: string | null | undefined): TestVerdict => {
  if (
    value === 'pass' ||
    value === 'fail' ||
    value === 'review' ||
    value === 'unsupported' ||
    value === 'not_applicable' ||
    value === 'not_judged'
  ) {
    return value;
  }
  return 'not_judged';
};

const scopeLabel = (scope: string): string =>
  isTestBatchScope(scope) ? TEST_BATCH_SCOPE_LABELS[scope] : '按用例范围';

const failedStatus = (status: string): boolean =>
  ['failed', 'stopped', 'interrupted'].includes(status);

const activeStatus = (status: string): boolean =>
  ['queued', 'running', 'stopping'].includes(status);

@Injectable()
export class TestBenchBenchmarkService {
  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
  ) {}

  async list(): Promise<TestBenchmarkListResponse> {
    const rows = await this.db
      .select()
      .from(testBatch)
      .where(sql`${testBatch.modelMeta}->>'benchmarkGroupId' IS NOT NULL`)
      .orderBy(desc(testBatch.createdAt));
    if (rows.length === 0) return { items: [] };
    const groupNames = await this.loadGroupNames(rows);
    const groups = new Map<string, BatchRow[]>();
    for (const row of rows) {
      const meta = parseBatchModelMeta(row.modelMeta);
      const groupId = meta?.benchmarkGroupId;
      if (!groupId) continue;
      const list = groups.get(groupId) ?? [];
      list.push(row);
      groups.set(groupId, list);
    }
    const items = Array.from(groups.values())
      .map((groupRows) => this.summarize(groupRows, groupNames))
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    return { items };
  }

  async detail(groupId: string): Promise<TestBenchmarkDetail> {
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
    const groupNames = await this.loadGroupNames(rows);
    const summary = this.summarize(rows, groupNames);
    const latest = this.latestByOrder(rows);
    const slots: TestBenchmarkSlot[] = [];
    const resultsByOrder = new Map<number, BenchmarkRunResult[]>();
    for (const [order, row] of latest) {
      const built = await this.buildSlot(order, row);
      slots.push(built.slot);
      if (built.slot.status === 'completed') {
        resultsByOrder.set(order, built.results);
      }
    }
    slots.sort((left, right) => left.order - right.order);
    this.applyBestLabels(slots);
    const conclusion = this.buildConclusion(slots);
    const rowsView = this.buildRows(resultsByOrder, slots);
    return {
      ...summary,
      aiReviewVersion: 'v4-trace',
      conclusion,
      recommendedOrder:
        slots.find((slot) => slot.recommendationLabel === '综合推荐')?.order ??
        null,
      slots,
      rows: rowsView,
    };
  }

  async exportHtml(
    groupId: string,
  ): Promise<{ fileName: string; content: string }> {
    const detail = await this.detail(groupId);
    return {
      fileName: `benchmark-${groupId}.html`,
      content: buildBenchmarkReportHtml(detail),
    };
  }

  private async loadGroupNames(rows: BatchRow[]): Promise<Map<string, string>> {
    const ids = Array.from(
      new Set(
        rows
          .map((row) => row.groupId)
          .filter((value): value is string => Boolean(value)),
      ),
    );
    if (ids.length === 0) return new Map();
    const groups = await this.db
      .select({ id: testCaseGroup.id, name: testCaseGroup.name })
      .from(testCaseGroup)
      .where(inArray(testCaseGroup.id, ids));
    return new Map(groups.map((group) => [group.id, group.name]));
  }

  private summarize(
    groupRows: BatchRow[],
    groupNames: Map<string, string>,
  ): TestBenchmarkSummary {
    const latest = this.latestByOrder(groupRows);
    const first = groupRows[0];
    const metadata = parseBatchModelMeta(first.modelMeta);
    const totalSlots = Math.max(
      ...Array.from(latest.values()).map(
        (row) => parseBatchModelMeta(row.modelMeta)?.benchmarkTotal ?? 0,
      ),
      latest.size,
    );
    const completedSlots = Array.from(latest.values()).filter(
      (row) => row.status === 'completed',
    ).length;
    const failedSlots = Array.from(latest.values()).filter((row) =>
      failedStatus(row.status),
    ).length;
    const entries = Array.from(latest.entries());
    const running =
      entries.find(([, row]) => row.status === 'running') ??
      entries.find(([, row]) => row.status === 'stopping') ??
      entries.find(([, row]) => row.status === 'queued');
    const status: TestBenchmarkSummary['status'] =
      running
        ? 'running'
        : completedSlots === totalSlots
          ? 'completed'
          : completedSlots === 0 && failedSlots === 0
            ? 'queued'
            : completedSlots === 0
              ? 'failed'
              : 'partial';
    const datasetName =
      (first.groupId ? groupNames.get(first.groupId) : undefined) ??
      scopeLabel(first.scope);
    return {
      groupId: metadata?.benchmarkGroupId ?? '',
      title: metadata?.benchmarkTitle ?? '多模型横评',
      datasetName,
      createdAt: first.createdAt.toISOString(),
      totalSlots,
      completedSlots,
      failedSlots,
      runningSlot: running?.[0] ?? null,
      status,
    };
  }

  private latestByOrder(rows: BatchRow[]): Map<number, BatchRow> {
    const result = new Map<number, BatchRow>();
    for (const row of rows) {
      const meta = parseBatchModelMeta(row.modelMeta);
      const order = meta?.benchmarkOrder;
      if (order && !result.has(order)) result.set(order, row);
    }
    return result;
  }

  private async buildSlot(
    order: number,
    row: BatchRow,
  ): Promise<{ slot: TestBenchmarkSlot; results: BenchmarkRunResult[] }> {
    const meta = mapTestBatch(row).modelMeta;
    const results =
      row.status === 'completed' ? await this.loadRunResults(row.id) : [];
    const metrics =
      row.status === 'completed' ? this.aggregateMetrics(results) : null;
    const failed = failedStatus(row.status);
    const errorCode = failed
      ? row.reasonCode ||
        (meta?.switchError ? 'model_switch_failed' : 'execution_failed')
      : '';
    const errorMessage = failed
      ? row.error || meta?.switchError || '执行失败，已自动跳过该组合'
      : '';
    return {
      results,
      slot: {
        order,
        batchId: row.id,
        batchShortId: row.id.slice(0, 8),
        modelId: meta?.targetModelId || meta?.targetModel || '',
        modelLabel:
          formatBatchModelBadge(meta) ||
          meta?.targetModel ||
          '未指定模型',
        reasoningEffort: meta?.targetReasoningEffort ?? 'low',
        status: row.status as TestBenchmarkSlot['status'],
        metrics,
        errorCode,
        errorMessage,
        recommendationLabel: failed
          ? '切换失败'
          : activeStatus(row.status)
            ? '执行中'
            : '折中档',
        isBaseline: false,
        best: {
          accuracy: false,
          speed: false,
          concise: false,
          tools: false,
        },
      },
    };
  }

  private aggregateMetrics(
    results: BenchmarkRunResult[],
  ): TestBenchmarkSlotMetrics {
    const total = results.length;
    const pass = results.filter((item) => item.verdict === 'pass').length;
    const fail = results.filter((item) => item.verdict === 'fail').length;
    const unsupported = results.filter(
      (item) =>
        item.verdict === 'unsupported' ||
        item.verdict === 'not_applicable',
    ).length;
    const effectiveTotal = pass + fail;
    const durations = results.map((item) => item.durationSec);
    const recallScores = results
      .map((item) => item.recallScore)
      .filter((value): value is number => value !== null);
    const fourLayerShortfalls: Record<string, number> = {
      prompt_output: 0,
      knowledge_rag: 0,
      tool_api: 0,
      data_efficiency: 0,
    };
    for (const result of results) {
      for (const layer of result.layers) {
        if (layer.issue) {
          fourLayerShortfalls[layer.key] =
            (fourLayerShortfalls[layer.key] ?? 0) + 1;
        }
      }
    }
    return {
      validPassRate:
        effectiveTotal > 0
          ? round((pass / effectiveTotal) * 100, 1)
          : 0,
      pass,
      fail,
      unsupported,
      medianDurationSec: round(median(durations), 1),
      p90DurationSec: round(percentile(durations, 0.9), 1),
      speedupPercent: null,
      avgChars: round(average(results.map((item) => item.charCount)), 0),
      redundantCount: results.filter((item) =>
        item.issues.some(
          (issue) => issue.subCause === 'redundant_template',
        ),
      ).length,
      avgToolCalls: round(
        average(results.map((item) => item.toolCallCount)),
        1,
      ),
      knowledgeHitRate:
        total > 0
          ? round(
              (results.filter((item) => item.contextHit).length / total) *
                100,
              1,
            )
          : 0,
      avgRecallScore:
        recallScores.length > 0
          ? round(average(recallScores), 3)
          : null,
      fourLayerShortfalls,
    };
  }

  private async loadRunResults(batchId: string): Promise<BenchmarkRunResult[]> {
    const rows = await this.db
      .select({
        run: testRun,
        content: testCase.content,
        module: testCase.module,
        judgment: testJudgment,
      })
      .from(testRun)
      .leftJoin(testCase, eq(testRun.seq, testCase.seq))
      .leftJoin(testJudgment, eq(testJudgment.runId, testRun.id))
      .where(eq(testRun.batchId, batchId))
      .orderBy(asc(testRun.seq));
    return rows.map((row) => this.toRunResult(row));
  }

  private toRunResult(row: {
    run: RunRow;
    content: string | null;
    module: string | null;
    judgment: typeof testJudgment.$inferSelect | null;
  }): BenchmarkRunResult {
    const judgment = row.judgment
      ? mapTestJudgment(row.judgment, row.run.answer)
      : null;
    const trace = normalizeTrace(
      typeof row.run.metrics === 'object' &&
        row.run.metrics !== null &&
        'trace' in row.run.metrics
        ? (row.run.metrics as { trace?: unknown }).trace
        : null,
    );
    const answer = row.run.answer ?? '';
    const question = row.content ?? '';
    const module = isTestCaseModule(row.module ?? '')
      ? row.module ?? 'unclassified'
      : 'unclassified';
    const efficiency = evaluateEfficiency({
      seq: row.run.seq,
      durationMs: row.run.answerMs,
      answer,
      question,
      caseMeta: { module, accessMode: '' },
      trace,
    });
    const issues = deriveEfficiencyIssues(efficiency);
    const health = deriveRunPipelineHealth({
      seq: row.run.seq,
      answer,
      durationMs: row.run.answerMs,
      question,
      caseMeta: { module, accessMode: '' },
      efficiency,
      trace,
      diagnostics: row.judgment
        ? diagnosticsFromAiDetail(
            row.judgment.aiDetail,
            row.judgment.aiVerdict ?? undefined,
          )
        : null,
    });
    const contexts = contextsOf(trace);
    const scores = contexts
      .map((context) => contextScore(context))
      .filter((value): value is number => value !== null);
    const verdict = verdictOf(judgment?.finalVerdict);
    const tags = Array.from(
      new Set([
        ...issues.map((issue) => issue.label),
        ...health.layers
          .filter((layer) => layer.issue)
          .map((layer) => layer.status),
      ]),
    ).slice(0, 2);
    return {
      seq: row.run.seq,
      question,
      module,
      verdict,
      verdictLabel: TEST_VERDICT_LABELS[verdict],
      durationSec: round(row.run.answerMs / 1000, 1),
      charCount: efficiency.charCount,
      toolCallCount: toolCallsOf(trace).length,
      issues,
      tags,
      answerSummary: answerPreviewText(
        redactSensitiveNumbers(answer),
        160,
      ),
      contextHit: contexts.length > 0,
      recallScore:
        scores.length > 0 ? Math.max(...scores) : null,
      layers: health.layers.map((layer) => ({
        key: layer.key,
        label: layer.label,
        status: layer.status,
        metric: layer.metric,
        tone: layer.tone,
        issue: layer.issue,
      })),
    };
  }

  private applyBestLabels(slots: TestBenchmarkSlot[]): void {
    const completed = slots.filter(
      (slot) => slot.status === 'completed' && slot.metrics,
    );
    if (completed.length === 0) return;
    const baseline =
      completed.find((slot) =>
        slot.modelId.toLowerCase().startsWith('eval-balanced'),
      ) ??
      [...completed].sort(
        (left, right) =>
          (right.metrics?.medianDurationSec ?? 0) -
          (left.metrics?.medianDurationSec ?? 0),
      )[0];
    const baselineMedian = baseline.metrics?.medianDurationSec ?? 0;
    for (const slot of completed) {
      const metrics = slot.metrics;
      if (!metrics) continue;
      slot.isBaseline = slot.order === baseline.order;
      metrics.speedupPercent =
        baselineMedian > 0
          ? round(
              ((baselineMedian - metrics.medianDurationSec) /
                baselineMedian) *
                100,
              1,
            )
          : null;
    }
    const bestAccuracy = this.bestSlot(
      completed,
      (slot) => slot.metrics?.validPassRate ?? -1,
      'max',
    );
    const bestSpeed = this.bestSlot(
      completed,
      (slot) => slot.metrics?.medianDurationSec ?? Number.MAX_VALUE,
      'min',
    );
    const bestConcise = this.bestSlot(
      completed,
      (slot) => slot.metrics?.avgChars ?? Number.MAX_VALUE,
      'min',
    );
    const bestTools = this.bestSlot(
      completed,
      (slot) => slot.metrics?.avgToolCalls ?? Number.MAX_VALUE,
      'min',
    );
    const recommended = bestAccuracy ?? baseline;
    for (const slot of slots) {
      if (slot.status !== 'completed') continue;
      slot.best = {
        accuracy: slot.order === bestAccuracy?.order,
        speed: slot.order === bestSpeed?.order,
        concise: slot.order === bestConcise?.order,
        tools: slot.order === bestTools?.order,
      };
      if (slot.order === recommended?.order) {
        slot.recommendationLabel = '综合推荐';
      } else if (slot.order === baseline.order) {
        slot.recommendationLabel = '基准';
      } else {
        slot.recommendationLabel = '折中档';
      }
    }
  }

  private bestSlot(
    slots: TestBenchmarkSlot[],
    score: (slot: TestBenchmarkSlot) => number,
    mode: 'max' | 'min',
  ): TestBenchmarkSlot | null {
    let best: TestBenchmarkSlot | null = null;
    let bestScore = mode === 'max' ? -Infinity : Infinity;
    for (const slot of slots) {
      const value = score(slot);
      if (
        (mode === 'max' && value > bestScore) ||
        (mode === 'min' && value < bestScore)
      ) {
        best = slot;
        bestScore = value;
      }
    }
    return best;
  }

  private buildConclusion(slots: TestBenchmarkSlot[]): string {
    const completed = slots.filter(
      (slot) => slot.status === 'completed' && slot.metrics,
    );
    if (completed.length === 0) {
      return '暂无已完结组合；请等待至少一组横评完成后查看选型建议。';
    }
    const recommended =
      completed.find(
        (slot) => slot.recommendationLabel === '综合推荐',
      ) ?? completed[0];
    const fastest = [...completed].sort(
      (left, right) =>
        (left.metrics?.medianDurationSec ?? 0) -
        (right.metrics?.medianDurationSec ?? 0),
    )[0];
    const concise = [...completed].sort(
      (left, right) =>
        (left.metrics?.avgChars ?? 0) - (right.metrics?.avgChars ?? 0),
    )[0];
    const failed = slots.filter((slot) =>
      failedStatus(slot.status),
    );
    const pieces = [
      `优先选 ${recommended.modelLabel}：有效通过率 ${
        recommended.metrics?.validPassRate ?? 0
      }%`,
    ];
    if (recommended.order === fastest.order) {
      pieces.push(
        `、速度最快（${recommended.metrics?.medianDurationSec ?? 0}s）`,
      );
    } else {
      pieces.push(
        `；若更看重速度可选 ${fastest.modelLabel}（${
          fastest.metrics?.medianDurationSec ?? 0
        }s）`,
      );
    }
    if (concise.order !== recommended.order) {
      pieces.push(
        `，若更看重精简可选 ${concise.modelLabel}（${
          concise.metrics?.avgChars ?? 0
        } 字）`,
      );
    }
    pieces.push('。');
    if (failed.length > 0) {
      pieces.push(
        `失败组合（${failed
          .map((slot) => `第 ${slot.order} 组`)
          .join('、')}）已自动跳过，不影响其余组口径。`,
      );
    }
    return pieces.join('');
  }

  private buildRows(
    resultsByOrder: Map<number, BenchmarkRunResult[]>,
    slots: TestBenchmarkSlot[],
  ): TestBenchmarkRow[] {
    const seqs = new Set<number>();
    for (const results of resultsByOrder.values()) {
      for (const result of results) seqs.add(result.seq);
    }
    const sortedSlots = slots.filter((slot) =>
      resultsByOrder.has(slot.order),
    );
    return Array.from(seqs)
      .sort((left, right) => left - right)
      .map((seq) => {
        const cells: TestBenchmarkResultCell[] = [];
        let question = '';
        let module = 'unclassified';
        for (const slot of sortedSlots) {
          const result = resultsByOrder
            .get(slot.order)
            ?.find((item) => item.seq === seq);
          if (!result) continue;
          question = question || result.question;
          module = module === 'unclassified' ? result.module : module;
          cells.push({
            order: slot.order,
            verdict: result.verdict,
            verdictLabel: result.verdictLabel,
            durationSec: result.durationSec,
            charCount: result.charCount,
            toolCallCount: result.toolCallCount,
            tags: result.tags,
            answerSummary: result.answerSummary,
            layers: result.layers,
          });
        }
        const verdicts = new Set(cells.map((cell) => cell.verdict));
        const durations = cells.map((cell) => cell.durationSec);
        const gap =
          durations.length > 1
            ? round(Math.max(...durations) - Math.min(...durations), 1)
            : 0;
        return {
          seq,
          question,
          module,
          moduleLabel: isTestCaseModule(module)
            ? TEST_CASE_MODULE_LABELS[module]
            : '未归类',
          isDiff: verdicts.size > 1 || gap >= 5,
          maxDurationGapSec: gap,
          cells,
        };
      });
  }
}
