import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { CanRole, NeedLogin } from '@server/platform-core';
import type {
  AiCaseCandidateQualityResponse,
  AiCaseGenerationContext,
  AiCaseGenerationHistoryResponse,
  AiCaseGenerationJob,
  AiReviewAutoResponse,
  AiReviewBatchResponse,
  AiReviewStatsResponse,
  AiReviewTestRunResponse,
  ConfirmAiCaseGenerationResponse,
  CreateAiCaseGenerationResponse,
  CreateTestCasesResponse,
  ExportTestCasesDatasetResponse,
  GenerateTestReportResponse,
  ImportTestCasesDatasetResponse,
  TestCaseDatasetFormat,
  PreviewAiCaseGenerationResponse,
  PreviewTestBatchResponse,
  RejudgeR06Response,
  ReplaceAiCaseGenerationResponse,
  ReviewTestRunResponse,
  StartTestBatchResponse,
  StopTestBatchResponse,
  SyncTestCasesResponse,
  TestBaselineCompareResponse,
  TestBaselineListResponse,
  TestBatch,
  TestBatchCompareResponse,
  TestBatchDetailResponse,
  TestBatchListResponse,
  TestCaseListResponse,
  TestCapacity,
  TestExecutorHealth,
  TestOverviewResponse,
  TestReportListResponse,
  TestBatchSummaryResponse,
  TestCaseQualityResponse,
  TestCaseQualityScanResponse,
  TestRunDetail,
  TestRunInsightResponse,
  TestSettingsResponseWithProfiles,
  TestSyncRun,
  TestWritePolicy,
  TestWritePreflightResponse,
  RetryTestBatchRestoreResponse,
} from '@shared/api.interface';
import { TestBenchAiReviewService } from './test-bench-ai-review.service';
import { TestBenchBatchSummaryService } from './test-bench-batch-summary.service';
import { TestBenchCaseGenerationService } from './test-bench-case-generation.service';
import { TestBenchCaseQualityService } from './test-bench-case-quality.service';
import { TestBenchRunInsightService } from './test-bench-run-insight.service';
import { TestBenchBaselineService } from './test-bench-baseline.service';
import { TestBenchReportService } from './test-bench-report.service';
import { TestBenchRejudgeService } from './test-bench-rejudge.service';
import { TestBenchSettingsService } from './test-bench-settings.service';
import { GenerateTestReportDto } from './dto/report.dto';
import { CaseQualityScanDto } from './dto/case-quality.dto';
import {
  AiCaseCandidateQualityDto,
  ConfirmAiCaseGenerationDto,
  CreateAiCaseGenerationDto,
  PreviewAiCaseGenerationDto,
  ReplaceAiCaseGenerationDto,
} from './dto/ai-case-generation.dto';
import { AiReviewBatchDto } from './dto/ai-review-batch.dto';
import { RejudgeR06Dto } from './dto/rejudge-r06.dto';
import { BackfillCaseModulesDto } from './dto/backfill-case-modules.dto';
import { CreateTestCasesDto } from './dto/create-test-cases.dto';
import { ImportTestCasesDatasetDto } from './dto/dataset-io.dto';
import { ListTestBatchesQueryDto, StartTestBatchDto } from './dto/start-test-batch.dto';
import {
  CompareTestBatchesQueryDto,
  ReviewTestRunDto,
} from './dto/review-test-run.dto';
import {
  ListCaseHistoryQueryDto,
  ListTestCasesQueryDto,
} from './dto/case-list.dto';
import { TestBenchService } from './test-bench.service';
import { UpdateExecutorSettingsDto } from './dto/update-executor-settings.dto';
import { UpdateBatchRunTypeDto } from './dto/data-lifecycle.dto';
import { WritePreflightDto } from './dto/write-preflight.dto';
import { TestBenchWriteService } from './test-bench-write.service';

@Controller('api/test')
@NeedLogin()
export class TestBenchController {
  constructor(
    private readonly service: TestBenchService,
    private readonly aiReviewer: TestBenchAiReviewService,
    private readonly reports: TestBenchReportService,
    private readonly rejudge: TestBenchRejudgeService,
    private readonly settings: TestBenchSettingsService,
    private readonly baselines: TestBenchBaselineService,
    private readonly runInsights: TestBenchRunInsightService,
    private readonly caseQuality: TestBenchCaseQualityService,
    private readonly batchSummaries: TestBenchBatchSummaryService,
    private readonly caseGeneration: TestBenchCaseGenerationService,
    private readonly writeService: TestBenchWriteService,
  ) {}

