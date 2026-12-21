import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { CanRole, NeedLogin } from '@server/platform-core';
import type {
  RerunBenchmarkSlotResponse,
  StartTestBenchmarkResponse,
  TestBenchmarkDetail,
  TestBenchmarkListResponse,
} from '@shared/api.interface';
import { StartTestBenchmarkDto, RerunBenchmarkSlotDto } from './dto/start-test-benchmark.dto';
import { TestBenchBenchmarkService } from './test-bench-benchmark.service';
import { TestBenchService } from './test-bench.service';

@Controller('api/test/benchmarks')
@NeedLogin()
export class TestBenchBenchmarkController {
  constructor(
    private readonly benchmarks: TestBenchBenchmarkService,
    private readonly bench: TestBenchService,
  ) {}

  @Get()
  list(): Promise<TestBenchmarkListResponse> {
    return this.benchmarks.list();
  }

  @Get(':groupId/export-html')
  async exportHtml(
    @Param('groupId') groupId: string,
    @Res() response: Response,
  ): Promise<void> {
    const report = await this.benchmarks.exportHtml(groupId);
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="${report.fileName}"`,
    );
    response.send(report.content);
  }

  @Get(':groupId')
  detail(@Param('groupId') groupId: string): Promise<TestBenchmarkDetail> {
    return this.benchmarks.detail(groupId);
  }

  @Post('start')
  @CanRole(['test_operator'])
  start(
    @Body() dto: StartTestBenchmarkDto,
    @Req() req: Request,
  ): Promise<StartTestBenchmarkResponse> {
    return this.bench.startBenchmark(
      dto,
      req.userContext.userId,
      req.userContext.env,
    );
  }

  @Post(':groupId/rerun-slot')
  @CanRole(['test_operator'])
  rerun(
    @Param('groupId') groupId: string,
    @Body() dto: RerunBenchmarkSlotDto,
    @Req() req: Request,
  ): Promise<RerunBenchmarkSlotResponse> {
    return this.bench.rerunBenchmarkSlot(
      groupId,
      { order: dto.order, batchId: dto.batchId },
      req.userContext.userId,
      req.userContext.env,
    );
  }
}
