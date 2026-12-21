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
import { and, desc, eq } from 'drizzle-orm';
import {
  isTestCaseQualityLevel,
  type TestCaseQuality,
  type TestCaseQualityResponse,
  type TestCaseQualityScanResponse,
} from '@shared/api.interface';
import { testCase, testRun } from '../../database/schema';
import { TestBenchPythonService } from './test-bench-python.service';
import {
  callWithTimeout,
  isRecord,
  trimAiText,
} from './test-bench-ai-support';

const QUALITY_INSTANCE = 'test_case_quality_check_1';
const QUALITY_ACTION = 'textToJson';
const MAX_CASE_CHARS = 2000;

@Injectable()
export class TestBenchCaseQualityService {
  private readonly logger = new Logger(TestBenchCaseQualityService.name);

  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    @Inject(CapabilityService) private readonly capability: CapabilityService,
    private readonly python: TestBenchPythonService,
  ) {}

  async check(seq: number, userId: string): Promise<TestCaseQualityResponse> {
    const [row] = await this.db
      .select()
      .from(testCase)
      .where(and(eq(testCase.seq, seq), eq(testCase.active, true)))
      .limit(1);
    if (!row) {
      throw new NotFoundException('用例不存在或已下线');
    }
    const [lastRun] = await this.db
      .select({ status: testRun.status, createdAt: testRun.createdAt })
      .from(testRun)
      .where(eq(testRun.seq, seq))
      .orderBy(desc(testRun.createdAt))
      .limit(1);

    const startedAt = Date.now();
    let output: unknown;
    try {
      const call = this.capability.load(QUALITY_INSTANCE).call(QUALITY_ACTION, {
        test_case_text: this.buildPrompt(row, lastRun ?? null),
      });
      output = await callWithTimeout(call);
    } catch (error) {
      this.logger.error(
        `用例质检调用失败 seq=${seq} instance=${QUALITY_INSTANCE}`,
        error instanceof Error ? error.stack : String(error),
      );
      throw new BadGatewayException('AI 质检调用失败，请稍后重试');
    }

    const record: Record<string, unknown> = isRecord(output) ? output : {};
    const level = this.normalizeLevel(record.level);
    const issue = this.python.redact(trimAiText(record.issue, 240));
    const suggestion = this.python.redact(trimAiText(record.suggestion, 300));
    const now = new Date();
    await this.db
      .update(testCase)
      .set({
        qualityLevel: level,
        qualityIssue: issue,
        qualitySuggestion: suggestion,
        qualityCheckedAt: now,
        updatedAt: now,
        updatedBy: userId,
      })
      .where(eq(testCase.seq, seq));

    this.logger.log(
      `用例质检完成 seq=${seq} level=${level} latency=${Date.now() - startedAt}ms`,
    );
    return {
      quality: {
        level,
        issue,
        suggestion,
        checkedAt: now.toISOString(),
      },
    };
  }

  async scan(
    seqs: number[],
    userId: string,
  ): Promise<TestCaseQualityScanResponse> {
    const unique = Array.from(new Set(seqs)).slice(0, 5);
    const items: Array<{ seq: number; quality: TestCaseQuality }> = [];
    let lastError: unknown;
    for (const seq of unique) {
      try {
        const result = await this.check(seq, userId);
        items.push({ seq, quality: result.quality });
      } catch (error) {
        lastError = error;
        this.logger.warn(
          `批量质检单条失败 seq=${seq}`,
          error instanceof Error ? error.stack : String(error),
        );
      }
    }
    if (items.length === 0 && lastError) {
      if (lastError instanceof NotFoundException) throw lastError;
      throw new BadGatewayException('批量质检全部失败，请稍后重试');
    }
    return { items };
  }

  private buildPrompt(
    row: typeof testCase.$inferSelect,
    lastRun: { status: string; createdAt: Date } | null,
  ): string {
    const attachment = row.attachment.trim() ? '已挂附件' : '无附件';
    const executed = lastRun
      ? `已执行，最近一次状态 ${lastRun.status}`
      : '尚未执行';
    const content =
      row.content.length > MAX_CASE_CHARS
        ? `${row.content.slice(0, MAX_CASE_CHARS)}\n（内容过长，已截断）`
        : row.content;
    const lines: string[] = [
      '请检查下面这条测试用例的质量，判断它是否描述清晰、可被稳定判定、证据配置是否足够。',
      '',
      `【元信息】序号 ${row.seq}，级别 ${row.riskLevel}，证据模式 ${row.evidenceMode}，访问类型 ${row.accessMode}`,
      `【附件】${attachment}；【执行情况】${executed}`,
    ];
    if (row.historyResult.trim()) {
      lines.push(`【历史结果】${row.historyResult.trim().slice(0, 500)}`);
    }
    lines.push('', '【用例内容】', content, '', '请输出 JSON，字段为 level、issue、suggestion。');
    return this.python.redact(lines.join('\n'));
  }

  private normalizeLevel(value: unknown): 'ok' | 'warn' | 'bad' {
    const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
    return isTestCaseQualityLevel(text) ? text : 'warn';
  }
}
