import {
  BadRequestException,
  Body,
  HttpCode,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import type {
  TestWorkerArtifactResponse,
  TestWorkerClaimResponse,
  TestWorkerCompleteResponse,
  TestWorkerHeartbeatResponse,
  TestWorkerResultResponse,
} from '@shared/api.interface';
import {
  TestWorkerArtifactDto,
  TestWorkerClaimDto,
  TestWorkerCompleteDto,
  TestWorkerHeartbeatDto,
  TestWorkerResultDto,
} from './dto/test-worker.dto';
import { TestBenchWorkerGuard } from './test-bench-worker.guard';
import { TestBenchWorkerService } from './test-bench-worker.service';

@UseGuards(TestBenchWorkerGuard)
export abstract class TestBenchWorkerControllerBase {
  constructor(private readonly worker: TestBenchWorkerService) {}

  @Post('claim')
  @HttpCode(200)
  claim(@Body() dto: TestWorkerClaimDto): Promise<TestWorkerClaimResponse> {
    return this.worker.claim(dto);
  }

  @Post('heartbeat')
  @HttpCode(200)
  heartbeat(
    @Body() dto: TestWorkerHeartbeatDto,
  ): Promise<TestWorkerHeartbeatResponse> {
    return this.worker.heartbeat(dto);
  }

  @Post('jobs/:id/results')
  @HttpCode(200)
  result(
    @Param('id') id: string,
    @Body() dto: TestWorkerResultDto,
  ): Promise<TestWorkerResultResponse> {
    return this.worker.saveResult(id, dto);
  }

  @Post('jobs/:id/artifacts')
  @HttpCode(200)
  artifact(
    @Param('id') id: string,
    @Body() dto: TestWorkerArtifactDto,
  ): Promise<TestWorkerArtifactResponse> {
    return this.worker.saveArtifact(id, dto);
  }

  @Post('jobs/:id/complete')
  @HttpCode(200)
  complete(
    @Param('id') id: string,
    @Body() dto: TestWorkerCompleteDto,
  ): Promise<TestWorkerCompleteResponse> {
    if (dto.batchId !== id) {
      throw new BadRequestException('batchId 与路径不一致');
    }
    return this.worker.complete(dto);
  }
}
