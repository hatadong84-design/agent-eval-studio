import { createHash } from 'node:crypto';
import {
  ConflictException,
  GoneException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import {
  DRIZZLE_DATABASE,
  type PostgresJsDatabase,
} from '@server/platform-core';
import { and, desc, eq, inArray, lt, ne, sql } from 'drizzle-orm';
import {
  testArtifact,
  testBatch,
  testCase,
  testJudgment,
  testReadback,
  testReport,
  testRun,
} from '../../database/schema';
import {
  aggregateEfficiencyIssues,
  deriveEfficiencyIssues,
  evaluateEfficiency,
  summarizeEfficiency,
} from '@shared/efficiency-metrics';
import {
  aggregateBatchPipelineHealth,
  deriveRunPipelineHealth,
} from '@shared/pipeline-diagnostics';
import {
  AI_REVIEW_AGREEMENT_LABELS,
  formatBatchModelBadge,
  TEST_AI_CONFIDENCE_LABELS,
  TEST_BATCH_SCOPE_LABELS,
  TEST_CASE_ACCESS_MODE_LABELS,
  TEST_CASE_MODULE_LABELS,
  TEST_REPORT_KIND_LABELS,
  TEST_RUN_STATUS_LABELS,
  TEST_VERDICT_LABELS,
  isTestALevel,
  isTestBatchScope,
  isTestRunType,
  isTestRunStatus,
  isTestCaseAccessMode,
  isTestCaseModule,
  isTestVerdict,
  type AiReviewQualityDiagnostics,
  type TestBatchModelMeta,
  type TestJudgment,
  type TestReport,
  type TestReportKind,
  type TestRunType,
  type TestVerdict,
} from '@shared/api.interface';
import { TestBenchArtifactService } from './test-bench-artifact.service';
import { TestBenchBatchLabelService } from './test-bench-batch-label.service';
import { TestBenchBatchSummaryService } from './test-bench-batch-summary.service';
import {
  calculatePassRate,
  formatShanghaiTime,
  parseStoredSummary,
  summarizeDurations,
  verdictPriority,
} from './test-bench-report-format';
import {
  collectInlineScreenshots,
  type ReportArtifactMeta,
} from './test-bench-report-images';
import {
  buildReportHtml,
  countUniqueInlineScreenshots,
  type ReportAiSummaryView,
  type ReportComparisonView,
  type ReportEvidenceView,
  type ReportKpiView,
  type ReportRowView,
} from './test-bench-report-template';
import {
  mapTestBatch,
  mapTestJudgment,
  parseBatchModelMeta,
} from './test-bench.mapper';
import {
  buildAiReviewQualityDiagnostics,
  diagnosticsFromAiDetail,
} from './test-bench-ai-review-diagnostics';
import { normalizeTrace } from './test-bench-trace';

type ReportRow = typeof testReport.$inferSelect;
const MAX_REPORT_CONTENT_BYTES = 8 * 1024 * 1024;

const metricsTrace = (metrics: unknown): unknown => {
  if (typeof metrics !== 'object' || metrics === null) return null;
  return (metrics as { trace?: unknown }).trace ?? null;
};

const mapReport = (
  row: ReportRow,
  runType: TestRunType = 'official',
  modelMeta: TestBatchModelMeta | null = null,
): TestReport => ({
  id: row.id,
  batchId: row.batchId,
  modelMeta,
  runType,
  kind: row.kind === 'full' ? 'full' : 'light',
  format: row.format,
  fileName: row.fileName,
  sizeBytes: row.sizeBytes,
  sha256: row.sha256,
  createdAt: row.createdAt.toISOString(),
  archivedAt: row.archivedAt?.toISOString() ?? null,
});

const EVIDENCE_MODE_LABELS: Record<string, string> = {
  none: '无',
  half: '半程',
  full: '全程',
};

const REPORT_EFFICIENCY_TAG_LABELS: Record<string, string> = {
  answer_too_long: '回答偏长',
  redundant_template: '回答冗余',
  slow_excessive_tools: '工具调用偏多',
  slow_response: '响应偏慢',
};

const READBACK_CONSISTENCY_LABELS: Record<string, string> = {
  consistent: '一致',
  inconsistent: '不一致',
  unknown: '未知',
};

const SUMMARY_ENUM_REPLACEMENTS: Array<[RegExp, string]> = [
  [/\bnot_applicable\b/gu, '不适用'],
  [/\bunsupported\b/gu, '不支持'],
  [/\bblocked_by_env\b/gu, '环境阻塞'],
  [/\bnot_judged\b/gu, '未判定'],
  [/\bcontrolled\b/gu, '含操作类'],
  [/\breadonly\b/gu, '只读'],
  [/\bcompleted\b/gu, '已完成'],
  [/\binterrupted\b/gu, '已中断'],
  [/\binconsistent\b/gu, '不一致'],
  [/\bconsistent\b/gu, '一致'],
  [/\bstopped\b/gu, '已停止'],
  [/\bfailed\b/gu, '失败'],
  [/\bqueued\b/gu, '排队中'],
  [/\brunning\b/gu, '执行中'],
  [/\bpass\b/gu, '通过'],
  [/\bfail\b/gu, '未通过'],
  [/\breview\b/gu, '待复核'],
  [/\bnone\b/gu, '无'],
  [/\bhalf\b/gu, '半程'],
  [/\bfull\b/gu, '全程'],
  [/\bunknown\b/gu, '未知'],
];

const localizeSummaryText = (value: string): string =>
  SUMMARY_ENUM_REPLACEMENTS.reduce(
    (text, [pattern, label]) => text.replace(pattern, label),
    value,
  );

const evidenceModeLabel = (value: string): string =>
  EVIDENCE_MODE_LABELS[value] ?? '未标注';

const accessModeLabel = (value: string): string =>
  isTestCaseAccessMode(value) ? TEST_CASE_ACCESS_MODE_LABELS[value] : '未标注';

const runStatusLabel = (value: string): string =>
  isTestRunStatus(value) ? TEST_RUN_STATUS_LABELS[value] : '未标注';

const verdictLabel = (value: string): string =>
  isTestVerdict(value) ? TEST_VERDICT_LABELS[value] : '未判定';

const scopeLabel = (value: string): string =>
  isTestBatchScope(value) ? TEST_BATCH_SCOPE_LABELS[value] : '未标注';

const readbackLabel = (value: string | null | undefined): string => {
  if (!value) return '未回读';
  return READBACK_CONSISTENCY_LABELS[value] ?? '未标注';
};

const aiReviewLabel = (judgment: TestJudgment | null): string => {
  const review = judgment?.aiReview;
  if (!review) return '未复核';
  const agreement =
    AI_REVIEW_AGREEMENT_LABELS[review.agreement] ?? '规则判定缺失';
  const confidence = TEST_AI_CONFIDENCE_LABELS[review.confidence] ?? '低';
  return `${verdictLabel(review.verdict)} · ${agreement} · ${confidence}置信度`;
};

interface ReportRawRow {
  run: typeof testRun.$inferSelect;
  content: string;
  accessMode: string;
  riskLevel: string;
  module: string;
  category: string;
  judgment: typeof testJudgment.$inferSelect | null;
  readback: typeof testReadback.$inferSelect | null;
  artifacts: ReportArtifactMeta[];
}

interface ReportAiSummary extends ReportAiSummaryView {
  summary: string;
}

@Injectable()
export class TestBenchReportService {
  private readonly logger = new Logger(TestBenchReportService.name);

  constructor(
    @Inject(DRIZZLE_DATABASE) private readonly db: PostgresJsDatabase,
    private readonly batchLabels: TestBenchBatchLabelService,
    private readonly batchSummaries: TestBenchBatchSummaryService,
    private readonly artifacts: TestBenchArtifactService,
  ) {}

  private reportModelLabelExpr = sql<string>`coalesce(
    ${testBatch.modelMeta}->>'actualModelLabel',
    ${testBatch.modelMeta}->>'targetModel'
  )`;

  async listModelOptions(includeDev = false): Promise<string[]> {
    const rows = await this.db
      .selectDistinct({
        model: sql<string>`${testBatch.modelMeta}->>'actualModelLabel'`,
      })
      .from(testBatch)
      .where(includeDev ? undefined : eq(testBatch.runType, 'official'));
    return rows
      .map((row) => (row.model ?? '').trim())
      .filter(Boolean)
      .sort((left, right) => left.localeCompare(right, 'zh-CN'));
  }

  async list(
    batchId?: string,
    limit = 100,
    includeDev = false,
    model = '',
  ): Promise<TestReport[]> {
    const base = this.db
      .select({
        report: testReport,
        runType: testBatch.runType,
        modelMeta: testBatch.modelMeta,
      })
      .from(testReport)
      .innerJoin(testBatch, eq(testReport.batchId, testBatch.id));
    const modelLabel = model.trim();
    const baseConditions = [
      ...(includeDev ? [] : [eq(testBatch.runType, 'official')]),
      ...(modelLabel ? [eq(this.reportModelLabelExpr, modelLabel)] : []),
    ];
    const conditions = batchId
      ? [eq(testReport.batchId, batchId), ...baseConditions]
      : baseConditions;
    const where = conditions.length ? and(...conditions) : undefined;
    const rows = batchId
      ? await base
          .where(where)
          .orderBy(desc(testReport.createdAt))
      : await base
          .where(where)
          .orderBy(desc(testReport.createdAt))
          .limit(limit);
    const reports: TestReport[] = rows.map((row) =>
      mapReport(
        row.report,
        isTestRunType(row.runType) ? row.runType : 'official',
        parseBatchModelMeta(row.modelMeta),
      ),
    );
    const labels = await this.batchLabels.labelsFor(
      reports.map((report) => report.batchId),
    );
    return reports.map((report) => ({
      ...report,
      batchLabel: labels.get(report.batchId),
    }));
  }

  /** 批次终态自动生成轻量报告；行内单条与已有报告跳过，失败只告警。 */
  async generateAuto(
    batchId: string,
    userId: string | null,
  ): Promise<void> {
    try {
      if (!userId) return;
      const [batch] = await this.db
        .select({
          origin: testBatch.origin,
          status: testBatch.status,
          runType: testBatch.runType,
          archivedAt: testBatch.archivedAt,
        })
        .from(testBatch)
        .where(eq(testBatch.id, batchId))
        .limit(1);
      if (!batch || batch.origin === 'row') return;
      if (batch.runType === 'dev_test' || batch.archivedAt) return;
      if (batch.status !== 'completed' && batch.status !== 'failed') return;
      const [existing] = await this.db
        .select({ id: testReport.id })
        .from(testReport)
        .where(eq(testReport.batchId, batchId))
        .limit(1);
      if (existing) return;
      await this.generate(batchId, 'light', userId, {
        reuseSummary: true,
      });
    } catch (error) {
      this.logger.warn(
        `批次报告自动生成失败 batch=${batchId}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  async generate(
    batchId: string,
    kind: TestReportKind,
    userId: string,
    options: { reuseSummary?: boolean } = {},
  ): Promise<TestReport> {
    const [batchRow] = await this.db
      .select()
      .from(testBatch)
      .where(eq(testBatch.id, batchId))
      .limit(1);
    if (!batchRow) throw new NotFoundException('批次不存在');
    if (batchRow.archivedAt) {
      throw new ConflictException('批次已归档，禁止重新生成 HTML 报告');
    }
    const rows = await this.loadRows(batchId);
    const aiSummary = await this.loadAiSummary(
      batchRow,
      batchId,
      userId,
      options.reuseSummary === true,
    );
    const reportRows = this.toReportRows(rows);
    const imageResult = await collectInlineScreenshots(
      rows.map((row) => ({
        runId: row.run.id,
        seq: row.run.seq,
        verdict: this.verdictOf(row),
        artifacts: row.artifacts,
      })),
      this.artifacts,
      this.logger,
    );
    const rowsWithImages = reportRows.map((row, index) => {
      const raw = rows[index];
      const screenshots = imageResult.screenshotsByRun.get(raw.run.id) ?? [];
      const abnormal = ['fail', 'review', 'unsupported'].includes(row.verdict);
      return {
        ...row,
        screenshots,
        screenshotNotice:
          abnormal && raw.artifacts.length > 0 && imageResult.notice
            ? imageResult.notice
            : '',
      };
    });
    const kpi = this.buildKpi(rowsWithImages);
    const durations = summarizeDurations(
      rowsWithImages.map((row) => ({
        seq: row.seq,
        seconds: row.durationSec,
      })),
    );
    const evidence = this.buildEvidence(rowsWithImages);
    const qualityDiagnostics = buildAiReviewQualityDiagnostics(
      rows.map((row) => ({
        seq: row.run.seq,
        diagnostics: diagnosticsFromAiDetail(
          row.judgment?.aiDetail,
          row.judgment?.aiVerdict ?? undefined,
        ),
      })),
    );
    const rowTraces = rows.map((row) =>
      normalizeTrace(metricsTrace(row.run.metrics)),
    );
    const rowDiagnostics = rows.map(
      (row) =>
        diagnosticsFromAiDetail(
          row.judgment?.aiDetail,
          row.judgment?.aiVerdict ?? undefined,
        ) ?? null,
    );
    const efficiencies = rows.map((row, index) =>
      evaluateEfficiency({
        seq: row.run.seq,
        durationMs: row.run.durationMs,
        answer: row.run.answer,
        question: row.content,
        caseMeta: {
          module: row.module,
          accessMode: row.accessMode,
        },
        trace: rowTraces[index],
      }),
    );
    const runHealths = rows.map((row, index) =>
      deriveRunPipelineHealth({
        seq: row.run.seq,
        answer: row.run.answer,
        durationMs: row.run.durationMs,
        question: row.content,
        caseMeta: {
          module: row.module,
          accessMode: row.accessMode,
        },
        efficiency: efficiencies[index],
        trace: rowTraces[index],
        diagnostics: rowDiagnostics[index],
      }),
    );
    const efficiency = summarizeEfficiency(efficiencies);
    const efficiencyIssues = aggregateEfficiencyIssues(efficiencies);
    const pipelineHealth = aggregateBatchPipelineHealth(
      rows.map((row, index) => ({
        seq: row.run.seq,
        answer: row.run.answer,
        durationMs: row.run.durationMs,
        question: row.content,
        caseMeta: {
          module: row.module,
          accessMode: row.accessMode,
        },
        efficiency: efficiencies[index],
        trace: rowTraces[index],
        diagnostics: rowDiagnostics[index],
      })),
    );
    const rowsWithPipeline: ReportRowView[] = rowsWithImages.map(
      (row, index) => {
        const health = runHealths[index];
        const issues = deriveEfficiencyIssues(efficiencies[index]);
        return {
          ...row,
          answerChars: efficiencies[index].charCount,
          pipelineLayers: health.layers.map((layer) => ({
            key: layer.key,
            index: layer.index,
            label: layer.label,
            status: layer.status,
            tone: layer.tone,
            metric: layer.metric,
            issue: layer.issue,
          })),
          actions: health.actions.map((action) => ({
            priority: action.priority,
            title: action.title,
            layer: action.layer,
            layerLabel: action.layerLabel,
            evidence: action.evidence,
            suggestion: action.suggestion,
            seqs: [row.seq],
          })),
          efficiencyTags: issues.map((issue) => ({
            label: REPORT_EFFICIENCY_TAG_LABELS[issue.subCause] ?? '效率问题',
            tone:
              issue.subCause === 'slow_response' ||
              issue.subCause === 'slow_excessive_tools'
                ? ('warn' as const)
                : ('neutral' as const),
          })),
        };
      },
    );
    const previous = await this.loadPreviousComparison(batchRow, kpi);
    const aLevelCount = rowsWithImages.filter((row) =>
      isTestALevel(row.riskLevel),
    ).length;
    const writeCount = rowsWithImages.filter(
      (row) => row.accessModeLabel === TEST_CASE_ACCESS_MODE_LABELS.write,
    ).length;
    const accessBadge =
      aLevelCount > 0
        ? `含 A 级操作 ${aLevelCount} 条`
        : writeCount > 0
          ? `含写入用例 ${writeCount} 条`
          : '仅只读';
    const inlineImageNotice =
      evidence.inlineScreenshot > 0
        ? `异常用例截图已内嵌 ${evidence.inlineScreenshot} 张（单图 ≤ 500 KB，整份图片预算 4 MB）${imageResult.notice ? `；${imageResult.notice}` : ''}`
        : imageResult.notice;
    const labels = await this.batchLabels.labelsFor([batchId]);
    const batchLabel =
      labels.get(batchId) ?? `未分组批次 · ${batchRow.id.slice(0, 8)}`;
    const modelBadge = formatBatchModelBadge(
      parseBatchModelMeta(batchRow.modelMeta),
    );
    const html = buildReportHtml({
      batchId: batchRow.id,
      batchLabel,
      modelBadge,
      scopeLabel: scopeLabel(batchRow.scope),
      accessBadge,
      total: batchRow.total,
      completed: batchRow.completedCount,
      failed: batchRow.failedCount,
      aLevelCount,
      writeCount,
      generatedAt: formatShanghaiTime(new Date()),
      kpi,
      durations,
      evidence,
      rows: rowsWithPipeline,
      aiSummary,
      qualityDiagnostics,
      efficiency,
      efficiencyIssues,
      pipelineHealth,
      inlineImageNotice,
      previous,
    });
    const content = Buffer.from(html, 'utf8');
    if (content.byteLength > MAX_REPORT_CONTENT_BYTES) {
      throw new PayloadTooLargeException(
        '报告正文超过 8MB，拒绝写入数据库；可减少内联截图后重试',
      );
    }
    const sha256 = createHash('sha256').update(content).digest('hex');
    const fileName = `report_${batchId}_${kind}.html`;
    await this.db
      .delete(testReport)
      .where(
        and(
          eq(testReport.batchId, batchId),
          eq(testReport.kind, kind),
          eq(testReport.format, 'html'),
        ),
      );
    const [saved] = await this.db
      .insert(testReport)
      .values({
        batchId,
        kind,
        format: 'html',
        fileName,
        storage: 'inline',
        locator: '',
        content: html,
        sizeBytes: content.byteLength,
        sha256,
        createdBy: userId,
        updatedBy: userId,
      })
      .returning();
    return {
      ...mapReport(
        saved,
        batchRow.runType === 'dev_test' ? 'dev_test' : 'official',
        parseBatchModelMeta(batchRow.modelMeta),
      ),
      batchLabel,
    };
  }

  async getByFileName(
    fileName: string,
  ): Promise<{ fileName: string; content: string; contentType: string }> {
    const [row] = await this.db
      .select()
      .from(testReport)
      .where(eq(testReport.fileName, fileName))
      .orderBy(desc(testReport.createdAt))
      .limit(1);
    if (!row) throw new NotFoundException('报告不存在');
    return this.getContent(row.id);
  }

  async getContent(
    id: string,
  ): Promise<{ fileName: string; content: string; contentType: string }> {
    const [row] = await this.db
      .select()
      .from(testReport)
      .where(eq(testReport.id, id))
      .limit(1);
    if (!row) throw new NotFoundException('报告不存在');
    if (row.archivedAt) {
      throw new GoneException(
        '报告正文已按冷数据策略归档，核心判定与统计摘要仍保留',
      );
    }
    return {
      fileName: row.fileName || `report_${row.batchId}.html`,
      content: row.content || '<p>报告内容为空</p>',
      contentType: 'text/html; charset=utf-8',
    };
  }

  async remove(id: string): Promise<void> {
    const deleted = await this.db
      .delete(testReport)
      .where(eq(testReport.id, id))
      .returning({ id: testReport.id });
    if (deleted.length === 0) throw new NotFoundException('报告不存在');
  }

  async getCsv(
    batchId: string,
  ): Promise<{ fileName: string; content: string }> {
    const [batchRow] = await this.db
      .select()
      .from(testBatch)
      .where(eq(testBatch.id, batchId))
      .limit(1);
    if (!batchRow) throw new NotFoundException('批次不存在');
    const rows = await this.loadRows(batchId);
    const header = [
      '序号',
      '用例',
      '类型',
      '取证',
      '状态',
      '最终判定',
      '规则',
      '人工理由',
      '回答秒',
      '截图',
      '回读',
      'AI 复核',
      '回答',
    ];
    const body = rows.map((row) => {
      const judgment = row.judgment
        ? mapTestJudgment(row.judgment, row.run.answer)
        : null;
      const finalVerdict = judgment?.finalVerdict ?? 'not_judged';
      return [
        row.run.seq,
        row.content,
        accessModeLabel(row.accessMode),
        evidenceModeLabel(row.run.evidenceMode),
        runStatusLabel(row.run.status),
        verdictLabel(finalVerdict),
        judgment?.autoRule ?? '',
        judgment?.manualReason ?? '',
        (row.run.answerMs / 1000).toFixed(1),
        row.artifacts.length,
        readbackLabel(row.readback?.consistency),
        aiReviewLabel(judgment),
        row.run.answer,
      ]
        .map((value) => `"${String(value ?? '').replace(/"/g, '""')}"`)
        .join(',');
    });
    return {
      fileName: `report_${batchId}.csv`,
      content: `\uFEFF${header.join(',')}\n${body.join('\n')}`,
    };
  }

  private async loadRows(batchId: string): Promise<ReportRawRow[]> {
    const rows = await this.db
      .select({
        run: testRun,
        content: testCase.content,
        accessMode: testCase.accessMode,
        riskLevel: testCase.riskLevel,
        module: testCase.module,
        category: testCase.category,
        judgment: testJudgment,
        readback: testReadback,
      })
      .from(testRun)
      .leftJoin(testCase, eq(testRun.seq, testCase.seq))
      .leftJoin(testJudgment, eq(testRun.id, testJudgment.runId))
      .leftJoin(
        testReadback,
        and(
          eq(testReadback.batchId, testRun.batchId),
          eq(testReadback.seq, testRun.seq),
          eq(testReadback.phase, 'after'),
        ),
      )
      .where(eq(testRun.batchId, batchId))
      .orderBy(testRun.seq);
    const runIds = rows.map((row) => row.run.id);
    const artifactRows = runIds.length
      ? await this.db
          .select({
            id: testArtifact.id,
            runId: testArtifact.runId,
            label: testArtifact.label,
            sizeBytes: testArtifact.sizeBytes,
          })
          .from(testArtifact)
          .where(inArray(testArtifact.runId, runIds))
      : [];
    const artifactsByRun = new Map<string, ReportArtifactMeta[]>();
    for (const artifact of artifactRows) {
      const list = artifactsByRun.get(artifact.runId) ?? [];
      list.push({
        id: artifact.id,
        label: artifact.label,
        sizeBytes: artifact.sizeBytes,
      });
      artifactsByRun.set(artifact.runId, list);
    }
    return rows.map((row) => ({
      run: row.run,
      content: row.content ?? '',
      accessMode: row.accessMode ?? '',
      riskLevel: row.riskLevel ?? '',
      module: row.module ?? '',
      category: row.category ?? '',
      judgment: row.judgment,
      readback: row.readback,
      artifacts: artifactsByRun.get(row.run.id) ?? [],
    }));
  }

  private toReportRows(rows: ReportRawRow[]): ReportRowView[] {
    return rows.map((row) => {
      const judgment = row.judgment
        ? mapTestJudgment(row.judgment, row.run.answer)
        : null;
      const finalVerdict: TestVerdict = judgment?.finalVerdict ?? 'not_judged';
      const review = judgment?.aiReview ?? null;
      const hasDiff = review?.agreement === 'disagree';
      const aiReview = review
        ? {
            verdict: review.verdict,
            verdictLabel: verdictLabel(review.verdict),
            agreementLabel:
              AI_REVIEW_AGREEMENT_LABELS[review.agreement] ?? '规则判定缺失',
            confidenceLabel:
              TEST_AI_CONFIDENCE_LABELS[review.confidence] ?? '低',
            reason: review.reason ?? '',
            quote: review.quote ?? '',
            hasDiff,
          }
        : null;
      const manualReason = judgment?.manualReason?.trim() ?? '';
      const fact = judgment?.factCheck ?? null;
      const factLabel =
        fact?.status === 'match'
          ? '事实一致'
          : fact?.status === 'mismatch'
            ? '事实冲突'
            : fact?.status === 'unavailable'
              ? '无法对账'
              : '未对账';
      const moduleLabel = isTestCaseModule(row.module)
        ? TEST_CASE_MODULE_LABELS[row.module]
        : '未归类';
      const categoryLabel =
        row.category.trim() && row.category.trim() !== 'unknown'
          ? row.category.trim()
          : moduleLabel;
      const searchParts = [
        String(row.run.seq),
        `Q${row.run.seq}`,
        `序号 ${row.run.seq}`,
        `第${row.run.seq}条`,
        `用例${row.run.seq}`,
        `case-${row.run.seq}`,
        row.content,
        row.run.answer,
        categoryLabel,
        moduleLabel,
        aiReview?.reason ?? '',
        aiReview?.quote ?? '',
        judgment?.autoRule ?? '',
        judgment?.autoReason ?? '',
        manualReason,
        fact?.reason ?? '',
      ];
      return {
        seq: row.run.seq,
        content: row.content,
        answer: row.run.answer ?? '',
        accessModeLabel: accessModeLabel(row.accessMode),
        moduleLabel,
        category: categoryLabel,
        riskLevel: row.riskLevel || 'Q',
        statusLabel: runStatusLabel(row.run.status),
        evidenceLabel: evidenceModeLabel(row.run.evidenceMode),
        readbackLabel: readbackLabel(row.readback?.consistency),
        factStatus: fact?.status ?? '',
        factLabel,
        factReason: fact?.reason ?? '',
        manualReason,
        autoRule: judgment?.autoRule ?? '',
        autoReason: judgment?.autoReason ?? row.run.error ?? '',
        durationSec: row.run.answerMs / 1000,
        artifactCount: row.artifacts.length,
        verdict: finalVerdict,
        verdictLabel: verdictLabel(finalVerdict),
        aiReview,
        screenshots: [],
        screenshotNotice: '',
        searchText: searchParts.join(' ').toLowerCase(),
        priority: verdictPriority(finalVerdict, hasDiff),
        hasState: Boolean(row.run.stateBeforeSha || row.run.stateAfterSha),
      };
    });
  }

  private verdictOf(row: ReportRawRow): TestVerdict {
    if (!row.judgment) return 'not_judged';
    return mapTestJudgment(row.judgment, row.run.answer).finalVerdict;
  }

  private buildKpi(rows: ReportRowView[]): ReportKpiView {
    const count = (verdict: TestVerdict): number =>
      rows.filter((row) => row.verdict === verdict).length;
    const pass = count('pass');
    const fail = count('fail');
    return {
      pass,
      fail,
      review: count('review'),
      unsupported: count('unsupported'),
      notApplicable: count('not_applicable'),
      notJudged: rows.filter((row) =>
        ['not_judged', 'blocked_by_env'].includes(row.verdict),
      ).length,
      rate: calculatePassRate(pass, fail),
      effectiveTotal: pass + fail,
    };
  }

  private buildEvidence(rows: ReportRowView[]): ReportEvidenceView {
    return {
      answer: rows.filter((row) => row.answer.trim().length > 0).length,
      screenshot: rows.reduce((total, row) => total + row.artifactCount, 0),
      inlineScreenshot: countUniqueInlineScreenshots(rows),
      state: rows.filter((row) => row.hasState).length,
      readback: rows.filter((row) => row.readbackLabel !== '未回读').length,
    };
  }

  private async loadPreviousComparison(
    batchRow: typeof testBatch.$inferSelect,
    currentKpi: ReportKpiView,
  ): Promise<ReportComparisonView | null> {
    if (currentKpi.rate === null) return null;
    try {
      const [previous] = await this.db
        .select({ id: testBatch.id })
        .from(testBatch)
        .where(
          and(
            eq(testBatch.runType, batchRow.runType),
            ne(testBatch.id, batchRow.id),
            ne(testBatch.origin, 'row'),
            lt(testBatch.createdAt, batchRow.createdAt),
          ),
        )
        .orderBy(desc(testBatch.createdAt))
        .limit(1);
      if (!previous) return null;
      const [counts] = await this.db
        .select({
          pass: sql<number>`(count(*) filter (where ${testJudgment.finalVerdict} = 'pass'))::int`,
          fail: sql<number>`(count(*) filter (where ${testJudgment.finalVerdict} = 'fail'))::int`,
        })
        .from(testRun)
        .innerJoin(testJudgment, eq(testJudgment.runId, testRun.id))
        .where(eq(testRun.batchId, previous.id));
      const previousRate = calculatePassRate(
        Number(counts?.pass ?? 0),
        Number(counts?.fail ?? 0),
      );
      if (previousRate === null) return null;
      return {
        previousRate,
        rateDelta:
          Math.round((currentKpi.rate - previousRate) * 10) / 10,
      };
    } catch (error) {
      this.logger.warn(
        `报告环比基准读取失败 batch=${batchRow.id}`,
        error instanceof Error ? error.stack : String(error),
      );
      return null;
    }
  }

  private async loadAiSummary(
    batchRow: typeof testBatch.$inferSelect,
    batchId: string,
    userId: string,
    reuseSummary: boolean,
  ): Promise<ReportAiSummary> {
    if (reuseSummary) {
      const parsed = parseStoredSummary(
        localizeSummaryText(batchRow.aiSummary ?? ''),
      );
      return { ...parsed, fallback: true };
    }
    try {
      const generated = await this.batchSummaries.generate(batchId, userId);
      return {
        summary: localizeSummaryText(
          generated.summary.split('\n')[0]?.trim() ?? '',
        ),
        highlights: generated.highlights.map(localizeSummaryText),
        topIssues: generated.topIssues.map(localizeSummaryText),
        suggestions: generated.suggestions.map(localizeSummaryText),
        fallback: false,
      };
    } catch (error) {
      this.logger.warn(
        `报告 AI 总结生成失败，使用已有总结 batch=${batchId}`,
        error instanceof Error ? error.stack : String(error),
      );
      const parsed = parseStoredSummary(
        localizeSummaryText(batchRow.aiSummary ?? ''),
      );
      return { ...parsed, fallback: true };
    }
  }
}
