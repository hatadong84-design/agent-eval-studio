import {
  BadGatewayException,
  BadRequestException,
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
import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  sql,
} from 'drizzle-orm';
import { evaluateEfficiency } from '@shared/efficiency-metrics';
import { deriveRunPipelineHealth } from '@shared/pipeline-diagnostics';
import {
  isAiReviewAgreement,
  isAiReviewKind,
  isTestAiConfidence,
  isTestVerdict,
  type AiReviewAgreement,
  type AiReviewBatchResponse,
  type AiReviewDetail,
  type AiReviewKind,
  type AiReviewStatsResponse,
  type AiReviewTestRunResponse,
  type TestAiConfidence,
  type TestAiReviewLog,
  type TestRunTrace,
  type TestVerdict,
} from '@shared/api.interface';
import {
  testAiReviewLog,
  testBatch,
  testCase,
  testJudgment,
  testReadback,
  testRun,
} from '../../database/schema';
import { mapTestAiReviewLog, mapTestJudgment } from './test-bench.mapper';
import { TestBenchPythonService } from './test-bench-python.service';
import { buildFinalPatch } from './test-bench-final-verdict';
import { TestBenchBatchSummaryService } from './test-bench-batch-summary.service';
import {
  applyContextLeakDiagnosticGuard,
  parseAiReviewDiagnostics,
} from './test-bench-ai-review-diagnostics';
import {
  allowsBlackboxToolExecution,
  hasRetrievalContexts,
  hasToolCalls,
  normalizeTrace,
  redactPromptText,
} from './test-bench-trace';

export const BUILD_PROMPT_VERSION = 'v4-trace';

const AI_REVIEW_INSTANCE = 'test_run_ai_review';
const AI_REVIEW_ACTION = 'textToJson';
const AI_REVIEW_MODEL = 'ai-text-to-json/test_run_ai_review';
const MAX_CASE_CHARS = 1500;
const MAX_ANSWER_CHARS = 6000;
const MAX_READBACKS = 2;
const HISTORY_LIMIT = 5;
const BATCH_LIMIT = 5;
const AUTO_QUEUE_ROUNDS = 100;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

type RunRow = typeof testRun.$inferSelect;
type JudgmentRow = typeof testJudgment.$inferSelect;

interface CaseContext {
  content: string;
  category: string;
}

interface ReadbackBrief {
  target: string;
  consistency: string;
  reason: string;
}

interface ReviewPayload {
  verdict: TestVerdict;
  confidence: TestAiConfidence;
  reason: string;
  quote: string;
  detail: AiReviewDetail;
}

interface PromptContext {
  seq: number;
  riskLevel: string;
  evidenceMode: string;
  category: string;
  question: string;
  answer: string;
  status: string;
  answerMs: number;
  durationMs: number;
  turns: number;
  error: string;
  shotCount: number;
  stateBeforeSha: string;
  stateAfterSha: string;
  stateChanged: boolean | null;
  autoVerdict: string;
  autoLayer: string;
  autoRule: string;
  autoReason: string;
  readbacks: ReadbackBrief[];
  trace: TestRunTrace;
}

export interface AiReviewEvaluationInput {
  question: string;
  answer: string;
  caseMeta: {
    seq: number;
    riskLevel: string;
    evidenceMode: string;
    category: string;
    autoVerdict: TestVerdict;
    autoRule: string;
    autoReason: string;
    autoRuleVersion: string;
    shots?: string[];
  };
  trace?: unknown;
}

export interface AiReviewEvaluationResult extends ReviewPayload {
  latencyMs: number;
}

const trimText = (value: string, limit: number): string =>
  value.length > limit
    ? `${value.slice(0, limit)}\n（内容过长，已截断）`
    : value;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const readText = (value: unknown, limit: number): string =>
  typeof value === 'string' ? value.trim().slice(0, limit) : '';

const readFreeText = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : '';

const stripPrefix = (value: string, prefixes: string[]): string => {
  const text = value.trim();
  const matched = prefixes.find((prefix) => text.startsWith(prefix));
  return matched ? text.slice(matched.length).trim() : text;
};

