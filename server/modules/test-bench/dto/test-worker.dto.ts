import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import type {
  TestBatchProgress,
  TestWorkerArtifactRequest,
  TestWorkerClaimRequest,
  TestWorkerCompleteRequest,
  TestWorkerHeartbeatRequest,
  TestWorkerJudgment,
  TestWorkerReadback,
  TestWorkerResultRequest,
  TestWorkerShot,
} from '@shared/api.interface';

export class TestWorkerAuthDto {
  @IsString()
  @MaxLength(64)
  workerId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  workerTimestamp?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  workerSignature?: string;
}

export class TestWorkerIdentityDto extends TestWorkerAuthDto {
  @IsOptional()
  @IsString()
  @MaxLength(128)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  version?: string;
}

export class TestWorkerClaimDto
  extends TestWorkerIdentityDto
  implements TestWorkerClaimRequest {}

export class TestWorkerHeartbeatDto
  extends TestWorkerIdentityDto
  implements TestWorkerHeartbeatRequest {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  batchId?: string;

  @IsOptional()
  @IsObject()
  progress?: TestBatchProgress;
}

export class TestWorkerShotDto implements TestWorkerShot {
  @IsString()
  @MaxLength(128)
  label!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1024)
  path?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  sizeBytes?: number;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  sha256?: string;
}

export class TestWorkerReadbackDto implements TestWorkerReadback {
  @IsString()
  @MaxLength(16)
  phase!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  target?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  consistency?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  reason?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20000)
  answer?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  shots?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(32)
  source?: string;

  @IsOptional()
  @IsString()
  capturedAt?: string | null;
}

export class TestWorkerJudgmentDto implements TestWorkerJudgment {
  @IsString()
  @MaxLength(32)
  autoVerdict!: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  autoLayer?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  autoRule?: string;

  @IsOptional()
  @IsString()
  @MaxLength(8000)
  autoReason?: string;

  @IsOptional()
  @IsString()
  judgedAt?: string | null;
}

export class TestWorkerResultDto
  extends TestWorkerAuthDto
  implements TestWorkerResultRequest {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  attempt!: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  seq!: number;

  @IsIn(['completed', 'failed', 'running'])
  status!: 'completed' | 'failed' | 'running';

  @IsString()
  @MaxLength(200_000)
  answer!: string;

  @IsOptional()
  @Type(() => Number)
  @Min(0)
  answerSec?: number;

  @IsOptional()
  @Type(() => Number)
  @Min(0)
  elapsedSec?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  turns?: number;

  @IsOptional()
  @IsString()
  @MaxLength(8000)
  error?: string;

  @IsOptional()
  @IsBoolean()
  contextSwitch?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  previousBatch?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  previousVerdict?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  prevSeq?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  stateBeforeSha?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  stateAfterSha?: string;

  @IsOptional()
  @IsBoolean()
  stateChanged?: boolean | null;

  @IsOptional()
  @IsString()
  startedAt?: string | null;

  @IsOptional()
  @IsString()
  finishedAt?: string | null;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => TestWorkerJudgmentDto)
  judgment?: TestWorkerJudgmentDto | null;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => TestWorkerShotDto)
  shots?: TestWorkerShotDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => TestWorkerReadbackDto)
  readbacks?: TestWorkerReadbackDto[];
}

export class TestWorkerArtifactDto
  extends TestWorkerAuthDto
  implements TestWorkerArtifactRequest {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  attempt!: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  seq!: number;

  @IsString()
  @MaxLength(128)
  label!: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  contentType?: string;

  @IsString()
  @MaxLength(1_200_000)
  contentBase64!: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  sha256?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  sizeBytes?: number;
}

export class TestWorkerCompleteDto
  extends TestWorkerAuthDto
  implements TestWorkerCompleteRequest {
  @IsString()
  @MaxLength(64)
  batchId!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  attempt!: number;

  @IsIn(['completed', 'stopped', 'failed', 'interrupted'])
  status!: 'completed' | 'stopped' | 'failed' | 'interrupted';

  @Type(() => Number)
  @IsInt()
  @Min(0)
  completed!: number;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  failed!: number;

  @IsOptional()
  @IsString()
  @MaxLength(8000)
  error?: string;
}
