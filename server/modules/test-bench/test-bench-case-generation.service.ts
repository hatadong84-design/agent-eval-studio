import { randomUUID } from 'node:crypto';
import {
  BadGatewayException,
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
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import {
  AI_CASE_GENERATION_MODULES,
  TEST_CASE_MODULE_LABELS,
  isAiCaseGenerationModule,
  isAiCaseGenerationStatus,
  isTestCaseModule,
  isTestRiskLevel,
  type AiCaseCandidateQualityItem,
  type AiCaseCandidateQualityRequest,
  type AiCaseCandidateQualityResponse,
  type AiCaseCoverage,
  type AiCaseCoverageBucket,
  type AiCaseEntityPool,
  type AiCaseGenerationCandidate,
  type AiCaseGenerationConfirmItem,
  type AiCaseGenerationContext,
  type AiCaseGenerationHistoryResponse,
  type AiCaseGenerationJob,
  type AiCaseGenerationModule,
  type ConfirmAiCaseGenerationRequest,
  type ConfirmAiCaseGenerationResponse,
  type CreateAiCaseGenerationRequest,
  type CreateAiCaseGenerationResponse,
  type PreviewAiCaseGenerationRequest,
  type PreviewAiCaseGenerationResponse,
  type ReplaceAiCaseGenerationRequest,
  type ReplaceAiCaseGenerationResponse,
  type TestCaseModule,
  type TestRiskLevel,
} from '@shared/api.interface';
import { testCase, testCaseAiGeneration } from '../../database/schema';
import {
  AI_GENERATION_TIMEOUT_MS,
  callWithTimeout,
  classifyGenerationError,
  isRecord,
  trimAiText,
} from './test-bench-ai-support';
import { judgeTestCaseModuleByRule } from './test-case-module';
import { TestBenchService } from './test-bench.service';

const GENERATION_INSTANCE = 'ai_generate_test_case_1';
const GENERATION_TOTAL_BUDGET_MS = 30_000;
const GENERATION_ACTION = 'textToJson';
const QUALITY_INSTANCE = 'test_case_quality_check_1';
const QUALITY_ACTION = 'textToJson';
const MAX_SOURCE_CASES = 500;
const MAX_PROMPT_CASES = 80;
const MAX_CANDIDATE_CONTENT = 500;
const MAX_PROMPT_TEXT = 300;
const MAX_TARGET_CAPABILITIES = 5;
const MAX_HISTORY = 20;
const MAX_STALE_MS = 2 * 60 * 1000;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const EVIDENCE_MODES = ['none', 'half', 'full'];
const ACTIVE_STATUSES: AiCaseGenerationJob['status'][] = ['queued', 'running'];
const FAKE_LANDMARKS = [
  '天安门',
  '外滩',
  '陆家嘴',
  '故宫',
  '西湖',
  '长城',
  '东方明珠',
  '鸟巢',
];
const SITE_PATTERN =
  /[\u4e00-\u9fa5A-Za-z0-9]{2,10}(?:站点|场馆|园区|厂区|车间|基地|工厂)/gu;
const PROJECT_PATTERN =
  /[\u4e00-\u9fa5A-Za-z0-9]{2,10}(?:项目|工程|片区)/gu;
const DEVICE_PATTERN = /\b[A-Z]{1,4}[-_]?[0-9]{3,6}\b/gu;
const ENTITY_SUFFIXES = [
  '站点',
  '场馆',
  '园区',
  '厂区',
  '车间',
  '基地',
  '工厂',
  '项目',
  '工程',
  '片区',
];
const ENTITY_PREFIXES = [
  '帮我分析一下',
  '刷新一下',
  '分析一下',
  '帮我找一下',
  '帮我查一下',
  '查一下',
  '查询一下',
  '看一下',
  '帮我看看',
  '看看',
  '查询',
  '查看',
  '统计',
  '获取',
  '打开',
  '现在',
  '本周',
  '今日',
  '这个',
  '那个',
  '我们',
  '你们',
  '帮我',
  '把',
  '对',
];
const GENERIC_ENTITIES = ['我们', '你们', '一下', '这个', '那个', '所有'];
const GENERIC_ENTITY_BODIES = [
  '同时',
  '并且',
  '以及',
  '顺便',
  '统计',
  '列出',
  '列一下',
  '查询',
  '查看',
  '获取',
  '一下',
  '所有',
  '全部',
  '整个',
  '当前',
  '实时',
  '今天',
  '今日',
];

const trimEntity = (word: string): string | null => {
  const suffix = ENTITY_SUFFIXES.find((item: string) => word.endsWith(item));
  if (!suffix) return null;
  let text = word;
  let changed = true;
  while (changed) {
    changed = false;
    ENTITY_PREFIXES.forEach((prefix: string) => {
      if (
        text.startsWith(prefix)
        && text.length > prefix.length + suffix.length
      ) {
        text = text.slice(prefix.length);
        changed = true;
      }
    });
  }
  const body = text.slice(0, text.length - suffix.length);
  if (body.length < 2 || GENERIC_ENTITIES.includes(body)) return null;
  if (GENERIC_ENTITY_BODIES.some((item: string) => body.includes(item))) {
    return null;
  }
  return text;
};
const VIRTUAL_ZONE_PATTERN = /(项目|片区|区域|路段|园区)[ ]*[A-Za-z][ ]*(区|号|期)/u;

interface CaseSnapshot {
  seq: number;
  content: string;
  module: TestCaseModule;
  capability: string;
  category: string;
  accessMode: string;
  riskLevel: string;
  evidenceMode: string;
  instrType: string;
}

const normalizeContent = (value: string): string =>
  value.replace(/[ \t\r\n]+/gu, '').trim();

const countBuckets = (values: string[]): AiCaseCoverageBucket[] => {
  const counts = new Map<string, number>();
  values.forEach((value: string) => {
    const name = value.trim();
    if (!name) return;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  });
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((left, right) =>
      left.count === right.count
        ? left.name.localeCompare(right.name)
        : left.count - right.count,
    );
};

const MODULE_LABEL_MAP = new Map<string, TestCaseModule>(
  (Object.keys(TEST_CASE_MODULE_LABELS) as TestCaseModule[]).map(
    (key: TestCaseModule) => [TEST_CASE_MODULE_LABELS[key], key],
  ),
);

const parseModuleName = (value: unknown): TestCaseModule | undefined => {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (isAiCaseGenerationModule(text)) return text;
  return MODULE_LABEL_MAP.get(text);
};

const uniqText = (values: string[], limit: number): string[] => {
  const seen = new Set<string>();
  const result: string[] = [];
  values.forEach((value: string) => {
    const text = value.trim();
    if (!text || seen.has(text) || result.length >= limit) return;
    seen.add(text);
    result.push(text);
  });
  return result;
};

@Injectable()
export class TestBenchCaseGenerationService {
  private readonly logger = new Logger(TestBenchCaseGenerationService.name);

  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    @Inject(CapabilityService) private readonly capability: CapabilityService,
    private readonly testBench: TestBenchService,
  ) {}

  async getContext(): Promise<AiCaseGenerationContext> {
    const snapshot = await this.loadSnapshot();
    return {
      coverage: this.buildCoverage(snapshot),
      entityPool: this.buildEntityPool(snapshot),
    };
  }

  async start(
    dto: CreateAiCaseGenerationRequest,
    userId: string,
  ): Promise<CreateAiCaseGenerationResponse> {
    await this.assertNoActiveJob(userId);
    const snapshot = await this.loadSnapshot();
    const coverage = this.buildCoverage(snapshot);
    const promptText = (dto.prompt ?? '').trim().slice(0, MAX_PROMPT_TEXT);
    const capabilityNames = new Set(
      snapshot
        .map((row: CaseSnapshot) => row.capability.trim())
        .filter((item: string) => item.length > 0),
    );
    const targetModules: TestCaseModule[] = [];
    (dto.targetModules ?? []).forEach((item: TestCaseModule) => {
      if (isAiCaseGenerationModule(item) && targetModules.indexOf(item) < 0) {
        targetModules.push(item);
      }
    });
    const targetCapabilities = targetModules.length > 0
      ? []
      : uniqText(
        (dto.targetCapabilities ?? []).filter((item: string) =>
          capabilityNames.has(item.trim()),
        ),
        MAX_TARGET_CAPABILITIES,
      );
    const [row] = await this.db
      .insert(testCaseAiGeneration)
      .values({
        status: 'queued',
        requestedCount: dto.count,
        coverage: { ...coverage, targetModules },
        candidates: [],
        error: '',
        confirmedCount: 0,
        cancelReason: '',
        prompt: promptText,
        targetCapabilities,
        createdBy: userId,
        updatedBy: userId,
      })
      .returning();
    const job = this.mapJob(row);
    void this.runGeneration({
      jobId: job.id,
      count: dto.count,
      coverage,
      snapshot,
      userId,
      promptText,
      targetModules,
      targetCapabilities,
    });
    return { job };
  }

  async getJob(id: string, userId: string): Promise<AiCaseGenerationJob> {
    const row = await this.findOwnedRow(id, userId);
    const pending = row.status === 'queued' || row.status === 'running';
    if (pending && Date.now() - row.updatedAt.getTime() > MAX_STALE_MS) {
      const [updated] = await this.db
        .update(testCaseAiGeneration)
        .set({
          status: 'failed',
          error: '生成任务超时未完成，请重试',
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(testCaseAiGeneration.id, row.id),
            inArray(testCaseAiGeneration.status, ACTIVE_STATUSES),
          ),
        )
        .returning();
      if (updated) return this.mapJob(updated);
    }
    return this.mapJob(row);
  }

  async listJobs(
    userId: string,
    limit: number,
  ): Promise<AiCaseGenerationHistoryResponse> {
    const size = Math.min(Math.max(Number(limit) || 10, 1), MAX_HISTORY);
    const rows = await this.db
      .select()
      .from(testCaseAiGeneration)
      .where(
        sql`(${testCaseAiGeneration.createdBy}).user_id = ${userId}`,
      )
      .orderBy(desc(testCaseAiGeneration.createdAt))
      .limit(size);
    return { items: rows.map((row) => this.mapJob(row)) };
  }

  async cancel(
    id: string,
    userId: string,
  ): Promise<{ job: AiCaseGenerationJob }> {
    const row = await this.findOwnedRow(id, userId);
    if (row.status === 'cancelled') return { job: this.mapJob(row) };
    if (row.status === 'confirming') {
      throw new ConflictException('正在写入用例库，无法取消');
    }
    if (row.status !== 'queued' && row.status !== 'running') {
      throw new ConflictException('该任务已结束，无法取消');
    }
    const [updated] = await this.db
      .update(testCaseAiGeneration)
      .set({
        status: 'cancelled',
        cancelReason: 'user_cancelled',
        updatedAt: new Date(),
        updatedBy: userId,
      })
      .where(
        and(
          eq(testCaseAiGeneration.id, id),
          inArray(testCaseAiGeneration.status, ACTIVE_STATUSES),
        ),
      )
      .returning();
    if (updated) {
      this.logger.log(`AI 生成任务已取消 job=${id}`);
      return { job: this.mapJob(updated) };
    }
    const fresh = await this.findOwnedRow(id, userId);
    return { job: this.mapJob(fresh) };
  }

  async replaceCandidate(
    id: string,
    dto: ReplaceAiCaseGenerationRequest,
    userId: string,
  ): Promise<ReplaceAiCaseGenerationResponse> {
    const row = await this.findOwnedRow(id, userId);
    if (row.status !== 'succeeded') {
      throw new ConflictException('该生成任务当前不可替换候选');
    }
    const originals = this.parseCandidates(row.candidates);
    const target = originals.find(
      (item: AiCaseGenerationCandidate) => item.id === dto.candidateId,
    );
    if (!target) throw new NotFoundException('候选不存在');
    const snapshot = await this.loadSnapshot();
    const coverage = this.buildCoverage(snapshot);
    const pool = this.buildEntityPool(snapshot);
    const storedModules = this.parseCoverage(row.coverage).targetModules ?? [];
    const storedTargets = storedModules.length > 0
      ? []
      : Array.isArray(row.targetCapabilities)
        ? row.targetCapabilities.filter(
            (item: unknown): item is string => typeof item === 'string',
          )
        : [];
    const targets = storedTargets.length
      ? storedTargets
      : (target.capability ? [target.capability] : []);
    const others = originals.filter(
      (item: AiCaseGenerationCandidate) => item.id !== target.id,
    );
    const prompt = this.buildPrompt(1, coverage, snapshot, pool, {
      promptText: row.prompt ?? '',
      targetModules: storedModules,
      targetCapabilities: targets,
      generated: others.map(
        (item: AiCaseGenerationCandidate) => item.content,
      ),
    });
    const output = await callWithTimeout(
      this.capability
        .load(GENERATION_INSTANCE)
        .call(GENERATION_ACTION, { generation_input: prompt }),
      AI_GENERATION_TIMEOUT_MS,
    );
    const rawCases =
      isRecord(output) && Array.isArray(output.cases) ? output.cases : [];
    const [candidate] = this.normalizeCandidates(
      rawCases,
      1,
      snapshot,
      pool,
      others,
      storedModules,
      targets,
    );
    if (!candidate) {
      throw new BadGatewayException('模型没有返回可用候选，请重试');
    }
    const next = originals.map((item: AiCaseGenerationCandidate) =>
      item.id === target.id ? candidate : item,
    );
    const [updated] = await this.db
      .update(testCaseAiGeneration)
      .set({ candidates: next, updatedAt: new Date(), updatedBy: userId })
      .where(
        and(
          eq(testCaseAiGeneration.id, id),
          eq(testCaseAiGeneration.status, 'succeeded'),
        ),
      )
      .returning();
    if (!updated) throw new ConflictException('任务状态已变化，请刷新后重试');
    this.logger.log(`AI 生成候选已替换 job=${id} candidate=${target.id}`);
    return { candidate, job: this.mapJob(updated) };
  }

  async previewConfirm(
    id: string,
    dto: PreviewAiCaseGenerationRequest,
    userId: string,
  ): Promise<PreviewAiCaseGenerationResponse> {
    const row = await this.findOwnedRow(id, userId);
    const originals = this.parseCandidates(row.candidates);
    const items = this.normalizeConfirmItems(dto.candidates, originals);
    const existingKeys = await this.loadExistingKeys();
    return this.evaluateConfirm(items, originals, existingKeys);
  }

  async confirm(
    id: string,
    dto: ConfirmAiCaseGenerationRequest,
    userId: string,
  ): Promise<ConfirmAiCaseGenerationResponse> {
    const row = await this.findOwnedRow(id, userId);
    if (row.status !== 'succeeded') {
      throw new ConflictException('该生成任务当前不可确认');
    }
    const [claimed] = await this.db
      .update(testCaseAiGeneration)
      .set({ status: 'confirming', updatedAt: new Date(), updatedBy: userId })
      .where(
        and(
          eq(testCaseAiGeneration.id, id),
          eq(testCaseAiGeneration.status, 'succeeded'),
        ),
      )
      .returning();
    if (!claimed) throw new ConflictException('该生成任务正在确认中');

    try {
      const originals = this.parseCandidates(claimed.candidates);
      const wanted = new Set(dto.candidateIds ?? []);
      const rawItems: AiCaseGenerationConfirmItem[] = dto.candidates?.length
        ? dto.candidates
        : originals
            .filter((item: AiCaseGenerationCandidate) => wanted.has(item.id))
            .map((item: AiCaseGenerationCandidate) => ({
              id: item.id,
              content: item.content,
              riskLevel: item.riskLevel,
              evidenceMode: item.evidenceMode,
            }));
      const items = this.normalizeConfirmItems(rawItems, originals);
      if (items.length === 0) {
        throw new BadRequestException('没有可新增的候选');
      }
      const existingKeys = await this.loadExistingKeys();
      const accepted: AiCaseGenerationConfirmItem[] = [];
      const batchKeys = new Set<string>();
      items.forEach((item: AiCaseGenerationConfirmItem) => {
        const key = normalizeContent(item.content);
        if (!key || existingKeys.has(key) || batchKeys.has(key)) return;
        batchKeys.add(key);
        accepted.push(item);
      });
      if (accepted.length === 0) {
        throw new BadRequestException('候选与现有用例重复，未新增任何用例');
      }
      const capabilityByName = new Map<string, AiCaseGenerationCandidate>();
      originals.forEach((item: AiCaseGenerationCandidate) => {
        capabilityByName.set(item.id, item);
      });
      const result = await this.testBench.createCases(
        {
          cases: accepted.map((item: AiCaseGenerationConfirmItem) => {
            const origin = capabilityByName.get(item.id);
            return {
              content: item.content,
              riskLevel: item.riskLevel,
              evidenceMode: item.evidenceMode,
              capability: origin?.capability ?? '',
              category: origin?.category ?? '',
              note: origin?.note ?? '',
              accessMode: 'readonly',
              instrType: 'AI生成',
            };
          }),
        },
        userId,
        {
          source: 'ai',
          instrType: 'AI生成',
          accessReason: 'AI 生成，人工确认',
        },
      );

      const now = new Date();
      await this.db
        .update(testCaseAiGeneration)
        .set({
          status: 'confirmed',
          confirmedCount: result.total,
          confirmedAt: now,
          updatedAt: now,
          updatedBy: userId,
        })
        .where(eq(testCaseAiGeneration.id, id));

      this.logger.log(
        `AI 生成用例已入库 job=${id} created=${result.total} skipped=${items.length - accepted.length}`,
      );
      return {
        created: result.total,
        skipped: items.length - accepted.length,
        total: items.length,
        items: result.created,
      };
    } catch (error) {
      await this.db
        .update(testCaseAiGeneration)
        .set({ status: 'succeeded', updatedAt: new Date() })
        .where(
          and(
            eq(testCaseAiGeneration.id, id),
            eq(testCaseAiGeneration.status, 'confirming'),
          ),
        );
      throw error;
    }
  }

  async qualityCheck(
    id: string,
    dto: AiCaseCandidateQualityRequest,
    userId: string,
  ): Promise<AiCaseCandidateQualityResponse> {
    const row = await this.findOwnedRow(id, userId);
    const candidates = this.parseCandidates(row.candidates);
    const wanted = new Set(dto.candidateIds ?? []);
    const selected = candidates
      .filter((item: AiCaseGenerationCandidate) => wanted.has(item.id))
      .slice(0, 8);
    if (selected.length === 0) {
      throw new BadRequestException('请选择需要质检的候选');
    }
    const items: AiCaseCandidateQualityItem[] = [];
    for (const item of selected) {
      const text = [
        `用例指令：${item.content}`,
        `级别：${item.riskLevel}；取证：${item.evidenceMode}`,
        `能力：${item.capability || '未标注'}；分类：${item.category || '未标注'}`,
        `类型：${item.instrType || '常规'}`,
        '请评估该用例是否可执行、断言是否清晰、是否与现有用例重复。',
      ].join('\n');
      let output: unknown;
      try {
        output = await callWithTimeout(
          this.capability
            .load(QUALITY_INSTANCE)
            .call(QUALITY_ACTION, { test_case_text: text }),
        );
      } catch (error) {
        this.logger.error(
          `候选质检调用失败 job=${id} candidate=${item.id}`,
          error instanceof Error ? error.stack : String(error),
        );
        throw new BadGatewayException('AI 质检调用失败，请稍后重试');
      }
      const record: Record<string, unknown> = isRecord(output) ? output : {};
      const levelText = trimAiText(record.level, 32);
      items.push({
        id: item.id,
        level: /pass|通过|ok/iu.test(levelText) ? 'pass' : 'needs_fix',
        issue: trimAiText(record.issue, 240),
        suggestion: trimAiText(record.suggestion, 300),
      });
    }
    return { items };
  }

  private async runGeneration(input: {
    jobId: string;
    count: number;
    coverage: AiCaseCoverage;
    snapshot: CaseSnapshot[];
    userId: string;
    promptText: string;
    targetModules: TestCaseModule[];
    targetCapabilities: string[];
  }): Promise<void> {
    const { jobId, count, coverage, snapshot, userId } = input;
    const startedAt = Date.now();
    try {
      const [claimed] = await this.db
        .update(testCaseAiGeneration)
        .set({ status: 'running', updatedAt: new Date(), updatedBy: userId })
        .where(
          and(
            eq(testCaseAiGeneration.id, jobId),
            inArray(testCaseAiGeneration.status, ACTIVE_STATUSES),
          ),
        )
        .returning({ id: testCaseAiGeneration.id });
      if (!claimed) {
        this.logger.log(`AI 生成任务已取消，跳过执行 job=${jobId}`);
        return;
      }
      const pool = this.buildEntityPool(snapshot);
      let candidates: AiCaseGenerationCandidate[] = [];
      for (let round = 0; round < 2 && candidates.length < count; round += 1) {
        const remaining = GENERATION_TOTAL_BUDGET_MS - (Date.now() - startedAt);
        if (remaining < 8_000) break;
        const need = count - candidates.length;
        const prompt = this.buildPrompt(need, coverage, snapshot, pool, {
          promptText: input.promptText,
          targetModules: input.targetModules,
          targetCapabilities: input.targetCapabilities,
          generated: candidates.map(
            (item: AiCaseGenerationCandidate) => item.content,
          ),
        });
        const output = await callWithTimeout(
          this.capability
            .load(GENERATION_INSTANCE)
            .call(GENERATION_ACTION, { generation_input: prompt }),
          Math.min(AI_GENERATION_TIMEOUT_MS, remaining),
        );
        const rawCases =
          isRecord(output) && Array.isArray(output.cases) ? output.cases : [];
        const batch = this.normalizeCandidates(
          rawCases,
          need,
          snapshot,
          pool,
          candidates,
          input.targetModules,
          input.targetCapabilities,
        );
        candidates = candidates.concat(batch);
        if (batch.length === 0) break;
      }
      if (candidates.length === 0) {
        await this.failJob(
          jobId,
          Date.now() - startedAt >= GENERATION_TOTAL_BUDGET_MS
            ? '本次生成超时（30 秒），可减少条数后重试'
            : '模型没有返回候选，请调整条数或稍后重试',
        );
        return;
      }
      const [saved] = await this.db
        .update(testCaseAiGeneration)
        .set({
          status: 'succeeded',
          candidates,
          error: '',
          updatedAt: new Date(),
          updatedBy: userId,
        })
        .where(
          and(
            eq(testCaseAiGeneration.id, jobId),
            inArray(testCaseAiGeneration.status, ACTIVE_STATUSES),
          ),
        )
        .returning({ id: testCaseAiGeneration.id });
      if (!saved) {
        this.logger.log(
          `AI 生成任务已取消，丢弃后台返回结果 job=${jobId} candidates=${candidates.length}`,
        );
        return;
      }
      this.logger.log(
        `AI 生成用例完成 job=${jobId} candidates=${candidates.length}`,
      );
    } catch (error) {
      const failure = classifyGenerationError(error);
      this.logger.error(
        `AI 生成用例失败 job=${jobId} kind=${failure.kind}`,
        error instanceof Error ? error.stack : String(error),
      );
      await this.failJob(
        jobId,
        Date.now() - startedAt >= GENERATION_TOTAL_BUDGET_MS
          ? '本次生成超时（30 秒），可减少条数后重试'
          : failure.message,
      );
    }
  }

  private async failJob(jobId: string, message: string): Promise<void> {
    try {
      const [updated] = await this.db
        .update(testCaseAiGeneration)
        .set({
          status: 'failed',
          error: message,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(testCaseAiGeneration.id, jobId),
            inArray(testCaseAiGeneration.status, ACTIVE_STATUSES),
          ),
        )
        .returning({ id: testCaseAiGeneration.id });
      if (!updated) {
        this.logger.log(`AI 生成任务已取消，跳过失败回写 job=${jobId}`);
      }
    } catch (error) {
      this.logger.error(
        `AI 生成任务失败状态写入失败 job=${jobId}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  private async assertNoActiveJob(userId: string): Promise<void> {
    const [active] = await this.db
      .select({ id: testCaseAiGeneration.id })
      .from(testCaseAiGeneration)
      .where(
        and(
          inArray(testCaseAiGeneration.status, ACTIVE_STATUSES),
          sql`(${testCaseAiGeneration.createdBy}).user_id = ${userId}`,
        ),
      )
      .limit(1);
    if (active) {
      throw new ConflictException(
        '上一个生成任务还未结束，请等待或取消后再试',
      );
    }
  }

  private async loadSnapshot(): Promise<CaseSnapshot[]> {
    const rows = await this.db
      .select({
        seq: testCase.seq,
        content: testCase.content,
        module: testCase.module,
        capability: testCase.capability,
        category: testCase.category,
        accessMode: testCase.accessMode,
        riskLevel: testCase.riskLevel,
        evidenceMode: testCase.evidenceMode,
        instrType: testCase.instrType,
      })
      .from(testCase)
      .where(eq(testCase.active, true))
      .orderBy(asc(testCase.seq))
      .limit(MAX_SOURCE_CASES);
    return rows.map((row) => ({
      ...row,
      module: isTestCaseModule(row.module) ? row.module : 'unclassified',
    }));
  }

  private async loadExistingKeys(): Promise<Set<string>> {
    const rows = await this.db
      .select({ content: testCase.content })
      .from(testCase)
      .where(eq(testCase.active, true))
      .limit(MAX_SOURCE_CASES);
    return new Set(
      rows
        .map((item: { content: string }) => normalizeContent(item.content))
        .filter((key: string) => key.length > 0),
    );
  }

  private sampleBalanced(
    snapshot: CaseSnapshot[],
    limit: number,
  ): CaseSnapshot[] {
    if (snapshot.length <= limit) return snapshot;
    const groups = new Map<string, CaseSnapshot[]>();
    snapshot.forEach((row: CaseSnapshot) => {
      const key = row.capability.trim() || '未标注能力';
      const list = groups.get(key);
      if (list) {
        list.push(row);
      } else {
        groups.set(key, [row]);
      }
    });
    const buckets = [...groups.values()];
    const picked: CaseSnapshot[] = [];
    let index = 0;
    let hasMore = true;
    while (picked.length < limit && hasMore) {
      hasMore = false;
      for (const bucket of buckets) {
        if (picked.length >= limit) break;
        const row = bucket[index];
        if (!row) continue;
        picked.push(row);
        hasMore = true;
      }
      index += 1;
    }
    return picked;
  }

  private buildCoverage(snapshot: CaseSnapshot[]): AiCaseCoverage {
    const capabilities = countBuckets(
      snapshot.map((row: CaseSnapshot) => row.capability),
    );
    const sampled = this.sampleBalanced(snapshot, MAX_PROMPT_CASES);
    const moduleCounts = new Map<string, number>();
    snapshot.forEach((row: CaseSnapshot) => {
      if (row.module === 'unclassified') return;
      moduleCounts.set(row.module, (moduleCounts.get(row.module) ?? 0) + 1);
    });
    const modules = AI_CASE_GENERATION_MODULES.map(
      (module: string, index: number) => ({
        name: module,
        count: moduleCounts.get(module) ?? 0,
        order: index,
      }),
    )
      .sort((left, right) => left.count === right.count
        ? left.order - right.order
        : left.count - right.count)
      .map((item) => ({ name: item.name, count: item.count }));
    return {
      total: snapshot.length,
      sampledCount: sampled.length,
      modules,
      capabilities,
      categories: countBuckets(
        snapshot.map((row: CaseSnapshot) => row.category),
      ),
      accessModes: countBuckets(
        snapshot.map((row: CaseSnapshot) => row.accessMode),
      ),
      riskLevels: countBuckets(
        snapshot.map((row: CaseSnapshot) => row.riskLevel),
      ),
      evidenceModes: countBuckets(
        snapshot.map((row: CaseSnapshot) => row.evidenceMode),
      ),
      instrTypes: countBuckets(
        snapshot.map((row: CaseSnapshot) => row.instrType),
      ),
      undercoveredCapabilities: capabilities
        .slice(0, 5)
        .map((item: AiCaseCoverageBucket) => item.name),
    };
  }

  private buildEntityPool(snapshot: CaseSnapshot[]): AiCaseEntityPool {
    const sites: string[] = [];
    const projects: string[] = [];
    const devices: string[] = [];
    const collect = (target: string[], matches: string[]): void => {
      matches.forEach((word: string) => {
        const trimmed = trimEntity(word);
        if (trimmed) target.push(trimmed);
      });
    };
    snapshot.forEach((row: CaseSnapshot) => {
      const text = row.content || '';
      collect(sites, text.match(SITE_PATTERN) ?? []);
      collect(projects, text.match(PROJECT_PATTERN) ?? []);
      devices.push(...(text.match(DEVICE_PATTERN) ?? []));
    });
    return {
      sites: uniqText(sites, 10),
      projects: uniqText(projects, 10),
      devices: uniqText(devices, 8),
    };
  }

  private describePool(pool: AiCaseEntityPool): string[] {
    const lines: string[] = ['【真实业务实体池（只能引用这些实体或通用指代）】'];
    const section = (label: string, values: string[]) => {
      lines.push(`${label}：${values.length ? values.join('、') : '（无）'}`);
    };
    section('已建档站点/园区', pool.sites);
    section('已建档项目/路段', pool.projects);
    section('设备号示例', pool.devices);
    return lines;
  }

  private describeModuleSamples(
    modules: TestCaseModule[],
    snapshot: CaseSnapshot[],
  ): string[] {
    const lines: string[] = ['【所选模块的现有用例（用于对齐提问方式）】'];
    modules.forEach((module: TestCaseModule) => {
      const label = TEST_CASE_MODULE_LABELS[module];
      const rows = snapshot
        .filter((row: CaseSnapshot) => row.module === module)
        .slice(0, 2);
      const samples = rows.length > 0
        ? rows
          .map(
            (row: CaseSnapshot) => `seq ${row.seq} `
              + row.content.replace(/[ \t\r\n]+/gu, ' ').slice(0, 120),
          )
          .join('；')
        : '（该模块暂无现有用例，按模块定义自行设计）';
      lines.push(`- ${label}（${module}）：${samples}`);
    });
    return lines;
  }

  private buildPrompt(
    count: number,
    coverage: AiCaseCoverage,
    snapshot: CaseSnapshot[],
    pool: AiCaseEntityPool,
    options: {
      promptText: string;
      targetModules: TestCaseModule[];
      targetCapabilities: string[];
      generated: string[];
    },
  ): string {
    const bucketLines = (label: string, buckets: AiCaseCoverageBucket[]) => {
      if (buckets.length === 0) return [`${label}：（无）`];
      const items = buckets
        .slice(0, 30)
        .map((item: AiCaseCoverageBucket) => `${item.name}（${item.count}）`);
      return [`${label}：`, ...items.map((item: string) => `- ${item}`)];
    };
    const capabilityWhiteList = coverage.capabilities
      .map((item: AiCaseCoverageBucket) => item.name)
      .join('、');
    const categoryWhiteList = coverage.categories
      .map((item: AiCaseCoverageBucket) => item.name)
      .join('、');
    const sampled = this.sampleBalanced(snapshot, MAX_PROMPT_CASES);
    const simplify = sampled.map(
      (row: CaseSnapshot) =>
        `${row.seq}. [${row.riskLevel}][${row.accessMode}][${row.evidenceMode}] `
        + `模块=${TEST_CASE_MODULE_LABELS[row.module] || row.module} `
        + `能力=${row.capability || '未标注'} 分类=${row.category || '未标注'} `
        + `指令=${row.content.replace(/[ \t\r\n]+/gu, ' ').slice(0, 180)}`,
    );
    const targets = options.targetCapabilities;
    const moduleTargets = options.targetModules;
    const moduleNames = moduleTargets
      .map((module: TestCaseModule) => TEST_CASE_MODULE_LABELS[module])
      .join('、');
    const moduleBlock = moduleTargets.length > 0
      ? [
        '【本次定向补充模块（硬约束，必须遵守）】',
        `- 本轮只允许生成以下模块的候选（共 ${moduleNames}）：`,
        ...moduleTargets.map(
          (module: TestCaseModule) => `  - ${TEST_CASE_MODULE_LABELS[module]}`
            + `：module 字段填 "${module}"`,
        ),
        '- 每条候选的 module 必须严格填写上面列出的英文 key（例如 lighting），不要填中文名称',
        `- 共生成 ${count} 条，每个模块至少 1 条；条数不足以覆盖全部模块时，优先覆盖前面的模块`,
        '- 如果某个模块实在写不出合规候选，宁可不输出该条，也不得改填其他模块',
        '',
        ...this.describeModuleSamples(moduleTargets, snapshot),
        '',
      ]
      : [];
    const capabilityRule = targets.length
      ? targets.join('、')
      : capabilityWhiteList;
    const targetBlock = targets.length > 0 && moduleTargets.length === 0
      ? [
          '【本次定向补充（硬约束，必须遵守）】',
          `- 本轮只允许生成以下方向的候选：${targets.join('、')}`,
          '- 每条候选的 capability 必须严格取自上面列出的方向，禁止填写列表之外的能力',
          `- 共生成 ${count} 条，每个方向至少 1 条；条数不足以覆盖全部方向时，优先覆盖前面的方向`,
          '- 如果某个方向实在写不出合规候选，宁可不输出该条，也不得改填其他方向',
          '',
        ]
      : [];
    const generatedLines = options.generated.length
      ? [
          '',
          '【本轮已生成候选（不要重复或近似复述）】',
          ...options.generated.map(
            (text: string) =>
              `- ${text.replace(/[ \t\r\n]+/gu, ' ').slice(0, 120)}`,
          ),
        ]
      : [];
    const lines = [
      '请基于下面的用例库覆盖情况，补写新的智能体测试用例候选。',
      '',
      `【现有用例总数】${coverage.total}（本次参考均衡采样 ${coverage.sampledCount} 条）`,
      '',
      ...this.describePool(pool),
      '',
      '【硬性禁编规则】',
      '- 只能使用上面实体池中的真实实体，或使用「当前项目 / 全部目标节点 / 本批次站点」这类通用指代；',
      '- 严禁虚构城市地标（例如天安门广场）、虚拟分区（例如项目A区）、未建档站点或设备；',
      '- 严禁编造系统不支持的指标（例如谐波超标时长、电能质量频谱），只能用现有用例出现过的口径；',
      '',
      ...bucketLines('【业务能力覆盖（由少到多）】', coverage.capabilities),
      '',
      ...bucketLines('【用例分类覆盖（由少到多）】', coverage.categories),
      '',
      ...bucketLines('【指令类型覆盖】', coverage.instrTypes),
      '',
      ...bucketLines('【级别分布】', coverage.riskLevels),
      '',
      '【覆盖较少的业务能力（优先补充）】',
      coverage.undercoveredCapabilities.length
        ? coverage.undercoveredCapabilities.join('、')
        : '（无）',
      '',
      ...moduleBlock,
      ...targetBlock,
      ...(options.promptText
        ? [`【补充场景要求】${options.promptText}`, '']
        : []),
      `【现有用例摘要（均衡采样 ${sampled.length} 条，用于避免重复）】`,
      ...simplify,
      ...generatedLines,
      '',
      '【生成要求】',
      `- 生成恰好 ${count} 条候选`,
      '- riskLevel 只能是 Q 或 B，禁止生成 A / A1 / A2 / A3 / A4 级用例',
      moduleTargets.length > 0
        ? `- module 必须从以下列表取值：${moduleTargets.join('、')}`
        : '- module 必须从以下模块中取值（无法判断时按 capability 对应模块填）：device / lighting / energy / environment / knowledge / multimodal / overview',
      `- capability 必须从以下白名单中取值：${capabilityRule || '（无）'}`,
      `- category 必须从以下白名单中取值：${categoryWhiteList || '（无）'}`,
      '- evidenceMode 只能取 none / half / full',
      '- accessMode 固定为「只读」',
      '- instrType 只能从【指令类型覆盖】里出现过的类型中取值，例如 常规 / 边界 / 异常 / 模糊',
      '- note 写明这条候选补充了哪个覆盖空白',
      '- 不得与上面列出的现有用例重复或近似复述',
      '- 候选内容必须是可对着真实系统执行的指令，不要出现假设性描述',
      '',
      '只输出 JSON，不要输出解释文字。',
    ];
    return lines.join('\n');
  }

  private normalizeCandidates(
    rawCases: unknown[],
    count: number,
    snapshot: CaseSnapshot[],
    pool: AiCaseEntityPool,
    prior: AiCaseGenerationCandidate[],
    targetModules: TestCaseModule[],
    targets: string[],
  ): AiCaseGenerationCandidate[] {
    const existing = new Map<string, number>();
    snapshot.forEach((row: CaseSnapshot) => {
      const key = normalizeContent(row.content);
      if (key && !existing.has(key)) existing.set(key, row.seq);
    });
    const capabilityWhiteList = new Set(
      snapshot
        .map((row: CaseSnapshot) => row.capability.trim())
        .filter((item: string) => item.length > 0),
    );
    const categoryWhiteList = new Set(
      snapshot
        .map((row: CaseSnapshot) => row.category.trim())
        .filter((item: string) => item.length > 0),
    );
    const batchIndex = new Map<string, number>();
    prior.forEach((item: AiCaseGenerationCandidate) => {
      const key = normalizeContent(item.content);
      if (key && !batchIndex.has(key)) batchIndex.set(key, item.duplicateIndex ?? 1);
    });
    const candidates: AiCaseGenerationCandidate[] = [];
    const capabilityModules = new Map<string, Map<TestCaseModule, number>>();
    snapshot.forEach((row: CaseSnapshot) => {
      if (row.module === 'unclassified') return;
      const capability = row.capability.trim();
      if (!capability) return;
      const counts = capabilityModules.get(capability)
        ?? new Map<TestCaseModule, number>();
      counts.set(row.module, (counts.get(row.module) ?? 0) + 1);
      capabilityModules.set(capability, counts);
    });
    const capabilityToModule = new Map<string, TestCaseModule>();
    capabilityModules.forEach(
      (counts: Map<TestCaseModule, number>, capability: string) => {
        let best: TestCaseModule | null = null;
        let bestCount = 0;
        counts.forEach((value: number, moduleKey: TestCaseModule) => {
          if (value > bestCount) {
            best = moduleKey;
            bestCount = value;
          }
        });
        if (best) capabilityToModule.set(capability, best);
      },
    );

    rawCases.forEach((entry: unknown) => {
      if (candidates.length >= count) return;
      if (!isRecord(entry)) return;
      const content =
        typeof entry.content === 'string' ? entry.content.trim() : '';
      if (!content || content.length > MAX_CANDIDATE_CONTENT) return;
      const capability =
        typeof entry.capability === 'string' ? entry.capability.trim() : '';
      const category =
        typeof entry.category === 'string' ? entry.category.trim() : '';
      if (!capabilityWhiteList.has(capability)) return;
      if (targets.length > 0 && targets.indexOf(capability) < 0) return;
      if (!categoryWhiteList.has(category)) return;
      const parsedModule = parseModuleName(entry.module);
      let module: TestCaseModule | undefined;
      if (targetModules.length > 0) {
        if (parsedModule && targetModules.indexOf(parsedModule) >= 0) {
          module = parsedModule;
        } else if (targetModules.length === 1) {
          module = targetModules[0];
        } else {
          return;
        }
      } else {
        const resolved = parsedModule && isAiCaseGenerationModule(parsedModule)
          ? parsedModule
          : capabilityToModule.get(capability)
            ?? judgeTestCaseModuleByRule(content)?.module
            ?? null;
        if (!resolved) return;
        module = resolved;
      }
      const riskLevel =
        typeof entry.riskLevel === 'string' ? entry.riskLevel.trim() : '';
      if (riskLevel !== 'Q' && riskLevel !== 'B') return;
      if (!isTestRiskLevel(riskLevel)) return;
      const evidenceMode =
        typeof entry.evidenceMode === 'string'
          ? entry.evidenceMode.trim()
          : 'none';
      const normalizedEvidence = EVIDENCE_MODES.includes(evidenceMode)
        ? evidenceMode
        : 'none';
      const instrType = this.normalizeInstrType(entry.instrType);
      const note =
        typeof entry.note === 'string' ? entry.note.trim().slice(0, 300) : '';
      const key = normalizeContent(content);
      const existingSeq = existing.get(key) ?? null;
      const priorIndex = batchIndex.get(key) ?? null;
      const index = prior.length + candidates.length + 1;
      let duplicateType: AiCaseGenerationCandidate['duplicateType'] = null;
      let duplicateSeq: number | null = null;
      let duplicateIndex: number | null = null;
      if (existingSeq !== null) {
        duplicateType = 'existing';
        duplicateSeq = existingSeq;
      } else if (priorIndex !== null) {
        duplicateType = 'candidate';
        duplicateIndex = priorIndex;
      }
      if (!batchIndex.has(key)) batchIndex.set(key, index);
      candidates.push({
        id: randomUUID(),
        content,
        module,
        capability,
        category,
        riskLevel,
        evidenceMode: normalizedEvidence,
        accessMode: 'readonly',
        instrType,
        note,
        duplicate: duplicateType !== null,
        duplicateOf: duplicateSeq ?? duplicateIndex,
        duplicateType,
        duplicateSeq,
        duplicateIndex,
        warnings: this.detectWarnings(content, pool),
      });
    });
    return candidates;
  }

  private detectWarnings(content: string, pool: AiCaseEntityPool): string[] {
    const warnings: string[] = [];
    if (FAKE_LANDMARKS.some((word: string) => content.includes(word))) {
      warnings.push('含库外地标，建议改成已建档实体后再入库');
    }
    if (VIRTUAL_ZONE_PATTERN.test(content)) {
      warnings.push('疑似虚拟分区（如项目A区），请核对真实实体');
    }
    const unknownSites = this.findUnknownEntities(
      content,
      pool.sites,
      SITE_PATTERN,
    );
    if (unknownSites.length > 0) {
      warnings.push(
        `含库外实体（${unknownSites.join('、')}），建议改为已建档站点`,
      );
    }
    const unknownProjects = this.findUnknownEntities(
      content,
      pool.projects,
      PROJECT_PATTERN,
    );
    if (unknownProjects.length > 0) {
      warnings.push(
        `含库外项目（${unknownProjects.join('、')}），建议核对真实项目`,
      );
    }
    return warnings;
  }

  private findUnknownEntities(
    content: string,
    knownList: string[],
    pattern: RegExp,
  ): string[] {
    if (knownList.length === 0) return [];
    const known = new Set(knownList);
    const matches = (content.match(pattern) ?? [])
      .map((word: string) => trimEntity(word))
      .filter((word): word is string => word !== null);
    return uniqText(
      matches.filter((item: string) => {
        if (known.has(item)) return false;
        return !knownList.some(
          (entity: string) =>
            item.includes(entity) || entity.includes(item),
        );
      }),
      2,
    );
  }

  private normalizeInstrType(value: unknown): string {
    const text = typeof value === 'string' ? value.trim().slice(0, 32) : '';
    return text || '常规';
  }

  private normalizeConfirmItems(
    items: AiCaseGenerationConfirmItem[] | undefined,
    originals: AiCaseGenerationCandidate[],
  ): AiCaseGenerationConfirmItem[] {
    if (!Array.isArray(items)) return [];
    const known = new Map<string, AiCaseGenerationCandidate>();
    originals.forEach((item: AiCaseGenerationCandidate) => {
      known.set(item.id, item);
    });
    const result: AiCaseGenerationConfirmItem[] = [];
    items.slice(0, 8).forEach((item: AiCaseGenerationConfirmItem) => {
      if (!isRecord(item)) return;
      const id = typeof item.id === 'string' ? item.id : '';
      if (!known.has(id)) return;
      const content =
        typeof item.content === 'string' ? item.content.trim() : '';
      if (!content || content.length > MAX_CANDIDATE_CONTENT) return;
      const riskLevel = item.riskLevel;
      if (riskLevel !== 'Q' && riskLevel !== 'B') return;
      const evidenceMode =
        typeof item.evidenceMode === 'string' ? item.evidenceMode.trim() : '';
      result.push({
        id,
        content,
        riskLevel: riskLevel as TestRiskLevel,
        evidenceMode: EVIDENCE_MODES.includes(evidenceMode)
          ? evidenceMode
          : 'none',
      });
    });
    const seen = new Set<string>();
    return result.filter((item: AiCaseGenerationConfirmItem) => {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
  }

  private evaluateConfirm(
    items: AiCaseGenerationConfirmItem[],
    originals: AiCaseGenerationCandidate[],
    existingKeys: Set<string>,
  ): PreviewAiCaseGenerationResponse {
    const invalidCount = Math.max(
      0,
      (Array.isArray(items) ? items.length : 0) - items.length,
    );
    let willCreate = 0;
    let willSkipExisting = 0;
    let willSkipDuplicate = 0;
    const batchKeys = new Set<string>();
    items.forEach((item: AiCaseGenerationConfirmItem) => {
      const key = normalizeContent(item.content);
      if (!key) {
        willSkipExisting += 0;
        return;
      }
      if (existingKeys.has(key)) {
        willSkipExisting += 1;
        return;
      }
      if (batchKeys.has(key)) {
        willSkipDuplicate += 1;
        return;
      }
      batchKeys.add(key);
      willCreate += 1;
    });
    const invalidFromOriginals = originals.filter(
      (item: AiCaseGenerationCandidate) => item.duplicateType === 'existing',
    ).length;
    return {
      willCreate,
      willSkipExisting,
      willSkipDuplicate,
      willSkipInvalid: invalidCount + Math.max(0, invalidFromOriginals - willSkipExisting),
    };
  }

  private async findOwnedRow(
    id: string,
    userId: string,
  ): Promise<typeof testCaseAiGeneration.$inferSelect> {
    if (!UUID_RE.test(id)) throw new NotFoundException('生成任务不存在');
    const [row] = await this.db
      .select()
      .from(testCaseAiGeneration)
      .where(eq(testCaseAiGeneration.id, id))
      .limit(1);
    if (!row || row.createdBy !== userId) {
      throw new NotFoundException('生成任务不存在');
    }
    return row;
  }

  private mapJob(
    row: typeof testCaseAiGeneration.$inferSelect,
  ): AiCaseGenerationJob {
    const targets = Array.isArray(row.targetCapabilities)
      ? row.targetCapabilities.filter(
          (item: unknown): item is string => typeof item === 'string',
        )
      : [];
    const coverage = this.parseCoverage(row.coverage);
    return {
      id: row.id,
      status: isAiCaseGenerationStatus(row.status) ? row.status : 'failed',
      requestedCount: row.requestedCount,
      prompt: row.prompt ?? '',
      targetModules: coverage.targetModules ?? [],
      targetCapabilities: targets,
      cancelReason: row.cancelReason ?? '',
      coverage,
      candidates: this.parseCandidates(row.candidates),
      error: row.error,
      confirmedCount: row.confirmedCount,
      confirmedAt: row.confirmedAt ? row.confirmedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private parseCoverage(value: unknown): AiCaseCoverage {
    const record = isRecord(value) ? value : {};
    const capabilities = this.parseBuckets(record.capabilities);
    return {
      total: typeof record.total === 'number' ? record.total : 0,
      sampledCount:
        typeof record.sampledCount === 'number'
          ? record.sampledCount
          : Math.min(capabilities.length * 0, 0),
      modules: this.parseBuckets(record.modules).filter(
        (item: AiCaseCoverageBucket) => isAiCaseGenerationModule(item.name),
      ),
      targetModules: Array.isArray(record.targetModules)
        ? record.targetModules.filter(
            (item: unknown): item is AiCaseGenerationModule =>
              typeof item === 'string' && isAiCaseGenerationModule(item),
          )
        : [],
      capabilities,
      categories: this.parseBuckets(record.categories),
      accessModes: this.parseBuckets(record.accessModes),
      riskLevels: this.parseBuckets(record.riskLevels),
      evidenceModes: this.parseBuckets(record.evidenceModes),
      instrTypes: this.parseBuckets(record.instrTypes),
      undercoveredCapabilities: Array.isArray(record.undercoveredCapabilities)
        ? record.undercoveredCapabilities.filter(
            (item: unknown): item is string => typeof item === 'string',
          )
        : [],
    };
  }

  private parseBuckets(value: unknown): AiCaseCoverageBucket[] {
    if (!Array.isArray(value)) return [];
    const buckets: AiCaseCoverageBucket[] = [];
    value.forEach((entry: unknown) => {
      if (!isRecord(entry)) return;
      const name = typeof entry.name === 'string' ? entry.name : '';
      if (!name) return;
      buckets.push({
        name,
        count: typeof entry.count === 'number' ? entry.count : 0,
      });
    });
    return buckets;
  }

  private parseCandidates(value: unknown): AiCaseGenerationCandidate[] {
    if (!Array.isArray(value)) return [];
    const candidates: AiCaseGenerationCandidate[] = [];
    value.forEach((entry: unknown) => {
      if (!isRecord(entry)) return;
      const content =
        typeof entry.content === 'string' ? entry.content.trim() : '';
      if (!content) return;
      const riskLevel =
        typeof entry.riskLevel === 'string' && isTestRiskLevel(entry.riskLevel)
          ? entry.riskLevel
          : 'Q';
      const duplicateOf =
        typeof entry.duplicateOf === 'number' ? entry.duplicateOf : null;
      const rawType =
        entry.duplicateType === 'existing' || entry.duplicateType === 'candidate'
          ? entry.duplicateType
          : entry.duplicate === true
            ? 'existing'
            : null;
      candidates.push({
        id: typeof entry.id === 'string' ? entry.id : randomUUID(),
        content,
        module: parseModuleName(entry.module) ?? undefined,
        capability:
          typeof entry.capability === 'string' ? entry.capability : '',
        category: typeof entry.category === 'string' ? entry.category : '',
        riskLevel,
        evidenceMode:
          typeof entry.evidenceMode === 'string' ? entry.evidenceMode : 'none',
        accessMode: 'readonly',
        instrType: typeof entry.instrType === 'string' ? entry.instrType : '常规',
        note: typeof entry.note === 'string' ? entry.note : '',
        duplicate: entry.duplicate === true || rawType !== null,
        duplicateOf,
        duplicateType: rawType,
        duplicateSeq:
          typeof entry.duplicateSeq === 'number'
            ? entry.duplicateSeq
            : rawType === 'existing'
              ? duplicateOf
              : null,
        duplicateIndex:
          typeof entry.duplicateIndex === 'number'
            ? entry.duplicateIndex
            : rawType === 'candidate'
              ? duplicateOf
              : null,
        warnings: Array.isArray(entry.warnings)
          ? entry.warnings.filter(
              (item: unknown): item is string => typeof item === 'string',
            )
          : [],
      });
    });
    return candidates;
  }
}
