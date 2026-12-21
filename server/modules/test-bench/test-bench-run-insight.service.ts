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
import { and, desc, eq, inArray } from 'drizzle-orm';
import {
  isRunInsightCategory,
  isTestAiConfidence,
  type TestRunInsightResponse,
} from '@shared/api.interface';
import { testCase, testJudgment, testRun, testRunInsight } from '../../database/schema';
import { mapTestRunInsight } from './test-bench.mapper';
import { TestBenchPythonService } from './test-bench-python.service';
import { callWithTimeout, isRecord, trimAiText } from './test-bench-ai-support';

const INSIGHT_INSTANCE = 'test_failure_attribution_1';
const INSIGHT_ACTION = 'textToJson';
const INSIGHT_MODEL = 'ai-text-to-json/test_failure_attribution_1';
const MAX_CASE_CHARS = 1500;
const MAX_ANSWER_CHARS = 6000;
const FAILED_STATUSES = ['failed', 'error', 'timeout'];

type RunRow = typeof testRun.$inferSelect;
type JudgmentRow = typeof testJudgment.$inferSelect;

const finalVerdictOf = (judgment: JudgmentRow | null): string =>
  judgment
    ? (judgment.finalVerdict || judgment.manualVerdict || judgment.autoVerdict)
    : '';

@Injectable()
export class TestBenchRunInsightService {
  private readonly logger = new Logger(TestBenchRunInsightService.name);

  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    @Inject(CapabilityService) private readonly capability: CapabilityService,
    private readonly python: TestBenchPythonService,
  ) {}

  async generateBySeq(
    seq: number,
    userId: string,
  ): Promise<TestRunInsightResponse> {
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
    return this.generate(row.id, userId);
  }

  async generate(
    runId: string,
    userId: string,
  ): Promise<TestRunInsightResponse> {
    const [row] = await this.db
      .select({
        run: testRun,
        content: testCase.content,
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
    if (!this.isFailedRun(row.run, row.judgment)) {
      throw new BadRequestException('只有失败或未通过的运行可以做 AI 归因');
    }

    const startedAt = Date.now();
    let output: unknown;
    try {
      const call = this.capability
        .load(INSIGHT_INSTANCE)
        .call(INSIGHT_ACTION, {
          failure_text: this.buildPrompt(row.run, row.content ?? '', row.judgment),
        });
      output = await callWithTimeout(call);
    } catch (error) {
      this.logger.error(
        `AI 归因调用失败 run=${runId} instance=${INSIGHT_INSTANCE}`,
        error instanceof Error ? error.stack : String(error),
      );
      throw new BadGatewayException('AI 归因调用失败，请稍后重试');
    }

    const record: Record<string, unknown> = isRecord(output) ? output : {};
    const category = this.normalizeCategory(record.category);
    const confidence = this.normalizeConfidence(record.confidence);
    const summary =
      trimAiText(record.summary, 240) || '模型未给出明确结论，请结合回答原文人工判断';
    const suggestion = trimAiText(record.suggestion, 300);
    const latencyMs = Date.now() - startedAt;
    const now = new Date();

    const [saved] = await this.db
      .insert(testRunInsight)
      .values({
        runId,
        seq: row.run.seq,
        category,
        summary: this.python.redact(summary),
        suggestion: this.python.redact(suggestion),
        confidence,
        model: INSIGHT_MODEL,
        latencyMs,
        operator: userId,
        updatedBy: userId,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: testRunInsight.runId,
        set: {
          category,
          summary: this.python.redact(summary),
          suggestion: this.python.redact(suggestion),
          confidence,
          model: INSIGHT_MODEL,
          latencyMs,
          operator: userId,
          updatedBy: userId,
          updatedAt: now,
        },
      })
      .returning();
    if (!saved) {
      throw new BadGatewayException('AI 归因结果保存失败，请稍后重试');
    }
    return { insight: mapTestRunInsight(saved) };
  }

  private isFailedRun(run: RunRow, judgment: JudgmentRow | null): boolean {
    return (
      FAILED_STATUSES.includes(run.status) ||
      finalVerdictOf(judgment) === 'fail'
    );
  }

  private buildPrompt(
    run: RunRow,
    content: string,
    judgment: JudgmentRow | null,
  ): string {
    const screenshots = Array.isArray(run.shots) ? run.shots.length : 0;
    const stateChanged =
      run.stateChanged === null
        ? '未对比'
        : run.stateChanged
          ? '有变化'
          : '无变化';
    const lines: string[] = [
      '请对下面这条失败的测试运行做归因，判断问题出在站点、用例描述还是执行环境。',
      '',
      `【用例】序号 ${run.seq}，级别 ${run.riskLevel}，证据模式 ${run.evidenceMode}`,
      content.length > MAX_CASE_CHARS
        ? content.slice(0, MAX_CASE_CHARS)
        : content,
      '',
      `【执行】状态 ${run.status}，回答耗时 ${run.answerMs}ms，总耗时 ${run.durationMs}ms，轮次 ${run.turns}`,
    ];
    if (run.error) {
      lines.push(`执行错误：${run.error}`);
    }
    lines.push(
      '',
      '【回答原文】',
      run.answer.length > MAX_ANSWER_CHARS
        ? `${run.answer.slice(0, MAX_ANSWER_CHARS)}\n（内容过长，已截断）`
        : run.answer || '（空回答）',
      '',
    );
    if (judgment) {
      lines.push(
        `【自动判定】${judgment.autoVerdict}，判定层 ${judgment.autoLayer}，规则 ${judgment.autoRule}`,
        `自动判定理由：${judgment.autoReason || '—'}`,
        '',
      );
    }
    lines.push(
      '【证据】',
      `截图：${screenshots} 张`,
      `状态指纹：${run.stateBeforeSha || run.stateAfterSha ? '有' : '无'}`,
      `前后状态：${stateChanged}`,
      '',
      '请输出 JSON，字段为 category、summary、suggestion、confidence。',
    );
    return this.python.redact(lines.join('\n'));
  }

  private normalizeCategory(value: unknown): string {
    const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
    return isRunInsightCategory(text) ? text : 'unknown';
  }

  private normalizeConfidence(value: unknown): string {
    const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
    return isTestAiConfidence(text) ? text : 'low';
  }
}