  @Get('overview')
  overview(@Req() req: Request): Promise<TestOverviewResponse> {
    return this.service.getOverview(req.userContext.env);
  }

  @Get('capacity')
  capacity(): Promise<TestCapacity> {
    return this.service.getCapacity();
  }

  @Get('executor-health')
  executorHealth(@Req() req: Request): Promise<TestExecutorHealth> {
    return this.service.getExecutorHealth(req.userContext.env);
  }

  @Get('write/policy')
  writePolicy(): TestWritePolicy {
    return this.writeService.policy();
  }

  @Post('write/preflight')
  @CanRole(['test_operator'])
  writePreflight(
    @Body() dto: WritePreflightDto,
  ): Promise<TestWritePreflightResponse> {
    return this.writeService.preflight(dto);
  }

  @Patch('executor-health')
  @CanRole(['test_operator'])
  setExecutorAutoResume(
    @Req() req: Request,
    @Body() dto: UpdateExecutorSettingsDto,
  ): Promise<TestExecutorHealth> {
    return this.service.setExecutorAutoResume(
      req.userContext.env,
      dto.autoResume,
    );
  }

  @Get('cases')
  cases(@Query() query: ListTestCasesQueryDto): Promise<TestCaseListResponse> {
    return this.service.listCases(query);
  }

  @Get('cases/ai-generate/context')
  @CanRole(['test_operator'])
  aiGenerationContext(): Promise<AiCaseGenerationContext> {
    return this.caseGeneration.getContext();
  }

  @Get('cases/ai-generate')
  @CanRole(['test_operator'])
  aiGenerationHistory(
    @Query('limit') limit: string | undefined,
    @Req() req: Request,
  ): Promise<AiCaseGenerationHistoryResponse> {
    return this.caseGeneration.listJobs(
      req.userContext.userId,
      Number(limit ?? 10),
    );
  }

  @Post('cases/ai-generate')
  @CanRole(['test_operator'])
  generateCases(
    @Body() dto: CreateAiCaseGenerationDto,
    @Req() req: Request,
  ): Promise<CreateAiCaseGenerationResponse> {
    return this.caseGeneration.start(dto, req.userContext.userId);
  }

  @Get('cases/ai-generate/:id')
  @CanRole(['test_operator'])
  aiGenerationJob(
    @Param('id') id: string,
    @Req() req: Request,
  ): Promise<AiCaseGenerationJob> {
    return this.caseGeneration.getJob(id, req.userContext.userId);
  }

  @Post('cases/ai-generate/:id/confirm')
  @CanRole(['test_operator'])
  confirmAiGeneration(
    @Param('id') id: string,
    @Body() dto: ConfirmAiCaseGenerationDto,
    @Req() req: Request,
  ): Promise<ConfirmAiCaseGenerationResponse> {
    return this.caseGeneration.confirm(id, dto, req.userContext.userId);
  }

  @Post('cases/ai-generate/:id/cancel')
  @CanRole(['test_operator'])
  cancelAiGeneration(
    @Param('id') id: string,
    @Req() req: Request,
  ): Promise<{ job: AiCaseGenerationJob }> {
    return this.caseGeneration.cancel(id, req.userContext.userId);
  }

  @Post('cases/ai-generate/:id/preview-confirm')
  @CanRole(['test_operator'])
  previewAiGeneration(
    @Param('id') id: string,
    @Body() dto: PreviewAiCaseGenerationDto,
    @Req() req: Request,
  ): Promise<PreviewAiCaseGenerationResponse> {
    return this.caseGeneration.previewConfirm(id, dto, req.userContext.userId);
  }

  @Post('cases/ai-generate/:id/quality')
  @CanRole(['test_operator'])
  qualityAiGeneration(
    @Param('id') id: string,
    @Body() dto: AiCaseCandidateQualityDto,
    @Req() req: Request,
  ): Promise<AiCaseCandidateQualityResponse> {
    return this.caseGeneration.qualityCheck(id, dto, req.userContext.userId);
  }

