import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { CanRole, NeedLogin } from '@server/platform-core';
import type {
  GoldenAgreementResponse,
  GoldenDeleteEvalRunResponse,
  GoldenEvalRetryResponse,
  GoldenEvalRun,
  GoldenEvalRunListResponse,
  GoldenEvalStartResponse,
  GoldenEvalStepResponse,
  GoldenEvidenceCheckStartResponse,
  GoldenEvidenceCheckStepResponse,
  GoldenItem,
  GoldenItemDetail,
  GoldenItemListResponse,
  GoldenMetricsResponse,
  GoldenPromptSnapshot,
  GoldenSampleResponse,
} from '@shared/api.interface';
import {
  GoldenDecideDto,
  GoldenEvalRetryDto,
  GoldenEvalStartDto,
  GoldenEvalStepDto,
  GoldenLabelDto,
  GoldenSampleDto,
} from './dto/golden.dto';
import { TestBenchGoldenService } from './test-bench-golden.service';

@Controller('api/test/golden')
@NeedLogin()
export class TestBenchGoldenController {
  constructor(private readonly golden: TestBenchGoldenService) {}

  @Post('evidence-check/start')
  @CanRole(['test_operator'])
  evidenceCheckStart(): Promise<GoldenEvidenceCheckStartResponse> {
    return this.golden.evidenceCheckStart();
  }

  @Post('evidence-check/step')
  @CanRole(['test_operator'])
  evidenceCheckStep(): Promise<GoldenEvidenceCheckStepResponse> {
    return this.golden.evidenceCheckStep();
  }

  @Post('sample')
  @CanRole(['test_operator'])
  sample(@Body() dto: GoldenSampleDto): Promise<GoldenSampleResponse> {
    return this.golden.sample(dto);
  }

  @Get('items')
  listItems(
    @Query('split') split?: string,
    @Query('stratum') stratum?: string,
    @Query('status') status?: string,
    @Query('module') module?: string,
    @Query('labelMode') labelMode?: string,
  ): Promise<GoldenItemListResponse> {
    return this.golden.listItems({
      split,
      stratum,
      status,
      module,
      labelMode,
    });
  }

  @Get('items/:id')
  getItem(
    @Param('id') id: string,
    @Req() req: Request,
  ): Promise<GoldenItemDetail> {
    return this.golden.getItem(id, req.userContext.userId);
  }

  @Post('items/:id/label')
  @CanRole(['test_operator'])
  labelItem(
    @Param('id') id: string,
    @Body() dto: GoldenLabelDto,
    @Req() req: Request,
  ): Promise<GoldenItemDetail> {
    return this.golden.labelItem(
      id,
      req.userContext.userId,
      dto,
    );
  }

  @Post('items/:id/decide')
  @CanRole(['test_operator'])
  decideItem(
    @Param('id') id: string,
    @Body() dto: GoldenDecideDto,
    @Req() req: Request,
  ): Promise<GoldenItemDetail> {
    return this.golden.decideItem(
      id,
      req.userContext.userId,
      dto,
    );
  }

  @Post('items/:id/adjudicate')
  @CanRole(['test_operator'])
  adjudicateItem(
    @Param('id') id: string,
    @Body() dto: GoldenDecideDto,
    @Req() req: Request,
  ): Promise<GoldenItemDetail> {
    return this.golden.adjudicateItem(
      id,
      req.userContext.userId,
      dto,
    );
  }

  @Post('items/:id/reset')
  @CanRole(['test_operator'])
  resetItem(@Param('id') id: string): Promise<GoldenItem> {
    return this.golden.resetItem(id);
  }

  @Get('agreement')
  agreement(@Req() req: Request): Promise<GoldenAgreementResponse> {
    return this.golden.agreement(req.userContext.userId);
  }

  @Post('evaluate/start')
  @CanRole(['test_operator'])
  evaluateStart(
    @Body() dto: GoldenEvalStartDto,
  ): Promise<GoldenEvalStartResponse> {
    return this.golden.evaluateStart(dto);
  }

  @Post('evaluate/:runId/step')
  @CanRole(['test_operator'])
  evaluateStep(
    @Param('runId') runId: string,
    @Body() dto: GoldenEvalStepDto,
    @Req() req: Request,
  ): Promise<GoldenEvalStepResponse> {
    return this.golden.evaluateStep(runId, dto, req.userContext.userId);
  }

  @Post('evaluate/:runId/retry')
  @CanRole(['test_operator'])
  retryEval(
    @Param('runId') runId: string,
    @Body() dto: GoldenEvalRetryDto,
  ): Promise<GoldenEvalRetryResponse> {
    return this.golden.retryEval(runId, dto.seqs);
  }

  @Get('eval-runs')
  listEvalRuns(): Promise<GoldenEvalRunListResponse> {
    return this.golden.listEvalRuns();
  }

  @Get('eval-runs/:id')
  getEvalRun(@Param('id') id: string): Promise<GoldenEvalRun> {
    return this.golden.getEvalRun(id);
  }

  @Get('metrics')
  getMetrics(
    @Query('evalRunId') evalRunId?: string,
    @Query('compareEvalRunId') compareEvalRunId?: string,
  ): Promise<GoldenMetricsResponse> {
    if (!evalRunId) {
      throw new BadRequestException('缺少 evalRunId');
    }
    return this.golden.getMetrics(evalRunId, compareEvalRunId);
  }

  @Get('export')
  async exportCsv(@Res() res: Response): Promise<void> {
    const content = await this.golden.exportCsv();
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="golden-set.csv"',
    );
    res.send(content);
  }

  @Get('prompt-snapshot')
  promptSnapshot(): Promise<GoldenPromptSnapshot> {
    return this.golden.promptSnapshot();
  }

  @Delete('eval-runs/:id')
  @CanRole(['test_operator'])
  deleteEvalRun(
    @Param('id') id: string,
  ): Promise<GoldenDeleteEvalRunResponse> {
    return this.golden.deleteEvalRun(id);
  }
}
