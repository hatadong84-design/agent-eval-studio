import {
  BadRequestException,
  ConflictException,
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
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import {
  GOLDEN_TRUTH_CODES,
  GOLDEN_TRUTH_CODE_LABELS,
  GOLDEN_TRUTH_VERDICTS,
  GOLDEN_TRUTH_VERDICT_LABELS,
  GOLDEN_SPLIT_LABELS,
  GOLDEN_STRATUM_LABELS,
  isGoldenEvidenceStatus,
  isGoldenEvalScope,
  isGoldenLabelMode,
  isGoldenSplit,
  isGoldenStratum,
  isGoldenTruthCode,
  isGoldenTruthVerdict,
  isTestCaseModule,
  isTestVerdict,
  TEST_CASE_MODULE_LABELS,
  type AiReviewDetail,
  type GoldenAgreementResponse,
  type GoldenBinaryMetrics,
  type GoldenBoundaryMetrics,
  type GoldenDecideRequest,
  type GoldenDiffRow,
  type GoldenEvalRun,
  type GoldenEvalRunListResponse,
  type GoldenEvalScope,
  type GoldenEvalStartRequest,
  type GoldenEvalStartResponse,
  type GoldenEvalStepRequest,
  type GoldenEvalStepResponse,
  type GoldenEvalRow,
  type GoldenEvalRetryResponse,
  type GoldenEvidenceCheckStartResponse,
  type GoldenEvidenceCheckStepResponse,
  type GoldenEvidenceSummary,
  type GoldenGroupMetric,
  type GoldenItem,
  type GoldenItemDetail,
  type GoldenItemListResponse,
  type GoldenLabel,
  type GoldenLabelRequest,
  type GoldenLabelMode,
  type GoldenMatrix3,
  type GoldenMetrics,
  type GoldenMetricsResponse,
  type GoldenProgress,
  type GoldenPromptSnapshot,
  type GoldenRate,
  type GoldenSampleRequest,
  type GoldenSampleResponse,
  type GoldenSplit,
  type GoldenStratum,
  type GoldenTruthCode,
  type GoldenTruthVerdict,
  type TestVerdict,
} from '@shared/api.interface';
import {
  testArtifact,
  testBatch,
  testCase,
  testGoldenEval,
  testGoldenEvalRun,
  testGoldenEvidence,
  testGoldenItem,
  testJudgment,
  testRun,
} from '../../database/schema';
import {
  BUILD_PROMPT_VERSION,
  TestBenchAiReviewService,
  type AiReviewEvaluationInput,
} from './test-bench-ai-review.service';
import { TestBenchArtifactService } from './test-bench-artifact.service';
import { diagnosticsFromAiDetail } from './test-bench-ai-review-diagnostics';
import { normalizeTrace } from './test-bench-trace';
import {
  cohenKappa,
  computeGoldenMetrics,
  createSeededRandom,
  shuffleWithRandom,
  type GoldenMetricItem,
  type GoldenMetricPoint,
} from './golden-metrics';

const AI_REVIEW_INSTANCE = 'test_run_ai_review';
const FROZEN_PROMPT_HASH_VERSION = '2026-12-10-v1';
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const SAMPLE_SEED = 20261210;
const SAMPLE_TARGET = 40;
const SAMPLE_HOLDOUT = 12;
const SAMPLE_DISAGREEMENT_LIMIT = 10;
const REQUIRED_DISAGREEMENT_SEQS = [74, 77, 84, 85, 86, 87, 89, 93];
const EVIDENCE_CHECK_LIMIT = 10;
const EVAL_STEP_LIMIT = 4;

type GoldenItemRow = typeof testGoldenItem.$inferSelect;
type GoldenEvalRunRow = typeof testGoldenEvalRun.$inferSelect;
type GoldenEvalDbRow = typeof testGoldenEval.$inferSelect;
type GoldenArtifactRow = typeof testArtifact.$inferSelect;

interface LatestRunRow {
  run: typeof testRun.$inferSelect;
  caseRow: typeof testCase.$inferSelect;
  judgment: typeof testJudgment.$inferSelect | null;
  artifacts: GoldenArtifactRow[];
  evidence: typeof testGoldenEvidence.$inferSelect | null;
}

interface CandidateRow extends LatestRunRow {
  autoVerdict: TestVerdict;
  aiVerdict: TestVerdict | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const readString = (value: unknown): string =>
  typeof value === 'string' ? value : '';

const readStringArray = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];

const parseLabel = (value: unknown): GoldenLabel | null => {
  if (!isRecord(value)) return null;
  const verdict = readString(value.verdict);
  const code = readString(value.code);
  if (!isGoldenTruthVerdict(verdict) || !isGoldenTruthCode(code)) return null;
  return {
    verdict,
    code,
    reason: readString(value.reason),
    by: readString(value.by),
    at: readString(value.at),
  };
};

const readReviewKind = (detail: unknown): string => {
  if (!isRecord(detail)) return '';
  return readString(detail.reviewKind);
};

const readTruthVerdict = (value: unknown): GoldenTruthVerdict | null => {
  const text = readString(value);
  return isGoldenTruthVerdict(text) ? text : null;
};

const readTruthCode = (value: unknown): GoldenTruthCode | null => {
  const text = readString(value);
  return isGoldenTruthCode(text) ? text : null;
};

const readEvalScope = (value: string): GoldenEvalScope => {
  if (value === 'dev' || value === 'holdout' || value === 'items' || value === 'all') {
    return value;
  }
  throw new BadRequestException('评测范围不合法');
};

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

@Injectable()
export class TestBenchGoldenService {
  private readonly logger = new Logger(TestBenchGoldenService.name);

  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    @Inject(CapabilityService) private readonly capability: CapabilityService,
    private readonly artifacts: TestBenchArtifactService,
    private readonly aiReview: TestBenchAiReviewService,
  ) {}

  async evidenceCheckStart(): Promise<GoldenEvidenceCheckStartResponse> {
    const pool = await this.loadLatestRunPool();
    const summary = this.evidenceSummary(pool);
    const checked = pool.filter((row) => row.evidence !== null).length;
    return {
      total: pool.length,
      checked,
      pending: Math.max(0, pool.length - checked),
      summary,
    };
  }

  async evidenceCheckStep(): Promise<GoldenEvidenceCheckStepResponse> {
    let pool = await this.loadLatestRunPool();
    const pending = pool.filter((row) => row.evidence === null);
    for (const row of pending.slice(0, EVIDENCE_CHECK_LIMIT)) {
      await this.checkEvidence(row);
    }
    pool = await this.loadLatestRunPool();
    const summary = this.evidenceSummary(pool);
    const checked = pool.filter((row) => row.evidence !== null).length;
    return {
      done: checked >= pool.length,
      checked,
      total: pool.length,
      summary,
    };
  }

  async sample(
    request: GoldenSampleRequest = {},
  ): Promise<GoldenSampleResponse> {
    const existing = await this.db
      .select({ status: testGoldenItem.status, truthVerdict: testGoldenItem.truthVerdict })
      .from(testGoldenItem);
    if (existing.length > 0) {
      if (!request.force) {
        throw new ConflictException('金标准集已生成；如需重建请使用 force');
      }
      if (existing.some((row) => row.status !== 'pending' || row.truthVerdict)) {
        throw new ConflictException('已有标注结果，不能重建金标准集');
      }
      await this.db.delete(testGoldenItem);
    }

    const pool = await this.loadLatestRunPool();
    const eligible = pool.filter((row) => this.isEligibleForSample(row));
    if (eligible.length < SAMPLE_TARGET) {
      throw new BadRequestException(
        `可用证据样本只有 ${eligible.length} 条，不足 ${SAMPLE_TARGET} 条`,
      );
    }
    const random = createSeededRandom(SAMPLE_SEED);
    const candidates = eligible.map((row) => this.candidateOf(row));
    const selected: CandidateRow[] = [];
    const selectedSeqs = new Set<number>();
    const add = (candidate: CandidateRow): void => {
      if (selected.length >= SAMPLE_TARGET || selectedSeqs.has(candidate.run.seq)) {
        return;
      }
      selected.push(candidate);
      selectedSeqs.add(candidate.run.seq);
    };

    const disagreements = candidates
      .filter(
        (row) =>
          row.judgment?.aiVerdict &&
          row.judgment.aiVerdict !== row.autoVerdict,
      )
      .sort((a, b) => a.run.seq - b.run.seq);
    for (const seq of REQUIRED_DISAGREEMENT_SEQS) {
      const candidate = disagreements.find((row) => row.run.seq === seq);
      if (!candidate) {
        throw new BadRequestException(`必需的分歧样本 seq ${seq} 没有可用证据`);
      }
      add(candidate);
    }
    for (const candidate of disagreements) {
      if (selected.length >= SAMPLE_DISAGREEMENT_LIMIT) break;
      add(candidate);
    }

    const core = candidates
      .filter(
        (row) =>
          !selectedSeqs.has(row.run.seq) &&
          ['lighting', 'device', 'overview'].includes(row.caseRow.module) &&
          row.autoVerdict === 'pass' &&
          row.aiVerdict === 'pass',
      );
    for (const candidate of shuffleWithRandom(core, random).slice(0, 12)) {
      add(candidate);
    }

    const boundary = candidates.filter(
      (row) =>
        !selectedSeqs.has(row.run.seq) && this.stratumOf(row) === 'boundary',
    );
    for (const candidate of shuffleWithRandom(boundary, random).slice(0, 8)) {
      add(candidate);
    }

    const remaining = candidates.filter(
      (row) =>
        !selectedSeqs.has(row.run.seq) && this.stratumOf(row) !== 'disagreement',
    );
    const needed = SAMPLE_TARGET - selected.length;
    for (const candidate of this.pickByModule(remaining, needed, random)) {
      add(candidate);
    }
    if (selected.length < SAMPLE_TARGET) {
      throw new BadRequestException(
        `可用证据样本只有 ${eligible.length} 条，无法补足 ${SAMPLE_TARGET} 条`,
      );
    }

    const holdout = this.assignHoldout(selected);
    await this.db.insert(testGoldenItem).values(
      selected.map((candidate) => ({
        seq: candidate.run.seq,
        runId: candidate.run.id,
        module: candidate.caseRow.module,
        stratum: this.stratumOf(candidate),
        split: holdout.has(candidate.run.seq) ? 'holdout' : 'dev',
        question: candidate.caseRow.content,
        answer: candidate.run.answer,
        autoReason: candidate.judgment?.autoReason ?? '',
        shots: readStringArray(candidate.run.shots),
        artifactIds: candidate.artifacts.map((artifact) => artifact.id),
        evidenceStatus: candidate.evidence?.status ?? 'missing',
        autoVerdict: candidate.autoVerdict,
        autoRule: candidate.judgment?.autoRule ?? '',
        autoRuleVersion: candidate.judgment?.autoRuleVersion ?? '',
        aiVerdictSnapshot:
          candidate.judgment?.aiVerdict &&
          candidate.judgment.aiVerdict !== candidate.autoVerdict
            ? candidate.aiVerdict
            : null,
      })),
    );
    const dev = selected.filter((row) => !holdout.has(row.run.seq)).length;
    return {
      created: selected.length,
      total: selected.length,
      dev,
      holdout: selected.length - dev,
      disagreement: selected.filter(
        (row) => this.stratumOf(row) === 'disagreement',
      ).length,
    };
  }

  async listItems(
    query: {
      split?: string;
      stratum?: string;
      status?: string;
      module?: string;
      labelMode?: string;
    } = {},
  ): Promise<GoldenItemListResponse> {
    const rows = await this.db
      .select()
      .from(testGoldenItem)
      .orderBy(asc(testGoldenItem.seq));
    const progress = this.buildProgress(rows);
    const filtered = rows.filter((row) => {
      if (query.split && query.split !== 'all' && row.split !== query.split) {
        return false;
      }
      if (
        query.stratum &&
        query.stratum !== 'all' &&
        row.stratum !== query.stratum
      ) {
        return false;
      }
      if (query.status && query.status !== 'all' && row.status !== query.status) {
        return false;
      }
      if (query.module && query.module !== 'all' && row.module !== query.module) {
        return false;
      }
      if (
        query.labelMode &&
        query.labelMode !== 'all' &&
        row.labelMode !== query.labelMode
      ) {
        return false;
      }
      return true;
    });
    return {
      items: filtered.map((row) => this.mapItem(row)),
      progress,
    };
  }

  async getItem(id: string, userId: string): Promise<GoldenItemDetail> {
    const row = await this.findItem(id);
    return this.mapDetail(row, userId);
  }

  async labelItem(
    id: string,
    userId: string,
    request: GoldenLabelRequest,
  ): Promise<GoldenItemDetail> {
    const row = await this.findItem(id);
    if (row.status === 'adjudicated') {
      throw new ConflictException('该条目已定标，不能继续标注');
    }
    const label = this.makeLabel(request, userId);
    const labelA = parseLabel(row.labelA);
    const labelB = parseLabel(row.labelB);
    if (request.slot === 'a' && labelA) {
      throw new ConflictException('A 标已存在');
    }
    if (request.slot === 'b' && labelB) {
      throw new ConflictException('B 标已存在');
    }
    const nextA = request.slot === 'a' ? label : labelA;
    const nextB = request.slot === 'b' ? label : labelB;
    const status = nextA && nextB ? 'labeled' : 'partial';
    await this.db
      .update(testGoldenItem)
      .set({
        labelA: nextA,
        labelB: nextB,
        labelMode: 'dual',
        status,
        updatedAt: new Date(),
        updatedBy: userId,
      })
      .where(eq(testGoldenItem.id, id));
    return this.getItem(id, userId);
  }

  async decideItem(
    id: string,
    userId: string,
    request: GoldenDecideRequest,
  ): Promise<GoldenItemDetail> {
    const row = await this.findItem(id);
    if (row.status === 'adjudicated') {
      throw new ConflictException('该条目已定标');
    }
    const labelA = parseLabel(row.labelA);
    const labelB = parseLabel(row.labelB);
    if (labelA && labelB) {
      throw new ConflictException('已有双标，请使用仲裁');
    }
    const label = this.makeLabel(request, userId);
    const now = new Date();
    await this.db
      .update(testGoldenItem)
      .set({
        labelA: labelA ?? label,
        truthVerdict: request.verdict,
        truthCode: request.code,
        truthReason: request.reason?.trim() ?? '',
        labelMode: 'single',
        status: 'adjudicated',
        adjudicatedBy: userId,
        adjudicatedAt: now,
        updatedAt: now,
        updatedBy: userId,
      })
      .where(eq(testGoldenItem.id, id));
    return this.getItem(id, userId);
  }

  async adjudicateItem(
    id: string,
    userId: string,
    request: GoldenDecideRequest,
  ): Promise<GoldenItemDetail> {
    const row = await this.findItem(id);
    if (row.status === 'adjudicated') {
      throw new ConflictException('该条目已定标');
    }
    const labelA = parseLabel(row.labelA);
    const labelB = parseLabel(row.labelB);
    if (!labelA || !labelB) {
      throw new BadRequestException('需要双标齐后才能仲裁');
    }
    const now = new Date();
    await this.db
      .update(testGoldenItem)
      .set({
        truthVerdict: request.verdict,
        truthCode: request.code,
        truthReason: request.reason?.trim() ?? '',
        labelMode: 'dual',
        status: 'adjudicated',
        adjudicatedBy: userId,
        adjudicatedAt: now,
        updatedAt: now,
        updatedBy: userId,
      })
      .where(eq(testGoldenItem.id, id));
    return this.getItem(id, userId);
  }

  async resetItem(id: string): Promise<GoldenItem> {
    await this.findItem(id);
    await this.db
      .update(testGoldenItem)
      .set({
        labelA: null,
        labelB: null,
        truthVerdict: null,
        truthCode: null,
        truthReason: null,
        labelMode: 'dual',
        status: 'pending',
        adjudicatedBy: null,
        adjudicatedAt: null,
        updatedAt: new Date(),
      })
      .where(eq(testGoldenItem.id, id));
    const updated = await this.findItem(id);
    return this.mapItem(updated);
  }

  async agreement(userId: string): Promise<GoldenAgreementResponse> {
    const rows = await this.db
      .select()
      .from(testGoldenItem)
      .orderBy(asc(testGoldenItem.seq));
    const progress = this.buildProgress(rows);
    const disagreements: GoldenAgreementResponse['disagreements'] = [];
    let dualDifferent = 0;
    let agreed = 0;
    const pairs: Array<{ a: GoldenTruthVerdict; b: GoldenTruthVerdict }> = [];
    for (const row of rows) {
      const a = parseLabel(row.labelA);
      const b = parseLabel(row.labelB);
      if (!a || !b || a.by === b.by) continue;
      dualDifferent += 1;
      pairs.push({ a: a.verdict, b: b.verdict });
      if (a.verdict === b.verdict) {
        agreed += 1;
      } else {
        disagreements.push({ seq: row.seq, labelA: a, labelB: b });
      }
    }
    return {
      progress,
      dualDifferent,
      samePersonDual: progress.samePersonDual,
      single: progress.single,
      rawAgreement: dualDifferent > 0 ? agreed / dualDifferent : null,
      kappa: cohenKappa(pairs),
      disagreements,
    };
  }

  async evaluateStart(
    input: GoldenEvalStartRequest,
  ): Promise<GoldenEvalStartResponse> {
    const scope = readEvalScope(input.scope);
    const promptVersion = input.promptVersion.trim();
    if (promptVersion.length > 16) {
      throw new BadRequestException('Prompt 版本不能超过 16 个字符');
    }
    const allItems = await this.db
      .select()
      .from(testGoldenItem)
      .orderBy(asc(testGoldenItem.seq));
    let items = allItems;
    if (scope === 'dev' || scope === 'holdout') {
      items = allItems.filter((item) => item.split === scope);
    } else if (scope === 'items') {
      const ids = new Set(input.itemIds ?? []);
      items = allItems.filter((item) => ids.has(item.id));
    }
    if (items.length === 0) {
      throw new BadRequestException('评测范围没有样本');
    }
    const pending = items.filter(
      (item) => item.status !== 'adjudicated' || !item.truthVerdict,
    );
    if (pending.length > 0) {
      throw new BadRequestException(
        `还有 ${pending.length} 条未定标：${pending
          .slice(0, 10)
          .map((item) => `Q${item.seq}`)
          .join('、')}`,
      );
    }
    const prompt = this.buildPromptSnapshot();
    const [latest] = await this.db
      .select()
      .from(testGoldenEvalRun)
      .orderBy(desc(testGoldenEvalRun.createdAt))
      .limit(1);
    if (
      latest &&
      promptVersion !== latest.promptVersion &&
      prompt.sha === latest.promptSha256
    ) {
      throw new BadRequestException(
        'Prompt 未生效：promptVersion 已变化但 prompt_sha256 未变化，请重启 dev:server 后重试',
      );
    }
    const [run] = await this.db
      .insert(testGoldenEvalRun)
      .values({
        promptVersion,
        promptSha256: prompt.sha,
        promptText: prompt.text,
        scope,
        itemIds: items.map((item) => item.id),
        engines: input.engines,
        status: 'running',
        note: '',
      })
      .returning();
    return { runId: run.id, total: items.length, pending: items.length };
  }

  async evaluateStep(
    runId: string,
    input: GoldenEvalStepRequest = {},
    userId?: string,
  ): Promise<GoldenEvalStepResponse> {
    const run = await this.findEvalRun(runId);
    const itemIds = readStringArray(run.itemIds);
    const items = await this.loadItemsByIds(itemIds);
    const rows = await this.db
      .select()
      .from(testGoldenEval)
      .where(eq(testGoldenEval.evalRunId, runId));
    const rowsByItem = new Map<string, GoldenEvalDbRow[]>();
    for (const row of rows) {
      const list = rowsByItem.get(row.goldenItemId) ?? [];
      list.push(row);
      rowsByItem.set(row.goldenItemId, list);
    }
    const required = run.engines === 'both' ? ['rule', 'ai'] : ['ai'];
    const traceRows = await this.db
      .select({ id: testRun.id, metrics: testRun.metrics })
      .from(testRun)
      .where(inArray(testRun.id, items.map((item) => item.runId)));
    const traceByRunId = new Map(
      traceRows.map((row) => [
        row.id,
        normalizeTrace(isRecord(row.metrics) ? row.metrics.trace : undefined),
      ]),
    );
    const retryFailed = input.retryFailed === true;
    const pending = items.filter((item) => {
      const existing = rowsByItem.get(item.id) ?? [];
      return required.some((engine) => {
        const row = existing.find((entry) => entry.engine === engine);
        if (!row) return true;
        return retryFailed && row.verdict === 'error';
      });
    });
    if (pending.length === 0) {
      await this.finalizeEvalRun(run, items);
      return {
        done: true,
        total: items.length,
        processed: 0,
        results: [],
        failedSeqs: this.errorSeqs(rows, items),
        error: null,
      };
    }

    const limit = Math.max(1, Math.min(input.limit ?? EVAL_STEP_LIMIT, EVAL_STEP_LIMIT));
    const batch = pending.slice(0, limit);
    const results: GoldenEvalRow[] = [];
    const failedSeqs: number[] = [];
    let processed = 0;
    for (const item of batch) {
      processed += 1;
      const existing = rowsByItem.get(item.id) ?? [];
      for (const engine of required) {
        const previous = existing.find((row) => row.engine === engine);
        if (previous && previous.verdict !== 'error') continue;
        if (engine === 'rule') {
          const saved = await this.saveEvalRow({
            evalRunId: run.id,
            goldenItemId: item.id,
            engine,
            verdict: item.autoVerdict,
            confidence: '',
            reason: item.autoReason,
            quote: '',
            latencyMs: 0,
            failed: false,
            userId,
          });
          results.push(this.mapEvalRow(saved, item.seq));
          continue;
        }
        try {
          const ai = await this.aiReview.evaluateOnly(
            this.evaluationInput(item, traceByRunId.get(item.runId)),
          );
          const saved = await this.saveEvalRow({
            evalRunId: run.id,
            goldenItemId: item.id,
            engine,
            verdict: ai.verdict,
            confidence: ai.confidence,
            reason: ai.reason,
            quote: ai.quote,
            latencyMs: ai.latencyMs,
            failed: false,
            detail: ai.detail,
            userId,
          });
          results.push(this.mapEvalRow(saved, item.seq));
        } catch (error) {
          failedSeqs.push(item.seq);
          const saved = await this.saveEvalRow({
            evalRunId: run.id,
            goldenItemId: item.id,
            engine,
            verdict: 'error',
            confidence: '',
            reason: errorMessage(error),
            quote: '',
            latencyMs: 0,
            failed: true,
            userId,
          });
          results.push(this.mapEvalRow(saved, item.seq));
          this.logger.warn(`金标准 AI 评测失败 seq=${item.seq}`, errorMessage(error));
        }
      }
    }

    const afterRows = await this.db
      .select()
      .from(testGoldenEval)
      .where(eq(testGoldenEval.evalRunId, run.id));
    const afterByItem = new Map<string, GoldenEvalDbRow[]>();
    for (const row of afterRows) {
      const list = afterByItem.get(row.goldenItemId) ?? [];
      list.push(row);
      afterByItem.set(row.goldenItemId, list);
    }
    const stillPending = items.filter((item) => {
      const existing = afterByItem.get(item.id) ?? [];
      return required.some((engine) => {
        const row = existing.find((entry) => entry.engine === engine);
        if (!row) return true;
        return input.retryFailed === true && row.verdict === 'error';
      });
    });
    if (stillPending.length === 0) {
      await this.finalizeEvalRun(run, items);
    }
    return {
      done: stillPending.length === 0,
      total: items.length,
      processed,
      results,
      failedSeqs: Array.from(new Set(failedSeqs)),
      error: failedSeqs.length > 0 ? `${failedSeqs.length} 条 AI 评测失败` : null,
    };
  }

  async retryEval(
    runId: string,
    seqs: number[],
  ): Promise<GoldenEvalRetryResponse> {
    const run = await this.findEvalRun(runId);
    const itemIds = readStringArray(run.itemIds);
    const items = await this.loadItemsByIds(itemIds);
    const targets = items.filter((item) => seqs.includes(item.seq));
    if (targets.length === 0) {
      throw new BadRequestException('没有匹配的评测条目');
    }
    const targetIds = targets.map((item) => item.id);
    const rows = await this.db
      .select({ id: testGoldenEval.id, verdict: testGoldenEval.verdict })
      .from(testGoldenEval)
      .where(
        and(
          eq(testGoldenEval.evalRunId, runId),
          inArray(testGoldenEval.goldenItemId, targetIds),
          eq(testGoldenEval.verdict, 'error'),
        ),
      );
    if (rows.length > 0) {
      await this.db
        .delete(testGoldenEval)
        .where(inArray(testGoldenEval.id, rows.map((row) => row.id)));
    }
    await this.db
      .update(testGoldenEvalRun)
      .set({ status: 'running', metrics: null, updatedAt: new Date() })
      .where(eq(testGoldenEvalRun.id, runId));
    return { removed: rows.length, pending: rows.length };
  }

  async listEvalRuns(): Promise<GoldenEvalRunListResponse> {
    const rows = await this.db
      .select()
      .from(testGoldenEvalRun)
      .orderBy(desc(testGoldenEvalRun.createdAt))
      .limit(50);
    const items = await Promise.all(rows.map((row) => this.mapEvalRun(row)));
    return { items };
  }

  async getEvalRun(id: string): Promise<GoldenEvalRun> {
    return this.mapEvalRun(await this.findEvalRun(id));
  }

  async getMetrics(
    evalRunId: string,
    compareEvalRunId?: string,
  ): Promise<GoldenMetricsResponse> {
    const runRow = await this.findEvalRun(evalRunId);
    const run = await this.mapEvalRun(runRow);
    const items = await this.loadItemsByIds(readStringArray(runRow.itemIds));
    const metrics = runRow.metrics
      ? this.readMetrics(runRow.metrics)
      : await this.computeMetrics(runRow.id, items);
    let compareRun: GoldenEvalRun | null = null;
    let compareMetrics: GoldenMetrics | null = null;
    let diff: GoldenDiffRow[] = [];
    let fixed = 0;
    let broken = 0;
    let holdoutRegression = false;
    if (compareEvalRunId) {
      const compareRow = await this.findEvalRun(compareEvalRunId);
      compareRun = await this.mapEvalRun(compareRow);
      const compareItems = await this.loadItemsByIds(
        readStringArray(compareRow.itemIds),
      );
      compareMetrics = compareRow.metrics
        ? this.readMetrics(compareRow.metrics)
        : await this.computeMetrics(compareRow.id, compareItems);
      const baseRows = await this.loadEvalRowsForRun(run.id);
      const compareRows = await this.loadEvalRowsForRun(compareRow.id);
      const baseBySeq = new Map<number, GoldenEvalDbRow>();
      const compareBySeq = new Map<number, GoldenEvalDbRow>();
      for (const row of baseRows) {
        if (row.engine !== 'ai') continue;
        const item = items.find((entry) => entry.id === row.goldenItemId);
        if (item) baseBySeq.set(item.seq, row);
      }
      for (const row of compareRows) {
        if (row.engine !== 'ai') continue;
        const item = compareItems.find((entry) => entry.id === row.goldenItemId);
        if (item) compareBySeq.set(item.seq, row);
      }
      const truthBySeq = new Map(
        items.map((item) => [item.seq, item] as const),
      );
      for (const item of items) {
        const truth = readTruthVerdict(item.truthVerdict);
        if (!truth) continue;
        const base = baseBySeq.get(item.seq);
        const next = compareBySeq.get(item.seq);
        const change = this.diffChange(truth, base?.verdict, next?.verdict);
        if (change === 'fixed') fixed += 1;
        if (change === 'broken') broken += 1;
        diff.push({
          seq: item.seq,
          split: isGoldenSplit(item.split) ? item.split : 'dev',
          question: item.question,
          truthVerdict: truth,
          baselineVerdict: (base?.verdict ?? null) as TestVerdict | 'error' | null,
          compareVerdict: (next?.verdict ?? null) as TestVerdict | 'error' | null,
          change,
          baselineReason: base?.reason ?? '',
          compareReason: next?.reason ?? '',
        });
        truthBySeq.set(item.seq, item);
      }
      const baseHoldout = this.groupRate(metrics.perSplit, 'holdout');
      const compareHoldout = this.groupRate(compareMetrics.perSplit, 'holdout');
      holdoutRegression =
        baseHoldout !== null &&
        compareHoldout !== null &&
        compareHoldout < baseHoldout;
    }
    return {
      run,
      metrics,
      compareRun,
      compareMetrics,
      diff,
      fixed,
      broken,
      holdoutRegression,
    };
  }

  async exportCsv(): Promise<string> {
    const items = await this.db
      .select()
      .from(testGoldenItem)
      .orderBy(asc(testGoldenItem.seq));
    const runs = await this.db
      .select()
      .from(testGoldenEvalRun)
      .orderBy(desc(testGoldenEvalRun.createdAt))
      .limit(2);
    const rowsByRun = new Map<string, GoldenEvalDbRow[]>();
    for (const run of runs) {
      rowsByRun.set(run.id, await this.loadEvalRowsForRun(run.id));
    }
    const progress = this.buildProgress(items);
    const header = [
      'seq',
      'module',
      'stratum',
      'split',
      'label_mode',
      'question',
      'truth',
      'code',
      'reason',
      'labelA',
      'labelB',
      'auto_verdict',
      'auto_rule',
      'evidence_status',
      'ai_snapshot',
      'latest_ai_verdict',
      'previous_ai_verdict',
      'answer',
    ];
    const lines = [
      `# 异人双标 ${progress.dual}；单人定标 ${progress.single}；同人双标 ${progress.samePersonDual}`,
      header.join(','),
    ];
    for (const item of items) {
      const a = parseLabel(item.labelA);
      const b = parseLabel(item.labelB);
      const latest = this.evalVerdictForSeq(
        runs[0] ? rowsByRun.get(runs[0].id) ?? [] : [],
        item.id,
      );
      const previous = this.evalVerdictForSeq(
        runs[1] ? rowsByRun.get(runs[1].id) ?? [] : [],
        item.id,
      );
      lines.push(
        [
          item.seq,
          item.module,
          item.stratum,
          item.split,
          item.labelMode,
          item.question,
          item.truthVerdict ?? '',
          item.truthCode ?? '',
          item.truthReason ?? '',
          a ? `${a.verdict}|${a.code}|${a.by}` : '',
          b ? `${b.verdict}|${b.code}|${b.by}` : '',
          item.autoVerdict,
          item.autoRule,
          item.evidenceStatus,
          item.aiVerdictSnapshot ?? '',
          latest ?? '',
          previous ?? '',
          item.answer,
        ]
          .map((value) => this.csvCell(String(value ?? '')))
          .join(','),
      );
    }
    return `\uFEFF${lines.join('\n')}`;
  }

  async promptSnapshot(): Promise<GoldenPromptSnapshot> {
    const prompt = this.buildPromptSnapshot();
    return {
      promptVersion: BUILD_PROMPT_VERSION,
      promptSha256: prompt.sha,
      promptPreview: prompt.text.slice(0, 600),
      promptLength: prompt.text.length,
    };
  }

  async deleteEvalRun(id: string): Promise<{ removed: true }> {
    await this.findEvalRun(id);
    await this.db.delete(testGoldenEvalRun).where(eq(testGoldenEvalRun.id, id));
    return { removed: true };
  }

  private async loadLatestRunPool(): Promise<LatestRunRow[]> {
    const rows = await this.db
      .select({
        run: testRun,
        caseRow: testCase,
        judgment: testJudgment,
      })
      .from(testRun)
      .innerJoin(testBatch, eq(testRun.batchId, testBatch.id))
      .innerJoin(testCase, eq(testRun.seq, testCase.seq))
      .leftJoin(testJudgment, eq(testRun.id, testJudgment.runId))
      .where(
        and(
          inArray(testRun.status, ['completed', 'failed']),
          eq(testCase.active, true),
          eq(testBatch.runType, 'official'),
        ),
      )
      .orderBy(desc(testRun.createdAt))
      .limit(5000);
    const latest = new Map<number, (typeof rows)[number]>();
    for (const row of rows) {
      if (!latest.has(row.run.seq)) latest.set(row.run.seq, row);
    }
    const list = Array.from(latest.values()).sort(
      (a, b) => a.run.seq - b.run.seq,
    );
    if (list.length === 0) return [];
    const runIds = list.map((row) => row.run.id);
    const artifactRows = await this.db
      .select()
      .from(testArtifact)
      .where(inArray(testArtifact.runId, runIds));
    const artifactsByRun = new Map<string, GoldenArtifactRow[]>();
    for (const artifact of artifactRows) {
      const current = artifactsByRun.get(artifact.runId) ?? [];
      current.push(artifact);
      artifactsByRun.set(artifact.runId, current);
    }
    const evidenceRows = await this.db
      .select()
      .from(testGoldenEvidence)
      .where(inArray(testGoldenEvidence.runId, runIds));
    const evidenceByRun = new Map(
      evidenceRows.map((row) => [row.runId, row] as const),
    );
    return list.map((row) => ({
      ...row,
      artifacts: artifactsByRun.get(row.run.id) ?? [],
      evidence: evidenceByRun.get(row.run.id) ?? null,
    }));
  }

  private evidenceSummary(pool: LatestRunRow[]): GoldenEvidenceSummary {
    const summary: GoldenEvidenceSummary = {
      total: pool.length,
      full: 0,
      partial: 0,
      text_only: 0,
      missing: 0,
    };
    for (const row of pool) {
      const status = row.evidence?.status ?? 'missing';
      if (isGoldenEvidenceStatus(status) && status !== 'full') {
        summary[status] += 1;
      } else if (status === 'full') {
        summary.full += 1;
      } else {
        summary.missing += 1;
      }
    }
    return summary;
  }

  private async checkEvidence(row: LatestRunRow): Promise<void> {
    const detail: Array<{ artifactId: string; storage: string; readable: boolean }> =
      [];
    for (const artifact of row.artifacts) {
      let readable = false;
      try {
        await this.artifacts.readFile(artifact.id);
        readable = true;
      } catch {
        readable = false;
      }
      detail.push({
        artifactId: artifact.id,
        storage: artifact.storage,
        readable,
      });
    }
    const readableCount = detail.filter((entry) => entry.readable).length;
    const hasArtifacts = row.artifacts.length > 0;
    const requiresEvidence = row.run.evidenceMode !== 'none';
    const status = !hasArtifacts
      ? requiresEvidence
        ? 'missing'
        : 'text_only'
      : readableCount === detail.length
        ? 'full'
        : readableCount > 0
          ? 'partial'
          : requiresEvidence
            ? 'missing'
            : 'text_only';
    const now = new Date();
    await this.db
      .insert(testGoldenEvidence)
      .values({
        runId: row.run.id,
        status,
        detail,
        checkedAt: now,
      })
      .onConflictDoUpdate({
        target: testGoldenEvidence.runId,
        set: { status, detail, checkedAt: now, updatedAt: now },
      });
  }

  private isEligibleForSample(row: LatestRunRow): boolean {
    if (!row.judgment || !row.evidence) return false;
    const status = row.evidence.status;
    if (status === 'missing') return false;
    if (status === 'text_only') return row.run.evidenceMode === 'none';
    return status === 'full' || status === 'partial';
  }

  private candidateOf(row: LatestRunRow): CandidateRow {
    const autoVerdict = isTestVerdict(row.judgment?.autoVerdict ?? '')
      ? (row.judgment?.autoVerdict as TestVerdict)
      : 'unsupported';
    const aiVerdict = isTestVerdict(row.judgment?.aiVerdict ?? '')
      ? (row.judgment?.aiVerdict as TestVerdict)
      : null;
    return { ...row, autoVerdict, aiVerdict };
  }

  private stratumOf(candidate: CandidateRow): GoldenStratum {
    if (
      candidate.judgment?.aiVerdict &&
      candidate.judgment.aiVerdict !== candidate.autoVerdict
    ) {
      return 'disagreement';
    }
    if (
      ['lighting', 'device', 'overview'].includes(candidate.caseRow.module) &&
      candidate.autoVerdict === 'pass' &&
      candidate.aiVerdict === 'pass'
    ) {
      return 'core';
    }
    if (
      ['review', 'unsupported', 'not_applicable'].includes(
        candidate.autoVerdict,
      ) ||
      ['insufficient_facts', 'conflict', 'external_info'].includes(
        readReviewKind(candidate.judgment?.aiDetail),
      )
    ) {
      return 'boundary';
    }
    return 'random';
  }

  private pickByModule(
    candidates: CandidateRow[],
    needed: number,
    random: () => number,
  ): CandidateRow[] {
    if (needed <= 0) return [];
    const groups = new Map<string, CandidateRow[]>();
    for (const candidate of candidates) {
      const key = candidate.caseRow.module;
      const list = groups.get(key) ?? [];
      list.push(candidate);
      groups.set(key, list);
    }
    if (candidates.length <= needed) {
      return shuffleWithRandom(candidates, random);
    }
    const total = candidates.length;
    const allocations = new Map<string, number>();
    const entries = Array.from(groups.entries()).sort(
      (a, b) => b[1].length - a[1].length,
    );
    let assigned = 0;
    for (const [module, group] of entries) {
      const quota = Math.floor((needed * group.length) / total);
      allocations.set(module, Math.min(quota, group.length));
      assigned += allocations.get(module) ?? 0;
    }
    let remainder = needed - assigned;
    const shuffledEntries = entries.map(([module, group]) => [
      module,
      shuffleWithRandom(group, random),
    ] as const);
    for (const [module] of shuffledEntries) {
      if (remainder <= 0) break;
      const quota = allocations.get(module) ?? 0;
      const group = groups.get(module) ?? [];
      if (quota < group.length) {
        allocations.set(module, quota + 1);
        remainder -= 1;
      }
    }
    const picked: CandidateRow[] = [];
    const leftovers: CandidateRow[] = [];
    for (const [module, group] of shuffledEntries) {
      const quota = allocations.get(module) ?? 0;
      picked.push(...group.slice(0, quota));
      leftovers.push(...group.slice(quota));
    }
    if (picked.length < needed) {
      picked.push(...shuffleWithRandom(leftovers, random).slice(0, needed - picked.length));
    }
    return picked;
  }

  private assignHoldout(selected: CandidateRow[]): Set<number> {
    const holdout = new Set<number>();
    const add = (candidate: CandidateRow): void => {
      if (holdout.size < SAMPLE_HOLDOUT) holdout.add(candidate.run.seq);
    };
    const disagreements = selected
      .filter((candidate) => this.stratumOf(candidate) === 'disagreement')
      .sort((a, b) => a.run.seq - b.run.seq);
    disagreements.slice(0, 2).forEach(add);
    const groups = new Map<string, CandidateRow[]>();
    for (const candidate of selected) {
      if (holdout.has(candidate.run.seq)) continue;
      const key = `${this.stratumOf(candidate)}|${candidate.caseRow.module}`;
      const list = groups.get(key) ?? [];
      list.push(candidate);
      groups.set(key, list);
    }
    const keys = Array.from(groups.keys()).sort();
    let index = 0;
    while (holdout.size < SAMPLE_HOLDOUT && keys.length > 0) {
      let added = false;
      const key = keys[index % keys.length];
      const list = groups.get(key) ?? [];
      const candidate = list.shift();
      if (candidate) {
        add(candidate);
        added = true;
      }
      index += 1;
      if (index > 200 && !added) break;
    }
    if (holdout.size < SAMPLE_HOLDOUT) {
      for (const candidate of selected) add(candidate);
    }
    return holdout;
  }

  private async findItem(id: string): Promise<GoldenItemRow> {
    if (!UUID_RE.test(id)) {
      throw new BadRequestException('金标准条目 ID 不合法');
    }
    const [row] = await this.db
      .select()
      .from(testGoldenItem)
      .where(eq(testGoldenItem.id, id))
      .limit(1);
    if (!row) throw new NotFoundException('金标准条目不存在');
    return row;
  }

  private async findEvalRun(id: string): Promise<GoldenEvalRunRow> {
    if (!UUID_RE.test(id)) {
      throw new BadRequestException('评测批次 ID 不合法');
    }
    const [row] = await this.db
      .select()
      .from(testGoldenEvalRun)
      .where(eq(testGoldenEvalRun.id, id))
      .limit(1);
    if (!row) throw new NotFoundException('评测批次不存在');
    return row;
  }

  private mapItem(row: GoldenItemRow): GoldenItem {
    return {
      id: row.id,
      seq: row.seq,
      module: row.module,
      moduleLabel: isTestCaseModule(row.module)
        ? TEST_CASE_MODULE_LABELS[row.module]
        : row.module,
      stratum: isGoldenStratum(row.stratum) ? row.stratum : 'random',
      split: isGoldenSplit(row.split) ? row.split : 'dev',
      question: row.question,
      evidenceStatus: isGoldenEvidenceStatus(row.evidenceStatus)
        ? row.evidenceStatus
        : 'missing',
      status:
        row.status === 'partial' ||
        row.status === 'labeled' ||
        row.status === 'adjudicated'
          ? row.status
          : 'pending',
      labelMode: isGoldenLabelMode(row.labelMode) ? row.labelMode : 'dual',
      truthVerdict: readTruthVerdict(row.truthVerdict),
      truthCode: readTruthCode(row.truthCode),
      truthReason: row.truthReason,
      labelA: null,
      labelB: null,
      adjudicatedAt: row.adjudicatedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      shotCount: readStringArray(row.shots).length,
      artifactCount: readStringArray(row.artifactIds).length,
    };
  }

  private mapDetail(row: GoldenItemRow, userId: string): GoldenItemDetail {
    const labelA = parseLabel(row.labelA);
    const labelB = parseLabel(row.labelB);
    const revealed =
      row.status === 'adjudicated' ||
      labelA?.by === userId ||
      labelB?.by === userId;
    const base = this.mapItem(row);
    return {
      ...base,
      labelA: labelA && (labelA.by === userId || row.status === 'adjudicated')
        ? labelA
        : null,
      labelB: labelB && (labelB.by === userId || row.status === 'adjudicated')
        ? labelB
        : null,
      runId: row.runId,
      answer: row.answer,
      shots: readStringArray(row.shots),
      artifactIds: readStringArray(row.artifactIds),
      autoVerdict: revealed && isTestVerdict(row.autoVerdict)
        ? row.autoVerdict
        : null,
      autoReason: revealed ? row.autoReason : '',
      autoRule: revealed ? row.autoRule : '',
      autoRuleVersion: revealed ? row.autoRuleVersion : '',
      aiVerdictSnapshot:
        revealed && isTestVerdict(row.aiVerdictSnapshot ?? '')
          ? (row.aiVerdictSnapshot as TestVerdict)
          : null,
      engineRevealed: revealed,
    };
  }

  private buildProgress(rows: GoldenItemRow[]): GoldenProgress {
    let pending = 0;
    let partial = 0;
    let labeled = 0;
    let adjudicated = 0;
    let dual = 0;
    let single = 0;
    let samePersonDual = 0;
    const pairs: Array<{ a: GoldenTruthVerdict; b: GoldenTruthVerdict }> = [];
    for (const row of rows) {
      if (row.status === 'pending') pending += 1;
      if (row.status === 'partial') partial += 1;
      if (row.status === 'labeled') labeled += 1;
      if (row.status === 'adjudicated') adjudicated += 1;
      if (row.labelMode === 'single') single += 1;
      const a = parseLabel(row.labelA);
      const b = parseLabel(row.labelB);
      if (a && b && a.by !== b.by) {
        dual += 1;
        pairs.push({ a: a.verdict, b: b.verdict });
      }
      if (a && b && a.by === b.by) samePersonDual += 1;
    }
    return {
      total: rows.length,
      pending,
      partial,
      labeled,
      adjudicated,
      dual,
      single,
      samePersonDual,
      kappa: cohenKappa(pairs),
    };
  }

  private makeLabel(
    request: GoldenLabelRequest | GoldenDecideRequest,
    userId: string,
  ): GoldenLabel {
    return {
      verdict: request.verdict,
      code: request.code,
      reason: request.reason?.trim() ?? '',
      by: userId,
      at: new Date().toISOString(),
    };
  }

  private async loadItemsByIds(ids: string[]): Promise<GoldenItemRow[]> {
    if (ids.length === 0) return [];
    return this.db
      .select()
      .from(testGoldenItem)
      .where(inArray(testGoldenItem.id, ids))
      .orderBy(asc(testGoldenItem.seq));
  }

  private async loadEvalRowsForRun(runId: string): Promise<GoldenEvalDbRow[]> {
    return this.db
      .select()
      .from(testGoldenEval)
      .where(eq(testGoldenEval.evalRunId, runId));
  }

  private async saveEvalRow(input: {
    evalRunId: string;
    goldenItemId: string;
    engine: string;
    verdict: string;
    confidence: string;
    reason: string;
    quote: string;
    latencyMs: number;
    failed: boolean;
    detail?: AiReviewDetail;
    userId?: string;
  }): Promise<GoldenEvalDbRow> {
    const values = {
      evalRunId: input.evalRunId,
      goldenItemId: input.goldenItemId,
      engine: input.engine,
      verdict: input.verdict,
      confidence: input.confidence,
      reason: input.reason,
      quote: input.quote,
      latencyMs: input.latencyMs,
      detail: input.failed
        ? { failed: true, error: input.reason }
        : (input.detail ?? {}),
      ...(input.userId ? { createdBy: input.userId } : {}),
    };
    await this.db
      .insert(testGoldenEval)
      .values(values)
      .onConflictDoUpdate({
        target: [
          testGoldenEval.evalRunId,
          testGoldenEval.goldenItemId,
          testGoldenEval.engine,
        ],
        set: {
          verdict: values.verdict,
          confidence: values.confidence,
          reason: values.reason,
          quote: values.quote,
          latencyMs: values.latencyMs,
          detail: values.detail,
          updatedAt: new Date(),
          ...(input.userId ? { updatedBy: input.userId } : {}),
        },
      });
    const [saved] = await this.db
      .select()
      .from(testGoldenEval)
      .where(
        and(
          eq(testGoldenEval.evalRunId, input.evalRunId),
          eq(testGoldenEval.goldenItemId, input.goldenItemId),
          eq(testGoldenEval.engine, input.engine),
        ),
      )
      .limit(1);
    return saved;
  }

  private evaluationInput(
    item: GoldenItemRow,
    trace?: unknown,
  ): AiReviewEvaluationInput {
    return {
      question: item.question,
      answer: item.answer,
      caseMeta: {
        seq: item.seq,
        riskLevel: 'Q',
        evidenceMode: item.evidenceStatus === 'text_only' ? 'none' : 'full',
        category: item.module,
        autoVerdict: isTestVerdict(item.autoVerdict)
          ? (item.autoVerdict as TestVerdict)
          : 'unsupported',
        autoRule: item.autoRule,
        autoReason: item.autoReason,
        autoRuleVersion: item.autoRuleVersion,
        shots: readStringArray(item.shots),
      },
      trace,
    };
  }

  private mapEvalRow(row: GoldenEvalDbRow, seq: number): GoldenEvalRow {
    return {
      id: row.id,
      evalRunId: row.evalRunId,
      goldenItemId: row.goldenItemId,
      seq,
      engine: row.engine === 'rule' ? 'rule' : 'ai',
      verdict: row.verdict as TestVerdict | 'error',
      confidence: row.confidence,
      reason: row.reason,
      quote: row.quote,
      latencyMs: row.latencyMs,
      failed: isRecord(row.detail) && row.detail.failed === true,
      diagnostics: diagnosticsFromAiDetail(row.detail, row.verdict),
    };
  }

  private async mapEvalRun(row: GoldenEvalRunRow): Promise<GoldenEvalRun> {
    const itemIds = readStringArray(row.itemIds);
    const evalRows = await this.loadEvalRowsForRun(row.id);
    const required = row.engines === 'both' ? ['rule', 'ai'] : ['ai'];
    const byItem = new Map<string, GoldenEvalDbRow[]>();
    for (const evalRow of evalRows) {
      const list = byItem.get(evalRow.goldenItemId) ?? [];
      list.push(evalRow);
      byItem.set(evalRow.goldenItemId, list);
    }
    const done = itemIds.filter((itemId) => {
      const existing = byItem.get(itemId) ?? [];
      return required.every((engine) =>
        existing.some((entry) => entry.engine === engine && entry.verdict !== 'error'),
      );
    }).length;
    return {
      id: row.id,
      promptVersion: row.promptVersion,
      promptSha256: row.promptSha256,
      scope: isGoldenEvalScope(row.scope) ? row.scope : 'all',
      engines: row.engines === 'both' ? 'both' : 'ai',
      status:
        row.status === 'done' || row.status === 'failed' ? row.status : 'running',
      total: itemIds.length,
      done,
      failed: evalRows.filter((entry) => entry.verdict === 'error').length,
      note: row.note,
      metrics: row.metrics ? this.readMetrics(row.metrics) : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private readMetrics(value: unknown): GoldenMetrics {
    return value as GoldenMetrics;
  }

  private async computeMetrics(
    runId: string,
    items: GoldenItemRow[],
  ): Promise<GoldenMetrics> {
    const rows = await this.loadEvalRowsForRun(runId);
    const aiRows = rows.filter((row) => row.engine === 'ai');
    const aiByItem = new Map(aiRows.map((row) => [row.goldenItemId, row] as const));
    const aiPoints: GoldenMetricPoint[] = [];
    const rulePoints: GoldenMetricPoint[] = [];
    const metricItems: GoldenMetricItem[] = [];
    for (const item of items) {
      const truth = readTruthVerdict(item.truthVerdict);
      if (!truth) continue;
      const metricItem: GoldenMetricItem = {
        truth,
        stratum: isGoldenStratum(item.stratum) ? item.stratum : 'random',
        split: isGoldenSplit(item.split) ? item.split : 'dev',
        module: item.module,
      };
      metricItems.push(metricItem);
      const ai = aiByItem.get(item.id);
      if (ai) {
        aiPoints.push({
          ...metricItem,
          pred: ai.verdict as TestVerdict | 'error',
        });
      }
      rulePoints.push({
        ...metricItem,
        pred: isTestVerdict(item.autoVerdict)
          ? (item.autoVerdict as TestVerdict)
          : 'unsupported',
      });
    }
    return computeGoldenMetrics({
      items: metricItems,
      aiPoints,
      rulePoints,
      errors: aiRows.filter((row) => row.verdict === 'error').length,
    });
  }

  private async finalizeEvalRun(
    run: GoldenEvalRunRow,
    items: GoldenItemRow[],
  ): Promise<void> {
    const metrics = await this.computeMetrics(run.id, items);
    const errorCount = metrics.errors;
    await this.db
      .update(testGoldenEvalRun)
      .set({
        status: 'done',
        metrics,
        note: errorCount > 0 ? `${errorCount} 条 AI 评测失败，已从指标分母剔除` : '',
        updatedAt: new Date(),
      })
      .where(eq(testGoldenEvalRun.id, run.id));
  }

  private buildPromptSnapshot(): { sha: string; text: string } {
    const capability = this.capability.getCapability(AI_REVIEW_INSTANCE);
    const formValue = isRecord(capability) && isRecord(capability.formValue)
      ? capability.formValue
      : {};
    const prompt = readString(formValue.prompt);
    if (!prompt) {
      throw new BadRequestException('当前 AI 复核 Prompt 不可读');
    }
    const text = `${prompt}\n\n[[BUILD_PROMPT_VERSION]]\n${FROZEN_PROMPT_HASH_VERSION}`;
    return {
      sha: createHash('sha256').update(text).digest('hex'),
      text,
    };
  }

  private diffChange(
    truth: GoldenTruthVerdict,
    baseline: string | undefined,
    compare: string | undefined,
  ): GoldenDiffRow['change'] {
    if (baseline === compare) return 'same';
    if (compare === truth && baseline !== truth) return 'fixed';
    if (baseline === truth && compare !== truth) return 'broken';
    return 'changed';
  }

  private groupRate(
    groups: GoldenGroupMetric[],
    key: string,
  ): number | null {
    return groups.find((group) => group.key === key)?.rate ?? null;
  }

  private evalVerdictForSeq(
    rows: GoldenEvalDbRow[],
    itemId: string,
  ): string | null {
    const row = rows.find(
      (entry) => entry.engine === 'ai' && entry.goldenItemId === itemId,
    );
    return row ? row.verdict : null;
  }

  private errorSeqs(
    rows: GoldenEvalDbRow[],
    items: GoldenItemRow[],
  ): number[] {
    const seqByItem = new Map(items.map((item) => [item.id, item.seq] as const));
    return Array.from(
      new Set(
        rows
          .filter((row) => row.verdict === 'error')
          .map((row) => seqByItem.get(row.goldenItemId))
          .filter((seq): seq is number => typeof seq === 'number'),
      ),
    );
  }

  private csvCell(value: string): string {
    return `"${value.replace(/"/g, '""')}"`;
  }
}