  @Post('cases/ai-generate/:id/replace')
  @CanRole(['test_operator'])
  replaceAiGeneration(
    @Param('id') id: string,
    @Body() dto: ReplaceAiCaseGenerationDto,
    @Req() req: Request,
  ): Promise<ReplaceAiCaseGenerationResponse> {
    return this.caseGeneration.replaceCandidate(
      id,
      dto,
      req.userContext.userId,
    );
  }

  @Get('cases/:seq/history')
  caseHistory(
    @Param('seq') seq: string,
    @Query() query: ListCaseHistoryQueryDto,
  ) {
    const value = Number(seq);
    if (!Number.isInteger(value) || value <= 0) {
      throw new BadRequestException('用例序号不合法');
    }
    return this.service.getCaseHistory(
      value,
      query.page ?? 1,
      query.pageSize ?? 20,
    );
  }

  @Post('cases/modules/backfill')
  @CanRole(['test_operator'])
  backfillCaseModules(
    @Body() dto: BackfillCaseModulesDto,
    @Req() req: Request,
  ) {
    return this.service.backfillModules(
      req.userContext.userId,
      dto.seqs,
      dto.aiLimit ?? 5,
    );
  }

  @Post('cases/sync')
  @CanRole(['test_operator'])
  syncCases(@Req() req: Request): Promise<SyncTestCasesResponse> {
    return this.service.syncCases(req.userContext.userId);
  }

  @Post('cases/import')
  @CanRole(['test_operator'])
  importDataset(
    @Body() dto: ImportTestCasesDatasetDto,
    @Req() req: Request,
  ): Promise<ImportTestCasesDatasetResponse> {
    return this.service.importDataset(dto, req.userContext.userId);
  }

  @Get('cases/export')
  exportDataset(
    @Query('format') format = 'jsonl',
  ): Promise<ExportTestCasesDatasetResponse> {
    const normalized = String(format).trim().toLowerCase();
    if (normalized !== 'jsonl' && normalized !== 'csv' && normalized !== 'yaml') {
      throw new BadRequestException('format 仅支持 jsonl / csv / yaml');
    }
    return this.service.exportDataset(normalized as TestCaseDatasetFormat);
  }

  @Post('cases')
  @CanRole(['test_operator'])
  createCases(
    @Body() dto: CreateTestCasesDto,
    @Req() req: Request,
  ): Promise<CreateTestCasesResponse> {
    return this.service.createCases(dto, req.userContext.userId);
  }

  @Get('sync-runs')
  syncRuns(): Promise<TestSyncRun[]> {
    return this.service.listSyncRuns();
  }

  @Get('settings')
  settingsView(@Req() req: Request): Promise<TestSettingsResponseWithProfiles> {
    return this.settings.getSettings(req.userContext.env);
  }

  @Get('reports')
  async reportList(
    @Query('batchId') batchId?: string,
    @Query('includeDev') includeDev?: string,
    @Query('model') model?: string,
  ): Promise<TestReportListResponse> {
    const withDev = includeDev === 'true' || includeDev === '1';
    const [items, modelOptions] = await Promise.all([
      this.reports.list(batchId, 100, withDev, model ?? ''),
      this.reports.listModelOptions(withDev),
    ]);
    return { items, modelOptions };
  }

  @Post('batches/:id/restore')
  @CanRole(['test_operator'])
  retryRestore(
    @Req() req: Request,
    @Param('id') id: string,
  ): Promise<RetryTestBatchRestoreResponse> {
    return this.writeService.retryRestore(id, req.userContext.userId);
  }

  @Post('batches/:id/report')
  @CanRole(['test_operator'])
  generateReport(
    @Param('id') id: string,
    @Body() dto: GenerateTestReportDto,
    @Req() req: Request,
  ): Promise<GenerateTestReportResponse> {
    return this.reports
      .generate(id, dto.kind ?? 'light', req.userContext.userId)
      .then((report) => ({ report }));
  }

