import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import type {
  TestBatchDetailResponse,
  TestBatch,
} from '@shared/api.interface';
import { VerifyBatchDto } from './dto/verify-batch.dto';
import { TestBenchReportService } from './test-bench-report.service';
import { TestBenchService } from './test-bench.service';

@Controller('openapi/probe')
export class TestBenchVerifyOpenApiController {
  constructor(
    private readonly service: TestBenchService,
    private readonly reports: TestBenchReportService,
  ) {}

  @Post('verify-batch')
  @HttpCode(200)
  start(
    @Body() dto: VerifyBatchDto,
    @Req() req: Request,
  ): Promise<{ batchId: string }> {
    const env =
      req.userContext.env ??
      (process.env.NODE_ENV === 'production' ? 'runtime' : 'preview');
    return this.service.startBatch(
      {
        scope: dto.caseSeqs && dto.caseSeqs.length > 0 ? 'custom' : 'pending',
        caseSeqs: dto.caseSeqs,
        limit: dto.limit ?? 5,
        safety: 'readonly',
      },
      req.userContext.userId,
      env,
    );
  }

  @Get('verify-batch/:id')
  detail(@Param('id') id: string): Promise<TestBatchDetailResponse> {
    return this.service.getBatchDetail(id);
  }

  @Get('verify-batch/:id/summary')
  summary(@Param('id') id: string): Promise<TestBatch> {
    return this.service.getBatch(id);
  }

  @Post('verify-batch/:id/report')
  @HttpCode(200)
  generateReport(
    @Param('id') id: string,
    @Req() req: Request,
  ): Promise<Record<string, unknown>> {
    return this.reports
      .generate(id, 'light', req.userContext.userId)
      .then((report) => ({ report }));
  }

  @Get('verify-report/:id')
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
}