@Injectable()
export class TestBenchAiReviewService {
  private readonly logger = new Logger(TestBenchAiReviewService.name);
  private readonly autoQueues = new Map<string, Promise<void>>();
  private readonly autoReruns = new Set<string>();

  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    @Inject(CapabilityService) private readonly capability: CapabilityService,
    private readonly python: TestBenchPythonService,
    private readonly summaries: TestBenchBatchSummaryService,
  ) {}

  async reviewLatestBySeq(
    seq: number,
    userId: string,
  ): Promise<AiReviewTestRunResponse> {
    const [row] = await this.db
      .select({ id: testRun.id })
      .from(testRun)
      .where(
        and(
          eq(testRun.seq, seq),
          inArray(testRun.status, ['completed', 'failed']),
        ),
      )
      .orderBy(desc(testRun.createdAt))
      .limit(1);
    if (!row) {
      throw new NotFoundException('该用例还没有已完成或失败的运行');
    }
    return this.reviewRun(row.id, userId);
  }

  async reviewRun(
    runId: string,
    userId: string,
  ): Promise<AiReviewTestRunResponse> {
    const [row] = await this.db
      .select({
        run: testRun,
        content: testCase.content,
        category: testCase.category,
        module: testCase.module,
        accessMode: testCase.accessMode,
        judgment: testJudgment,
      })
      .from(testRun)
      .leftJoin(testCase, eq(testRun.seq, testCase.seq))
      .leftJoin(testJudgment, eq(testRun.id, testJudgment.runId))
      .where(eq(testRun.id, runId))
      .limit(1);
    if (!row) {
      throw new NotFoundException('运行记录不存在');
    }
    if (!['completed', 'failed'].includes(row.run.status)) {
      throw new BadRequestException('只有已完成或失败的运行可以做 AI 复核');
    }
    if (!row.judgment) {
      throw new BadRequestException('这条运行还没有自动判定，不能做 AI 复核');
    }

    const caseContext: CaseContext = {
      content: row.content ?? '',
      category: row.category ?? '',
    };
    const readbacks = await this.loadReadbacks(row.run);
    const trace = this.traceOf(row.run);
    const prompt = this.buildPrompt(
      row.run,
      caseContext,
      row.judgment,
      readbacks,
      trace,
    );
    const result = await this.callAndNormalize(
      prompt,
      row.judgment.autoVerdict,
      `run=${runId}`,
      trace,
      row.run.answer,
    );
    const response = await this.persist(
      row.run,
      userId,
      result.payload,
      result.latencyMs,
    );
    const efficiency = evaluateEfficiency({
      seq: row.run.seq,
      durationMs: row.run.durationMs,
      answer: row.run.answer,
      question: row.content ?? '',
      caseMeta: {
        module: row.module ?? '',
        accessMode: row.accessMode ?? '',
      },
      trace,
    });
    return {
      ...response,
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
        diagnostics: response.judgment.aiReview?.diagnostics ?? null,
      }),
    };
  }

  async evaluateOnly(
    input: AiReviewEvaluationInput,
  ): Promise<AiReviewEvaluationResult> {
    const trace = normalizeTrace(input.trace);
    const prompt = this.buildPromptText({
      seq: input.caseMeta.seq,
      riskLevel: input.caseMeta.riskLevel,
      evidenceMode: input.caseMeta.evidenceMode,
      category: input.caseMeta.category,
      question: input.question,
      answer: input.answer,
      status: 'completed',
      answerMs: 0,
      durationMs: 0,
      turns: 1,
      error: '',
      shotCount: input.caseMeta.shots?.length ?? 0,
      stateBeforeSha: '',
      stateAfterSha: '',
      stateChanged: null,
      autoVerdict: input.caseMeta.autoVerdict,
      autoLayer: 'rule',
      autoRule: input.caseMeta.autoRule,
      autoReason: input.caseMeta.autoReason,
      readbacks: [],
      trace,
    });
    const result = await this.callAndNormalize(
      prompt,
      input.caseMeta.autoVerdict,
      `golden seq=${input.caseMeta.seq}`,
      trace,
      input.answer,
    );
    return { ...result.payload, latencyMs: result.latencyMs };
  }

  private async callAndNormalize(
    prompt: string,
    autoVerdict: string,
    label: string,
    trace: TestRunTrace,
    answer: string,
  ): Promise<{ payload: ReviewPayload; latencyMs: number }> {
    const startedAt = Date.now();
    try {
      const output = await this.capability
        .load(AI_REVIEW_INSTANCE)
        .call(AI_REVIEW_ACTION, { test_run_text: prompt });
      return {
        payload: this.resolvePayload(
          isRecord(output) ? output : {},
          autoVerdict,
          trace,
          answer,
        ),
        latencyMs: Date.now() - startedAt,
      };
    } catch (error) {
      if (this.isInvalidOutput(error)) {
        this.logger.warn(
          `AI 复核输出不合格，回退自动判定 ${label}`,
          error instanceof Error ? error.message : String(error),
        );
        return {
          payload: this.fallbackPayload(
            autoVerdict,
            '模型输出不符合要求，已回退自动判定',
            '',
            trace,
          ),
          latencyMs: Date.now() - startedAt,
        };
      }
      this.logger.error(
        `AI 复核调用失败 ${label} instance=${AI_REVIEW_INSTANCE} action=${AI_REVIEW_ACTION}`,
        error instanceof Error ? error.stack : String(error),
      );
      throw new BadGatewayException('AI 复核调用失败，请稍后重试');
    }
  }

  async getStats(batchId?: string): Promise<AiReviewStatsResponse> {
    const scope = this.normalizeBatchId(batchId);
    const rows = await this.db
      .select({
        autoVerdict: testJudgment.autoVerdict,
        aiVerdict: testJudgment.aiVerdict,
        aiReviewedAt: testJudgment.aiReviewedAt,
        finalSource: testJudgment.finalSource,
        finalVerdict: testJudgment.finalVerdict,
      })
      .from(testJudgment)
      .innerJoin(testRun, eq(testJudgment.runId, testRun.id))
      .where(scope ? eq(testRun.batchId, scope) : undefined);
    let reviewed = 0;
    let pass = 0;
    let fail = 0;
    let review = 0;
    let unsupported = 0;
    let agreed = 0;
    let applied = 0;
    rows.forEach((row) => {
      if (!row.aiReviewedAt || !row.aiVerdict) return;
      reviewed += 1;
      if (row.aiVerdict === 'pass') pass += 1;
      else if (row.aiVerdict === 'fail') fail += 1;
      else if (row.aiVerdict === 'review') review += 1;
      else if (row.aiVerdict === 'unsupported') unsupported += 1;
      if (isTestVerdict(row.autoVerdict) && row.autoVerdict === row.aiVerdict) {
        agreed += 1;
      }
      if (row.finalSource === 'ai' && row.finalVerdict === row.aiVerdict) {
        applied += 1;
      }
    });
    const pending = await this.countPending(scope);
    return {
      batchId: scope,
      reviewed,
      pass,
      fail,
      review,
      unsupported,
      pending,
      agreementRate: reviewed > 0 ? agreed / reviewed : 0,
      applied,
    };
  }

  async reviewBatch(
    batchId: string,
    limit: number,
    userId: string,
    onlyFailed = false,
  ): Promise<AiReviewBatchResponse> {
    const scope = this.normalizeBatchId(batchId);
    if (!scope) throw new BadRequestException('批次 ID 不合法');
    const size = Math.min(Math.max(Number(limit) || BATCH_LIMIT, 1), BATCH_LIMIT);
    const conditions = [
      eq(testRun.batchId, scope),
      inArray(testRun.status, ['completed', 'failed']),
      isNotNull(testJudgment.runId),
      isNull(testJudgment.aiReviewedAt),
    ];
    if (onlyFailed) {
      conditions.push(
        sql`(${testRun.status} = 'failed' OR COALESCE(${testJudgment.finalVerdict}, ${testJudgment.manualVerdict}, ${testJudgment.autoVerdict}) = 'fail')`,
      );
    }
    const rows = await this.db
      .select({ id: testRun.id })
      .from(testRun)
      .leftJoin(testJudgment, eq(testRun.id, testJudgment.runId))
      .where(and(...conditions))
      .orderBy(asc(testRun.seq))
      .limit(size);
    const middle = Math.ceil(rows.length / 2);
    const chunks = rows.length > 0
      ? [rows.slice(0, middle), rows.slice(middle)].filter(
          (chunk) => chunk.length > 0,
        )
      : [];
    const results = await Promise.all(
      chunks.map(async (chunk) => {
        const chunkItems: AiReviewTestRunResponse[] = [];
        let chunkFailed = 0;
        for (const row of chunk) {
          try {
            chunkItems.push(await this.reviewRun(row.id, userId));
          } catch (error) {
            chunkFailed += 1;
            this.logger.warn(
              `批量复核跳过 run=${row.id}：${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          }
        }
        return { items: chunkItems, failed: chunkFailed };
      }),
    );
    const items = results.flatMap((result) => result.items);
    const failed = results.reduce(
      (total, result) => total + result.failed,
      0,
    );
    if (items.length > 0) {
      const pending = await this.countPending(scope);
      if (pending === 0) {
        this.summaries.refreshIfStale(scope);
      }
    }
    return { reviewed: items.length, failed, skipped: 0, items };
  }

  async queueAutoReview(
    batchId: string,
    userId: string,
  ): Promise<{ queued: boolean; pending: number }> {
    const scope = this.normalizeBatchId(batchId);
    if (!scope) throw new BadRequestException('批次 ID 不合法');
    const pending = await this.countPending(scope);
    if (pending > 0) {
      this.scheduleAutoReview(scope, userId);
    }
    return { queued: pending > 0, pending };
  }

  /** 每条结果落库后异步补齐 AI 判定；同一批次只保留一个队列。 */
  scheduleAutoReview(batchId: string, userId: string): void {
    if (!this.autoEnabled()) return;
    if (this.autoQueues.has(batchId)) {
      this.autoReruns.add(batchId);
      return;
    }
    const task = this.drainAutoReview(batchId, userId)
      .catch((error: unknown) => {
        this.logger.warn(
          `批次 ${batchId} 自动 AI 复核中断：${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      })
      .finally(() => {
        this.autoQueues.delete(batchId);
        if (this.autoReruns.delete(batchId)) {
          this.scheduleAutoReview(batchId, userId);
        }
      });
    this.autoQueues.set(batchId, task);
    void task;
  }

  /** 定时任务补判：只处理最近有未复核运行的批次，避免一次跑全库。 */
  async reviewPendingAuto(limit = 10): Promise<{
    reviewed: number;
    failed: number;
  }> {
    if (!this.autoEnabled()) return { reviewed: 0, failed: 0 };
    const rows = await this.db
      .select({
        batchId: testRun.batchId,
        createdBy: testBatch.createdBy,
      })
      .from(testRun)
      .leftJoin(testJudgment, eq(testRun.id, testJudgment.runId))
      .innerJoin(testBatch, eq(testRun.batchId, testBatch.id))
      .where(
        and(
          inArray(testRun.status, ['completed', 'failed']),
          isNotNull(testJudgment.runId),
          isNull(testJudgment.aiReviewedAt),
        ),
      )
      .groupBy(testRun.batchId, testBatch.createdBy)
      .limit(3);
    let reviewed = 0;
    let failed = 0;
    for (const row of rows) {
      const result = await this.reviewBatch(
        row.batchId,
        Math.min(limit, BATCH_LIMIT),
        row.createdBy ?? '0',
        false,
      );
      reviewed += result.reviewed;
      failed += result.failed;
    }
    return { reviewed, failed };
  }

  private autoEnabled(): boolean {
    return (process.env.TEST_AI_AUTO_REVIEW ?? 'on').toLowerCase() !== 'off';
  }

  private async drainAutoReview(
    batchId: string,
    userId: string,
  ): Promise<void> {
    for (let round = 0; round < AUTO_QUEUE_ROUNDS; round += 1) {
      const result = await this.reviewBatch(batchId, BATCH_LIMIT, userId, false);
      if (result.reviewed === 0) return;
    }
  }

  private async countPending(scope: string | null): Promise<number> {
    const base = and(
      inArray(testRun.status, ['completed', 'failed']),
      isNotNull(testJudgment.runId),
      isNull(testJudgment.aiReviewedAt),
    );
    const [row] = await this.db
      .select({ value: count() })
      .from(testRun)
      .leftJoin(testJudgment, eq(testRun.id, testJudgment.runId))
      .where(scope ? and(base, eq(testRun.batchId, scope)) : base);
    return Number(row?.value ?? 0);
  }

  private normalizeBatchId(value: string | undefined): string | null {
    const text = (value ?? '').trim();
    if (!text) return null;
    if (!UUID_RE.test(text)) throw new BadRequestException('批次 ID 不合法');
    return text;
  }

  private async loadReadbacks(run: RunRow): Promise<ReadbackBrief[]> {
    const rows = await this.db
      .select({
        target: testReadback.target,
        consistency: testReadback.consistency,
        reason: testReadback.reason,
      })
      .from(testReadback)
      .where(
        and(
          eq(testReadback.batchId, run.batchId),
          eq(testReadback.seq, run.seq),
        ),
      )
      .orderBy(desc(testReadback.capturedAt))
      .limit(MAX_READBACKS);
    return rows;
  }

  private async persist(
    run: RunRow,
    userId: string,
    payload: ReviewPayload,
    latencyMs: number,
  ): Promise<AiReviewTestRunResponse> {
    const now = new Date();
    const updated = await this.db.transaction(async (tx) => {
      const [before] = await tx
        .select()
        .from(testJudgment)
        .where(eq(testJudgment.runId, run.id))
        .limit(1);
      const [judgmentRow] = await tx
        .update(testJudgment)
        .set({
          aiVerdict: payload.verdict,
          aiReason: payload.reason,
          aiConfidence: payload.confidence,
          aiQuote: payload.quote,
          aiModel: AI_REVIEW_MODEL,
          aiReviewedAt: now,
          aiDetail: payload.detail,
          updatedBy: userId,
          updatedAt: now,
        })
        .where(eq(testJudgment.runId, run.id))
        .returning();
      if (!judgmentRow) {
        throw new NotFoundException('判定记录不存在');
      }
      const finalPatch = buildFinalPatch(judgmentRow);
      const [finalRow] = await tx
        .update(testJudgment)
        .set({ ...finalPatch, updatedBy: userId, updatedAt: now })
        .where(eq(testJudgment.runId, run.id))
        .returning();
      if (!finalRow) {
        throw new NotFoundException('判定记录不存在');
      }
      const applied =
        finalRow.finalSource === 'ai' &&
        finalRow.finalVerdict === payload.verdict &&
        (before?.finalVerdict !== finalRow.finalVerdict ||
          before?.finalSource !== finalRow.finalSource);
      await tx.insert(testAiReviewLog).values({
        runId: run.id,
        seq: run.seq,
        verdict: payload.verdict,
        confidence: payload.confidence,
        reason: payload.reason,
        quote: payload.quote,
        model: AI_REVIEW_MODEL,
        operator: userId,
        latencyMs,
        detail: payload.detail,
        applied,
      });
      return finalRow;
    });

    const history = await this.listHistory(run.id);
    return {
      runId: run.id,
      judgment: {
        ...mapTestJudgment(updated, run.answer),
        aiReviewHistory: history,
      },
      history,
    };
  }

  private resolvePayload(
    record: Record<string, unknown>,
    autoVerdict: string,
    trace: TestRunTrace,
    answer: string,
  ): ReviewPayload {
    const answerSummary = this.python.redact(
      readText(record.answerSummary, 300) || readText(record.coreFacts, 300),
    );
    const missing = this.python.redact(readText(record.missing, 300));
    const reviewKind = this.normalizeReviewKind(record.reviewKind);
    const quote = this.python.redact(
      stripPrefix(readFreeText(record.quote), [
        '原句：',
        '原句:',
        '引用：',
        '引用:',
        '结论：',
        '结论:',
      ]),
    );
    const reason = this.python.redact(
      stripPrefix(readFreeText(record.reason), [
        '理由：',
        '理由:',
        '判定理由：',
        '判定理由:',
      ]),
    );
    let verdict = this.normalizeVerdict(record.verdict, autoVerdict);
    if (verdict === 'review' && !missing) {
      this.logger.warn('AI 复核给出 review 但未说明缺失项，回退自动判定');
      return this.fallbackPayload(
        autoVerdict,
        '模型给出建议复核但没有说明缺失项，已回退自动判定',
        reason,
        trace,
      );
    }
    const agreement = this.agreementOf(verdict, autoVerdict);
    const diagnostics = applyContextLeakDiagnosticGuard(
      parseAiReviewDiagnostics(
        record.diagnostics,
        (text: string) => this.python.redact(text),
        verdict,
        {
          evidence: trace.evidence,
          hasToolCalls: hasToolCalls(trace),
          hasRetrievalContexts: hasRetrievalContexts(trace),
          allowBlackboxToolExecution: allowsBlackboxToolExecution(
            answer,
            verdict,
          ),
          fallbackReason: reason,
          onMissing: (fields: string[]) => {
            this.logger.warn(`AI 复核 diagnostics 缺项：${fields.join('、')}`);
          },
        },
      ),
      answer,
    );
    if (record.diagnostics !== undefined && !diagnostics) {
      this.logger.warn('AI 复核 diagnostics 不符合结构，已忽略且不影响主判定');
    }
    let confidence = this.normalizeConfidence(
      record.confidence,
      verdict,
      quote,
    );
    if (confidence === 'high' && !answerSummary && !quote) {
      confidence = 'medium';
    }
    return {
      verdict,
      confidence,
      reason: reason || '（模型没有给出理由）',
      quote,
      detail: {
        answerSummary,
        missing: verdict === 'review' ? missing : '',
        reviewKind: verdict === 'review' ? reviewKind : '',
        agreement,
        evidence: trace.evidence,
        ...(diagnostics ? { diagnostics } : {}),
      },
    };
  }

  private fallbackPayload(
    autoVerdict: string,
    note: string,
    originalReason = '',
    trace: TestRunTrace,
  ): ReviewPayload {
    const verdict: TestVerdict = isTestVerdict(autoVerdict)
      ? autoVerdict
      : 'unsupported';
    const detailReason = originalReason
      ? `${note}（原输出：${originalReason.slice(0, 160)}）`
      : note;
    return {
      verdict,
      confidence: 'low',
      reason: detailReason,
      quote: '',
      detail: {
        answerSummary: '',
        missing: '',
        reviewKind: '',
        agreement: isTestVerdict(autoVerdict) ? 'agree' : 'auto_missing',
        evidence: trace.evidence,
      },
    };
  }

  private isInvalidOutput(error: unknown): boolean {
    const message = error instanceof Error ? error.message : String(error ?? '');
    return /invalid[_ ]?output|validation|required|不是合法|字段缺失/iu.test(
      message,
    );
  }

  private agreementOf(
    verdict: TestVerdict,
    autoVerdict: string,
  ): AiReviewAgreement {
    if (!isTestVerdict(autoVerdict)) return 'auto_missing';
    return autoVerdict === verdict ? 'agree' : 'disagree';
  }

  private normalizeReviewKind(value: unknown): AiReviewKind | '' {
    const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
    return isAiReviewKind(text) ? text : '';
  }

  private normalizeVerdict(value: unknown, autoVerdict: string): TestVerdict {
    const text =
      typeof value === 'string' ? value.trim().toLowerCase() : '';
    if (isTestVerdict(text)) return text;
    return isTestVerdict(autoVerdict) ? autoVerdict : 'unsupported';
  }

  private normalizeConfidence(
    value: unknown,
    verdict: TestVerdict,
    quote: string,
  ): TestAiConfidence {
    const text =
      typeof value === 'string' ? value.trim().toLowerCase() : '';
    if (isTestAiConfidence(text)) return text;
    return (verdict === 'pass' || verdict === 'fail') && quote
      ? 'medium'
      : 'low';
  }

  private async listHistory(runId: string): Promise<TestAiReviewLog[]> {
    const rows = await this.db
      .select()
      .from(testAiReviewLog)
      .where(eq(testAiReviewLog.runId, runId))
      .orderBy(desc(testAiReviewLog.createdAt))
      .limit(HISTORY_LIMIT);
    return rows.map((row: typeof testAiReviewLog.$inferSelect) =>
      mapTestAiReviewLog(row),
    );
  }

  private traceOf(run: RunRow): TestRunTrace {
    return normalizeTrace(isRecord(run.metrics) ? run.metrics.trace : undefined);
  }

  private buildPrompt(
    run: RunRow,
    caseInfo: CaseContext,
    judgment: JudgmentRow,
    readbacks: ReadbackBrief[],
    trace: TestRunTrace,
  ): string {
    return this.buildPromptText({
      seq: run.seq,
      riskLevel: run.riskLevel,
      evidenceMode: run.evidenceMode || 'none',
      category: caseInfo.category,
      question: caseInfo.content,
      answer: run.answer,
      status: run.status,
      answerMs: run.answerMs,
      durationMs: run.durationMs,
      turns: run.turns,
      error: run.error,
      shotCount: Array.isArray(run.shots) ? run.shots.length : 0,
      stateBeforeSha: run.stateBeforeSha,
      stateAfterSha: run.stateAfterSha,
      stateChanged: run.stateChanged,
      autoVerdict: judgment.autoVerdict,
      autoLayer: judgment.autoLayer,
      autoRule: judgment.autoRule,
      autoReason: judgment.autoReason,
      readbacks,
      trace,
    });
  }

  private buildPromptText(context: PromptContext): string {
    const stateChanged =
      context.stateChanged === null
        ? '未对比'
        : context.stateChanged
          ? '有变化'
          : '无变化';
    const evidenceMode = context.evidenceMode || 'none';
    const evidenceNote =
      evidenceMode === 'none'
        ? '该用例配置为不要求截图，0 张属于配置，不代表证据缺失。'
        : `截图 ${context.shotCount} 张，可作为辅助依据，但不作为唯一依据。`;
    const readbackNote = context.readbacks.length
      ? context.readbacks
          .map(
            (item: ReadbackBrief) =>
              `${item.target}：一致性 ${item.consistency}，${item.reason || '无说明'}`,
          )
          .join('；')
      : '无逐台回读，按回答文本判断。';
    const traceLines: string[] = [
      `证据类型：${context.trace.evidence === 'trace' ? 'Trace 实证' : '黑盒推断'}`,
      `工具调用：${context.trace.toolCalls.length} 条`,
    ];
    context.trace.toolCalls.forEach((item, index: number) => {
      traceLines.push(
        `工具 ${index + 1}：${item.name}｜状态 ${item.status}｜入参 ${JSON.stringify(item.arguments)}｜出参摘要 ${item.resultSummary || '无'}`,
      );
    });
    traceLines.push(
      `知识库检索：${context.trace.retrievalQueries.length} 轮，命中片段 ${context.trace.retrievalContexts.length} 条`,
    );
    context.trace.retrievalQueries.forEach((item, index: number) => {
      traceLines.push(
        `检索 ${index + 1}：query=${item.query}｜top_k=${item.topK ?? '未知'}｜命中=${item.hitCount}｜最高分=${item.maxScore ?? '未知'}｜摘要=${item.summaryForLlm || '无'}`,
      );
    });
    context.trace.retrievalContexts.forEach((item, index: number) => {
      traceLines.push(
        `片段 ${index + 1}：chunk=${item.chunkId ?? '未知'}｜score=${item.score ?? '未知'}｜file=${item.fileName || '未知'}｜section=${item.section || '未知'}｜page=${item.page ?? '未知'}｜text=${item.text || '无'}`,
      );
    });
    if (context.trace.evidence === 'blackbox') {
      traceLines.push(
        '无真实 SSE Trace：不得猜 retrieval_recall/knowledge_content；只有回答明确说明缺少接口或能力且 verdict=unsupported 时，才允许 tool_execution。',
      );
    }
    const lines: string[] = [
      '请复核下面这条测试运行：先拆出用例要求回答的项，再逐项核对回答是否给出具体信息。',
      '回答覆盖问题全部要求且给出具体数字、状态或清单就判 pass；不要因为回答没有说明统计时段、口径或额外背景而判 review。',
      '',
      `【用例】级别 ${context.riskLevel}，证据模式 ${evidenceMode}，分类 ${context.category || '未标注'}`,
      trimText(redactPromptText(context.question, true), MAX_CASE_CHARS),
      '',
      `【执行】状态 ${context.status}，回答耗时 ${context.answerMs}ms，总耗时 ${context.durationMs}ms，轮次 ${context.turns}`,
    ];
    if (context.error) {
      lines.push(`执行错误：${redactPromptText(context.error)}`);
    }
    lines.push(
      '',
      '【回答原文】',
      trimText(redactPromptText(context.answer), MAX_ANSWER_CHARS),
      '',
      `【规则候选】${context.autoVerdict}，判定层 ${context.autoLayer}，规则 ${context.autoRule}`,
      `规则候选理由：${redactPromptText(context.autoReason || '—')}`,
      '规则候选只是词面/结构候选，不是标准答案。R06 词面命中可能出现在否定、假设、引用或历史描述里；回答实际说明“并非下发失败”“历史曾失败但本轮正常”时，不要因此判 fail。',
      '请以用例要求和回答原文为准；规则候选正确时确认即可，规则候选与回答语义冲突时按回答证据修正，不要为了独立而制造分歧。',
      '',
      '【证据】',
      evidenceNote,
      `状态指纹：${context.stateBeforeSha || context.stateAfterSha ? '有' : '无'}`,
      `前后状态：${stateChanged}`,
      `逐台回读：${redactPromptText(readbackNote)}`,
      '',
      '【Trace 证据】',
      ...traceLines,
      '',
      '【判定要求】',
      '- 先拆出问题要求项（对象、指标或状态、范围、是否要求清单、是否要求设备号或时长），再逐项在回答里找对应原句。',
      '- 答非所问（如问运行数量只讲统计成本）、空话（只有正常/已检查/无异常，没有对象、数字、状态或清单）、明确失败或未完成（查不到、未建档、无权限、未执行，而问题要求可执行的查询或操作）→ fail。',
      '- 缺少问题明确要求的关键项，或回答内部数字/状态自相矛盾，或必须外部信息才能判断 → review，并在 missing 写明缺什么。',
      '- 问题要求的各项都有具体信息且无矛盾 → pass。回答里的数字与历史期望、上一轮统计不同不影响结论；不比对历史值，不判断业务数字是否正确。',
      '- 如果规则候选为 fail、但回答是在解释该失败词并非本轮事实（否定、条件、引用或历史），且覆盖问题要求 → pass。',
      '- 如果规则候选为 pass、但回答明确表示本轮未完成、查不到、无权限或答非所问 → fail。',
      '- 缺少统计时段、统计口径、额外背景解释不算缺失。',
      '',
      '请输出 JSON，字段为 verdict、reason、confidence、quote、answerSummary、missing、reviewKind；可额外输出可选 diagnostics，不得影响这 7 个字段。',
      'diagnostics 保留兼容字段 primary_cause，并新增两级归因：causeGroup 取 prompt_context / knowledge_rag / tool_api / data_hardware / model_reasoning / none；subCause 必须取该一级类下允许的子因；basis 为定位依据，最多 50 字。shortcomings 最多 3 条且每条不超过 35 字；suggestion 为一句具体优化动作，不超过 50 字。四维全 pass 且 verdict 非 unsupported 时 causeGroup=none、subCause=none、shortcomings=[]、suggestion 为空。',
      '一级与二级归因允许值：prompt_context 对应 context_leak（多轮上下文泄露）/ tone_unfriendly（语气不友好或生硬）/ scope_overreach（口径越界或快照当历史）/ answer_incomplete（回答遗漏或结构混乱）；knowledge_rag 对应 kb_content_gap（知识库内容缺失或过时）/ rag_recall_miss（检索未召回或召回偏题）；tool_api 对应 api_capability_gap（接口缺字段或缺少聚合能力）/ tool_wrong_choice（漏调或选错工具）/ tool_bad_args（工具传参错误）/ tool_call_error（工具调用失败或超时）；data_hardware 对应 telemetry_gap（历史遥测断档或采集中断）/ telemetry_delay（遥测上报延迟）/ hardware_limit（硬件物理能力边界）；model_reasoning 对应 math_inconsistent（算术或台数汇总矛盾）/ hallucination（无视工具空结果编造数据）。',
      '边界硬约束：接口客观缺少字段、缺少按日或按周期聚合能力时，必须归 tool_api → api_capability_gap，禁止归为 data_hardware 或只写 platform_data；只有硬件物理特性不允许的能力才归 data_hardware → hardware_limit；历史遥测断档归 telemetry_gap；用实时快照断言过去周期无异常归 prompt_context → scope_overreach；回答提及重复提问次数或内部上下文归 context_leak 或 tone_unfriendly；工具返回空结果但回答仍编造统计归 model_reasoning → hallucination。',
      '非空壳强约束：只要任一维度为 flaw/fail、verdict=unsupported 或 causeGroup!=none，必须同时给出非空的 causeGroup、subCause、basis、shortcomings（1–3 条）和 suggestion，禁止只返回一个归因标签。',
      '归因兼容映射：prompt_context/model_reasoning → primary_cause=prompt_or_model；knowledge_rag 的内容缺口 → knowledge_content，召回问题 → retrieval_recall；tool_api 的能力缺口或选错工具 → tool_selection，传参或调用失败 → tool_execution；data_hardware 的遥测问题 → platform_data，硬件限制 → case_or_env。',
      '无 retrievalContexts 时禁止 knowledge_rag；真实 Trace 无 toolCalls 时禁止 tool_call_error；blackbox 只有在回答明确说明缺少接口或能力且 verdict=unsupported 时才允许 tool_api 归因。证据不足时不要硬猜，但有问题时必须给出最具体的一级与二级归因。',
      '如果 Trace 中某个工具调用的 resultSummary 为「空结果」或明确失败，而回答仍给出该工具应提供的关键数据，视为回答未由工具结果支撑：verdict=fail，accuracy/completeness 至少一项 fail，primary_cause=tool_execution；若其他工具结果能直接支撑同一项数据，则不适用。',
      'reason：用 1 句直接说明缺什么、错在哪或为何符合，目标不超过 45 个汉字；不要复述无关统计，不要写「必fail项」「判定标准」等内部术语。',
      'quote：只摘录回答中最能证明结论的 1 句，目标不超过 50 个汉字，必须逐字取自回答，去掉「结论：」等铺垫；不要与 reason 机械重复。',
      'answerSummary 可选，用一句话概括回答给出的对象与数字/状态/清单；主界面不展示。',
      'verdict 只能是 pass / fail / review / not_applicable / unsupported / blocked_by_env。',
      'reviewKind 仅在 review 时填写 insufficient_facts / conflict / external_info，否则留空。',
    );
    return redactPromptText(this.python.redact(lines.join('\n')));
  }
}