  @Get('reports/table')
  async reportTable(
    @Query('batchId') batchId: string,
    @Res() response: Response,
  ): Promise<void> {
    if (!batchId) throw new BadRequestException('缺少 batchId');
    const table = await this.reports.getCsv(batchId);
    response.setHeader('Content-Type', 'text/csv; charset=utf-8');
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="${encodeURIComponent(table.fileName)}"`,
    );
    response.send(table.content);
  }

  @Get('reports/:id/download')
  async downloadReport(
    @Param('id') id: string,
    @Res() response: Response,
  ): Promise<void> {
    const report = await this.reports.getContent(id);
    response.setHeader('Content-Type', report.contentType);
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="${encodeURIComponent(report.fileName)}"`,
    );
    response.send(report.content);
  }

  @Delete('reports/:id')
  @CanRole(['test_operator'])
  async removeReport(@Param('id') id: string): Promise<{ removed: true }> {
    await this.reports.remove(id);
    return { removed: true };
  }

  @Get('baselines')
  baselineList(): TestBaselineListResponse {
    return { items: this.baselines.list() };
  }

  @Get('baselines/:id/compare')
  baselineCompare(
    @Param('id') id: string,
    @Query('runId') runId?: string,
  ): Promise<TestBaselineCompareResponse> {
    return this.baselines.compare(id, runId);
  }

  @Get('compare/export')
  async compareExport(
    @Query() query: CompareTestBatchesQueryDto,
    @Res() response: Response,
  ): Promise<void> {
    const table = await this.service.compareCsv(
      query.leftBatchId,
      query.rightBatchId,
      query.includeDev === true,
    );
    response.setHeader('Content-Type', 'text/csv; charset=utf-8');
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="${encodeURIComponent(table.fileName)}"`,
    );
    response.send(table.content);
  }

  @Get('batches')
  batches(@Query() query: ListTestBatchesQueryDto): Promise<TestBatchListResponse> {
    const limit = Math.min(Math.max(query.limit ?? 20, 1), 50);
    return this.service.listBatches(
      limit,
      query.includeDev === true,
      query.model ?? '',
    );
  }

  @Post('batches/preview')
  @CanRole(['test_operator'])
  preview(
    @Body() dto: StartTestBatchDto,
  ): Promise<PreviewTestBatchResponse> {
    return this.service.previewBatch(dto);
  }

  @Post('batches')
  @CanRole(['test_operator'])
  start(
    @Body() dto: StartTestBatchDto,
    @Req() req: Request,
  ): Promise<StartTestBatchResponse> {
    return this.service.startBatch(dto, req.userContext.userId, req.userContext.env);
  }

  @Get('compare')
  compare(
    @Query() query: CompareTestBatchesQueryDto,
  ): Promise<TestBatchCompareResponse> {
    return this.service.compareBatches(
      query.leftBatchId,
      query.rightBatchId,
      query.includeDev === true,
    );
  }

  @Patch('batches/:id/run-type')
  @CanRole(['test_operator'])
  updateRunType(
    @Param('id') id: string,
    @Body() dto: UpdateBatchRunTypeDto,
    @Req() req: Request,
  ): Promise<{ batch: TestBatch }> {
    return this.service.updateBatchRunType(id, dto.runType, req.userContext.userId);
  }

  @Get('batches/:id')
  batch(@Param('id') id: string): Promise<TestBatchDetailResponse> {
    return this.service.getBatchDetail(id);
  }

  @Post('batches/:id/stop')
  @CanRole(['test_operator'])
  async stop(
    @Param('id') id: string,
    @Req() req: Request,
  ): Promise<StopTestBatchResponse> {
    const batch = await this.service.stopBatch(id, req.userContext.userId);
    return { batchId: batch.id, status: batch.status };
  }

  @Post('batches/:id/resume')
  @CanRole(['test_operator'])
  async resume(
    @Param('id') id: string,
    @Req() req: Request,
  ): Promise<StopTestBatchResponse> {
    const batch = await this.service.resumeBatch(id, req.userContext.userId);
    return { batchId: batch.id, status: batch.status };
  }

  @Get('runs/:id')
  run(@Param('id') id: string): Promise<TestRunDetail> {
    return this.service.getRun(id);
  }

  @Post('runs/:id/review')
  @CanRole(['test_operator'])
  review(
    @Param('id') id: string,
    @Body() dto: ReviewTestRunDto,
    @Req() req: Request,
  ): Promise<ReviewTestRunResponse> {
    return this.service.reviewRun(id, req.userContext.userId, dto);
  }

  @Post('runs/:id/ai-review')
  @CanRole(['test_operator'])
  aiReview(
    @Param('id') id: string,
    @Req() req: Request,
  ): Promise<AiReviewTestRunResponse> {
    return this.aiReviewer.reviewRun(id, req.userContext.userId);
  }

  @Post('cases/:seq/ai-review')
  @CanRole(['test_operator'])
  aiReviewBySeq(
    @Param('seq') seq: string,
    @Req() req: Request,
  ): Promise<AiReviewTestRunResponse> {
    const value = Number(seq);
    if (!Number.isInteger(value) || value <= 0) {
      throw new BadRequestException('用例序号不合法');
    }
    return this.aiReviewer.reviewLatestBySeq(value, req.userContext.userId);
  }

  @Get('ai-review/stats')
  @CanRole(['test_operator'])
  aiReviewStats(
    @Query('batchId') batchId: string | undefined,
  ): Promise<AiReviewStatsResponse> {
    return this.aiReviewer.getStats(batchId);
  }

  @Post('judgments/rejudge')
  @CanRole(['test_operator'])
  rejudgeR06(
    @Body() dto: RejudgeR06Dto,
    @Req() req: Request,
  ): Promise<RejudgeR06Response> {
    return this.rejudge.rejudgeR06(dto, req.userContext.userId);
  }

  @Post('ai-review/auto')
  @CanRole(['test_operator'])
  aiReviewAuto(
    @Body() dto: AiReviewBatchDto,
    @Req() req: Request,
  ): Promise<AiReviewAutoResponse> {
    return this.aiReviewer.queueAutoReview(
      dto.batchId,
      req.userContext.userId,
    );
  }

  @Post('ai-review/batch')
  @CanRole(['test_operator'])
  aiReviewBatch(
    @Body() dto: AiReviewBatchDto,
    @Req() req: Request,
  ): Promise<AiReviewBatchResponse> {
    return this.aiReviewer.reviewBatch(
      dto.batchId,
      dto.limit ?? 5,
      req.userContext.userId,
      dto.onlyFailed ?? false,
    );
  }

  @Post('cases/quality-scan')
  @CanRole(['test_operator'])
  qualityScan(
    @Body() dto: CaseQualityScanDto,
    @Req() req: Request,
  ): Promise<TestCaseQualityScanResponse> {
    return this.caseQuality.scan(dto.seqs, req.userContext.userId);
  }

  @Post('cases/:seq/quality')
  @CanRole(['test_operator'])
  qualityCheck(
    @Param('seq') seq: string,
    @Req() req: Request,
  ): Promise<TestCaseQualityResponse> {
    const value = Number(seq);
    if (!Number.isInteger(value) || value <= 0) {
      throw new BadRequestException('用例序号不合法');
    }
    return this.caseQuality.check(value, req.userContext.userId);
  }

  @Post('cases/:seq/insight')
  @CanRole(['test_operator'])
  runInsightBySeq(
    @Param('seq') seq: string,
    @Req() req: Request,
  ): Promise<TestRunInsightResponse> {
    const value = Number(seq);
    if (!Number.isInteger(value) || value <= 0) {
      throw new BadRequestException('用例序号不合法');
    }
    return this.runInsights.generateBySeq(value, req.userContext.userId);
  }

  @Post('runs/:id/insight')
  @CanRole(['test_operator'])
  runInsight(
    @Param('id') id: string,
    @Req() req: Request,
  ): Promise<TestRunInsightResponse> {
    return this.runInsights.generate(id, req.userContext.userId);
  }

  @Post('batches/:id/summary')
  @CanRole(['test_operator'])
  batchSummary(
    @Param('id') id: string,
    @Req() req: Request,
  ): Promise<TestBatchSummaryResponse> {
    return this.batchSummaries.generate(id, req.userContext.userId);
  }

  @Get('artifacts/:id/file')
  async artifact(
    @Param('id') id: string,
    @Res() response: Response,
  ): Promise<void> {
    const file = await this.service.readArtifactFile(id);
    response.setHeader('Content-Type', file.contentType);
    response.setHeader(
      'Content-Disposition',
      `inline; filename="${encodeURIComponent(file.fileName)}"`,
    );
    response.setHeader('Cache-Control', 'private, max-age=120');
    response.send(file.buffer);
  }
}
