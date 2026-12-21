import {
  BadGatewayException,
  BadRequestException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import {
  DRIZZLE_DATABASE,
  type PostgresJsDatabase,
} from '@server/platform-core';
import { and, desc, eq, inArray } from 'drizzle-orm';
import {
  isTestFinalSource,
  isTestVerdict,
  type RejudgeR06Item,
  type RejudgeR06Response,
  type TestVerdict,
} from '@shared/api.interface';
import { testCase, testJudgment, testRun } from '../../database/schema';
import {
  JUDGE_RULE_VERSION,
  finalReasonOf,
  resolveFinalVerdict,
} from './test-bench-final-verdict';
import {
  TestBenchPythonService,
  type RejudgeTextResult,
} from './test-bench-python.service';

const MAX_SCAN = 500;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

interface Candidate {
  run: typeof testRun.$inferSelect;
  judgment: typeof testJudgment.$inferSelect;
  content: string;
}

@Injectable()
export class TestBenchRejudgeService {
  private readonly logger = new Logger(TestBenchRejudgeService.name);

  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    private readonly python: TestBenchPythonService,
  ) {}

  async rejudgeR06(
    input: { batchId?: string; dryRun?: boolean; limit?: number },
    userId: string,
  ): Promise<RejudgeR06Response> {
    const batchId = (input.batchId ?? '').trim();
    if (batchId && !UUID_RE.test(batchId)) {
      throw new BadRequestException('批次 ID 不合法');
    }
    const limit = Math.min(Math.max(Number(input.limit) || 200, 1), MAX_SCAN);
    const dryRun = input.dryRun !== false;
    const conditions = [
      eq(testJudgment.autoRule, 'R06'),
      inArray(testRun.status, ['completed', 'failed']),
    ];
    if (batchId) conditions.push(eq(testRun.batchId, batchId));
    const rows = await this.db
      .select({
        run: testRun,
        judgment: testJudgment,
        content: testCase.content,
      })
      .from(testRun)
      .innerJoin(testJudgment, eq(testRun.id, testJudgment.runId))
      .leftJoin(testCase, eq(testRun.seq, testCase.seq))
      .where(and(...conditions))
      .orderBy(desc(testRun.createdAt))
      .limit(limit);
    if (rows.length === 0) {
      return { dryRun, scanned: 0, changed: 0, items: [] };
    }

    let verdicts: RejudgeTextResult[];
    try {
      verdicts = await this.python.rejudgeTexts(
        rows.map((row: Candidate) => ({
          runId: row.run.id,
          seq: row.run.seq,
          content: row.content ?? '',
          riskLevel: row.run.riskLevel,
          evidenceMode: row.run.evidenceMode,
          status: row.run.status,
          answer: row.run.answer,
          error: row.run.error,
          stateChanged: row.run.stateChanged,
          stateBeforeSha: row.run.stateBeforeSha,
          stateAfterSha: row.run.stateAfterSha,
        })),
      );
    } catch (error) {
      this.logger.error(
        'R06 历史重评调用 Python 失败',
        error instanceof Error ? error.stack : String(error),
      );
      throw new BadGatewayException('规则重评执行失败，请稍后重试');
    }
    const byRun = new Map(
      verdicts.map((item) => [item.run_id, item]),
    );
    const changedItems: RejudgeR06Item[] = [];
    for (const row of rows) {
      const next = byRun.get(row.run.id);
      if (!next) continue;
      const autoVerdictBefore = this.verdictOf(row.judgment.autoVerdict);
      const autoVerdictAfter = this.verdictOf(next.verdict);
      const finalBefore = this.verdictOf(row.judgment.finalVerdict);
      const resolved = resolveFinalVerdict({
        autoVerdict: autoVerdictAfter,
        autoRule: next.rule,
        manualVerdict: row.judgment.manualVerdict,
        aiVerdict: row.judgment.aiVerdict,
        aiConfidence: row.judgment.aiConfidence,
      });
      const finalAfter = resolved.verdict;
      const changed =
        autoVerdictBefore !== autoVerdictAfter ||
        row.judgment.autoRule !== next.rule ||
        finalBefore !== finalAfter;
      if (!changed) continue;
      const finalSourceAfter = isTestFinalSource(resolved.source)
        ? resolved.source
        : 'rule';
      const finalReason = finalReasonOf({
        source: finalSourceAfter,
        manualReason: row.judgment.manualReason,
        aiReason: row.judgment.aiReason,
        autoReason: next.reason,
      });
      if (!dryRun) {
        await this.db
          .update(testJudgment)
          .set({
            autoVerdict: autoVerdictAfter,
            autoLayer: next.layer,
            autoRule: next.rule,
            autoReason: next.reason,
            autoRuleVersion: JUDGE_RULE_VERSION,
            finalVerdict: finalAfter,
            finalSource: finalSourceAfter,
            finalReason,
            updatedAt: new Date(),
            updatedBy: userId,
          })
          .where(eq(testJudgment.runId, row.run.id));
      }
      changedItems.push({
        runId: row.run.id,
        seq: row.run.seq,
        autoVerdictBefore,
        autoVerdictAfter,
        autoRuleAfter: next.rule,
        autoReasonAfter: next.reason,
        finalVerdictBefore: finalBefore,
        finalVerdictAfter: finalAfter,
        finalSourceAfter,
        changed: true,
      });
    }
    return {
      dryRun,
      scanned: rows.length,
      changed: changedItems.length,
      items: changedItems,
    };
  }

  private verdictOf(value: string): TestVerdict {
    return isTestVerdict(value) ? value : 'not_judged';
  }
}
