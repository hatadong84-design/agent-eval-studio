import {
  Body,
  Controller,
  Get,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { CanRole, NeedLogin } from '@server/platform-core';
import type {
  BulkMarkDevTestResponse,
  TestArchiveExecuteResponse,
  TestArchivePreviewResponse,
  TestBatchListResponse,
} from '@shared/api.interface';
import {
  ArchiveExecuteDto,
  BulkMarkDevTestDto,
  SuspectedDevBatchQueryDto,
} from './dto/data-lifecycle.dto';
import { TestBenchDataLifecycleService } from './test-bench-data-lifecycle.service';

@Controller('api/test/data-lifecycle')
@NeedLogin()
export class TestBenchDataLifecycleController {
  constructor(private readonly lifecycle: TestBenchDataLifecycleService) {}

  @Get('archive/preview')
  @CanRole(['test_operator'])
  preview(): Promise<TestArchivePreviewResponse> {
    return this.lifecycle.preview();
  }

  @Post('archive')
  @CanRole(['test_operator'])
  execute(
    @Body() dto: ArchiveExecuteDto,
    @Req() req: Request,
  ): Promise<TestArchiveExecuteResponse> {
    return this.lifecycle.execute(
      dto.planHash,
      dto.limit ?? 20,
      req.userContext.userId,
    );
  }

  @Get('suspects')
  @CanRole(['test_operator'])
  suspects(
    @Query() query: SuspectedDevBatchQueryDto,
  ): Promise<TestBatchListResponse> {
    return this.lifecycle.listSuspectedDevBatches(query.limit ?? 100);
  }

  @Post('mark-dev-test')
  @CanRole(['test_operator'])
  markDevTest(
    @Body() dto: BulkMarkDevTestDto,
    @Req() req: Request,
  ): Promise<BulkMarkDevTestResponse> {
    return this.lifecycle.bulkMarkDevTest(
      dto.batchIds,
      req.userContext.userId,
    );
  }
}
