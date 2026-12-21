import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  TEST_RUN_TYPES,
  type BulkMarkDevTestRequest,
  type TestArchiveExecuteRequest,
  type UpdateTestBatchRunTypeRequest,
} from '@shared/api.interface';

export class UpdateBatchRunTypeDto implements UpdateTestBatchRunTypeRequest {
  @IsIn(TEST_RUN_TYPES)
  runType!: 'official' | 'dev_test';
}

export class BulkMarkDevTestDto implements BulkMarkDevTestRequest {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsUUID('4', { each: true })
  batchIds!: string[];
}

export class ArchiveExecuteDto implements TestArchiveExecuteRequest {
  @IsString()
  @Matches(/^\d{13}\.[a-f0-9]{64}$/u)
  planHash!: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20)
  limit?: number;
}

export class SuspectedDevBatchQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
